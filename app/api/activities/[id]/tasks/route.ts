import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { zodErrorMessage } from "@/lib/zod-error";
import { auth } from "@/lib/auth";
import { db } from "@/lib/db";
import { visibleTaskWhereForUser } from "@/lib/task-visibility";
import { effectiveHasPermission } from "@/lib/effective-permissions";
import { refuseAssignment } from "@/lib/task-assignment";
import { logActivity } from "@/lib/activity-logger";

const createActivityTaskSchema = z.object({
  title: z.string().min(1, "Title is required"),
  description: z.string().optional(),
  assigneeId: z.string().min(1).optional().nullable(),
  priority: z.enum(["LOW", "MEDIUM", "HIGH", "URGENT"]).default("MEDIUM"),
  dueDate: z
    .string()
    .transform((v) => new Date(v))
    .optional()
    .nullable(),
});

// ─── GET /api/activities/[id]/tasks ──────────────────────────────────────────

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth();
  if (!session?.user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  if (!(await effectiveHasPermission(session.user.role, "activities", "read"))) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const { id } = await params;

  // Verify the activity exists
  const activity = await db.activity.findFirst({
    where: { id, deletedAt: null },
    select: { id: true },
  });

  if (!activity) {
    return NextResponse.json({ error: "Activity not found" }, { status: 404 });
  }

  // Scoped to the caller. `activities:read` opens the field operation, not the
  // tasks hanging off it: those belong to whoever holds and whoever allocated
  // them, the same as everywhere else. Before this, opening an activity listed
  // every task raised from it, whoever it was for.
  const tasks = await db.task.findMany({
    where: await visibleTaskWhereForUser(session.user.id, {
      sourceActivityId: id,
      deletedAt: null,
    }),
    include: {
      assignee: {
        include: { user: { select: { id: true, name: true, image: true } } },
      },
      createdBy: {
        include: { user: { select: { id: true, name: true } } },
      },
    },
    orderBy: [{ priority: "desc" }, { dueDate: "asc" }, { createdAt: "desc" }],
  });

  return NextResponse.json({ tasks });
}

// ─── POST /api/activities/[id]/tasks ─────────────────────────────────────────

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth();
  if (!session?.user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  if (!(await effectiveHasPermission(session.user.role, "activities", "write"))) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const { id } = await params;

  // Verify the activity exists
  const activity = await db.activity.findFirst({
    where: { id, deletedAt: null },
    select: { id: true },
  });

  if (!activity) {
    return NextResponse.json({ error: "Activity not found" }, { status: 404 });
  }

  // Find the employee record for the current user
  const employee = await db.employee.findUnique({
    where: { userId: session.user.id },
    select: { id: true },
  });

  if (!employee) {
    return NextResponse.json(
      { error: "Employee record not found" },
      { status: 404 }
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = createActivityTaskSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: zodErrorMessage(parsed.error), details: parsed.error.flatten() },
      { status: 422 }
    );
  }

  const data = parsed.data;

  // Who the task may be given to — the same rule POST /api/tasks enforces: a
  // task is a commitment made on someone's behalf, so you may assign only to
  // yourself or a direct report (SUPER_ADMIN to any active employee). This was
  // the one task-creating route that skipped it, so activities:write let a
  // caller drop work onto any employee by id. A null assignee leaves the task
  // unassigned and has nothing to refuse.
  if (data.assigneeId) {
    const refusal = await refuseAssignment(employee.id, data.assigneeId, session.user.role);
    if (refusal) return NextResponse.json({ error: refusal.error }, { status: refusal.status });
  }

  const task = await db.task.create({
    data: {
      title: data.title,
      description: data.description,
      assigneeId: data.assigneeId ?? null,
      createdById: employee.id,
      sourceActivityId: id,
      priority: data.priority,
      status: "TODO",
      dueDate: data.dueDate ?? null,
    },
    include: {
      assignee: {
        include: { user: { select: { id: true, name: true, image: true } } },
      },
      createdBy: {
        include: { user: { select: { id: true, name: true } } },
      },
    },
  });
  void logActivity(session.user.id, "CREATE", "Task", task.id, { route: "activities/[id]/tasks" });

  return NextResponse.json({ task }, { status: 201 });
}
