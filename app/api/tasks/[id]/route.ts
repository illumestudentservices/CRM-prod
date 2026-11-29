import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { zodErrorMessage } from "@/lib/zod-error";
import { auth } from "@/lib/auth";
import { db } from "@/lib/db";
import type { Role } from "@/lib/permissions";
import { effectiveHasPermission } from "@/lib/effective-permissions";
import { trashRecord, RecycleBinNotFound } from "@/lib/recycle-bin";
import { logActivity } from "@/lib/activity-logger";
import { taskRelation } from "@/lib/task-visibility";
import { refuseAssignment } from "@/lib/task-assignment";
import { notifyTaskAssigned, notifyAssignerOfTaskUpdate, summariseKeyTaskChanges } from "@/lib/task-notify";

const updateSchema = z.object({
  title: z.string().min(1).optional(),
  description: z.string().optional().nullable(),
  status: z.enum(["TODO", "NOT_STARTED", "IN_PROGRESS", "WAITING_ON_EXTERNAL_PARTY", "DONE", "COMPLETED", "CANCELLED"]).optional(),
  priority: z.enum(["LOW", "MEDIUM", "HIGH", "URGENT"]).optional(),
  assigneeId: z.string().optional().nullable(),
  dueDate: z.string().datetime().optional().nullable(),
  reminderDate: z.string().datetime().optional().nullable(),
  escalationDate: z.string().datetime().optional().nullable(),
  actualMinutes: z.number().int().nonnegative().optional().nullable(),
});

export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const session = await auth();
    if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const { role, id: userId } = session.user;
    if (!(await effectiveHasPermission(role as Role, "tasks", "write"))) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    const { id } = await ctx.params;

    let body: unknown;
    try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
    const parsed = updateSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: zodErrorMessage(parsed.error), details: parsed.error.flatten() }, { status: 422 });
    }

    // Load prior state so lifecycle stamps only fire on real transitions
    // (setting status = "IN_PROGRESS" twice should not overwrite the original
    // startedAt).
    const existing = await db.task.findUnique({
      where: { id },
      select: { status: true, startedAt: true, assigneeId: true, priority: true, dueDate: true },
    });
    if (!existing) return NextResponse.json({ error: "Task not found" }, { status: 404 });

    // Row gate. Holding tasks:write meant being able to edit ANY task by id —
    // retitle it, move its deadline, mark somebody else's work done.
    const rel = await taskRelation(userId, id);
    if (!rel.canSee) return NextResponse.json({ error: "Task not found" }, { status: 404 });

    // Priority and the due date belong to the person who raised the task — the
    // assignee reports progress (status), they do not re-plan the work. Mirrors
    // the assignee-is-status-only rule the HR task route already enforces.
    if (!rel.isCreator && (parsed.data.priority !== undefined || parsed.data.dueDate !== undefined)) {
      return NextResponse.json(
        { error: "Only the person who raised this task can change its priority or due date." },
        { status: 403 }
      );
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const patch: any = {};
    for (const [k, v] of Object.entries(parsed.data)) {
      if (v !== undefined) {
        if (k === "dueDate" || k === "reminderDate" || k === "escalationDate") {
          patch[k] = v ? new Date(v as string) : null;
        } else {
          patch[k] = v;
        }
      }
    }

    // Spec Tasks §7 — lifecycle timestamps.
    const now = new Date();
    const wasStarted = existing.status === "IN_PROGRESS";
    const willStart = parsed.data.status === "IN_PROGRESS";
    // Stamp `startedAt` the FIRST time the task transitions into IN_PROGRESS
    // (so restarting a WAITING_ON_EXTERNAL_PARTY row doesn't lose the original
    // start).
    if (willStart && !existing.startedAt) {
      patch.startedAt = now;
    }
    // A silent side-effect of "task moved from NOT_STARTED to DONE" (skipped
    // IN_PROGRESS) should still stamp startedAt so cycle-time analytics work.
    if (!wasStarted && !existing.startedAt && parsed.data.status === "DONE") {
      patch.startedAt = now;
    }
    if (parsed.data.status === "COMPLETED" || parsed.data.status === "DONE") {
      patch.completedAt = now;
    }
    if (parsed.data.status === "CANCELLED" || parsed.data.status === "DONE" || parsed.data.status === "COMPLETED") {
      // Resolve the current user's Employee row to attribute the close. Task
      // records employees, not users, so the join is required.
      const closer = await db.employee.findFirst({
        where: { userId },
        select: { id: true },
      });
      if (closer) patch.closedById = closer.id;
    }

    // Reassignment notification. Fires when assigneeId changes to another
    // person (not when it goes null or when the closing user is the assignee).
    const newAssigneeId = parsed.data.assigneeId ?? undefined;
    const reassigningTo =
      newAssigneeId && newAssigneeId !== existing.assigneeId ? newAssigneeId : null;

    // Guarding creation alone would leave the obvious hole: raise the task for
    // yourself, then hand it to anybody with a PATCH.
    if (reassigningTo) {
      const actor = await db.employee.findFirst({ where: { userId }, select: { id: true } });
      if (!actor) {
        return NextResponse.json({ error: "No Employee profile for the signed-in user" }, { status: 409 });
      }
      const refusal = await refuseAssignment(actor.id, reassigningTo, role as Role);
      if (refusal) return NextResponse.json({ error: refusal.error }, { status: refusal.status });
    }

    const updated = await db.task.update({ where: { id }, data: patch });
    void logActivity(session.user.id, "UPDATE", "Task", updated.id, { route: "tasks/[id]" });

    // Spec Tasks §D — recurring materialisation. When a WEEKLY / MONTHLY /
    // QUARTERLY / ANNUAL task is completed or done, spawn the next
    // occurrence so the schedule keeps rolling.
    if (
      (parsed.data.status === "COMPLETED" || parsed.data.status === "DONE") &&
      existing.status !== "COMPLETED" &&
      existing.status !== "DONE"
    ) {
      try {
        const { materialiseNextRecurrence } = await import("@/lib/task-recurrence");
        await materialiseNextRecurrence(id);
      } catch (err) {
        console.error("[PATCH tasks] recurrence materialisation failed", err);
      }
    }

    if (reassigningTo) {
      await notifyTaskAssigned({
        taskId: updated.id,
        actorUserId: userId,
        reason: "reassigned",
      });
    }

    // Tell the task's assigner about the key change. Built from the APPLIED
    // patch so stripped or computed fields are never reported, and compared
    // against the pre-update row so a no-op PATCH says nothing.
    void notifyAssignerOfTaskUpdate({
      taskId: updated.id,
      actorUserId: userId,
      changes: summariseKeyTaskChanges(patch, existing),
    });

    return NextResponse.json(updated);
  } catch (err) {
    console.error("[PATCH /api/tasks/[id]]", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function DELETE(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const session = await auth();
    if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const { role } = session.user;
    const { id } = await ctx.params;

    // The row gate runs FIRST, and deliberately.
    //
    // Deleting was the least guarded operation in the task system: tasks:delete
    // and an id were enough to destroy anybody's task. Only the person who
    // allocated it may delete it — an assignee can decline or complete work,
    // not erase the record that it was asked for.
    //
    // Checking the relationship before the permission costs nothing (a caller
    // with no claim on the task gets 404 either way) and buys the assignee a
    // reason instead of a bare "Forbidden" they cannot act on. Most assignees
    // do not hold tasks:delete, so with the checks the other way round the
    // permission gate answered first and the explanation never ran.
    const rel = await taskRelation(session.user.id, id);
    if (!rel.canSee) return NextResponse.json({ error: "Not found" }, { status: 404 });
    if (!rel.isCreator) {
      return NextResponse.json(
        { error: "Only the person who raised this task can delete it." },
        { status: 403 }
      );
    }

    if (!(await effectiveHasPermission(role as Role, "tasks", "delete"))) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    await trashRecord({ entityType: "Task", entityId: id, userId: session.user.id });
    return NextResponse.json({ ok: true });
  } catch (err) {
    // trashRecord throws when the row is absent, and this handler does not check
    // first, so a request for an unknown id used to surface as a 500.
    if (err instanceof RecycleBinNotFound) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    console.error("[DELETE /api/tasks/[id]]", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
