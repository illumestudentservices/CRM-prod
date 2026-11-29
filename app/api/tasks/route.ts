import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { zodErrorMessage } from "@/lib/zod-error";
import { auth } from "@/lib/auth";
import { db } from "@/lib/db";
import type { Role } from "@/lib/permissions";
import { effectiveHasPermission } from "@/lib/effective-permissions";
import { stripNullBytes } from "@/lib/sanitize-text";
import { requiresParent, validateTaskParent } from "@/lib/task-workflow";
import { logActivity } from "@/lib/activity-logger";
import { refuseAssignment } from "@/lib/task-assignment";
import { notifyTaskAssigned } from "@/lib/task-notify";
import { rateLimit } from "@/lib/rate-limit";

const blankToUndefined = (v: unknown) =>
  v === "" || v === null || v === "none" ? undefined : v;

const createSchema = z.object({
  title: z.string().min(1),
  description: z.preprocess(blankToUndefined, z.string().optional()),
  assigneeId: z.preprocess(blankToUndefined, z.string().min(1).optional()),
  priority: z.enum(["LOW", "MEDIUM", "HIGH", "URGENT"]).default("MEDIUM"),
  dueDate: z.preprocess(blankToUndefined, z.string().datetime().optional()),
  reminderDate: z.preprocess(blankToUndefined, z.string().datetime().optional()),
  escalationDate: z.preprocess(blankToUndefined, z.string().datetime().optional()),
  category: z.enum([
    "STUDENT_FOLLOW_UP", "CLIENT_FOLLOW_UP", "RECRUITMENT_PARTNER", "SCHOOL_ENGAGEMENT",
    "EVENT_PREPARATION", "EVENT_FOLLOW_UP", "MARKETING", "ADMINISTRATION",
    "REPORTING", "COMPLIANCE", "INTERNAL", "PERSONAL", "OTHER",
  ]).default("OTHER"),
  recurrence: z.enum(["ONE_OFF", "WEEKLY", "MONTHLY", "QUARTERLY", "ANNUAL"]).default("ONE_OFF"),
  parentType: z.preprocess(blankToUndefined, z.enum([
    "STUDENT", "INSTITUTION_INTEREST", "INSTITUTION", "RECRUITMENT_PARTNER",
    "RECRUITMENT_EVENT", "MARKETING_CAMPAIGN", "FIELD_OPERATION", "MARKET",
    "MONTHLY_REPORT", "RECRUITMENT_PLAN", "VARIATION_REQUEST", "TRAVEL_RECORD", "CLIENT_ISSUE",
  ]).optional()),
  parentId: z.preprocess(blankToUndefined, z.string().min(1).optional()),
  estimatedMinutes: z.number().int().positive().optional(),
});

export async function GET(req: NextRequest) {
  try {
    const session = await auth();
    if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const { role, id: userId } = session.user;
    if (!(await effectiveHasPermission(role as Role, "tasks", "read"))) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const status = req.nextUrl.searchParams.get("status");
    const category = req.nextUrl.searchParams.get("category");
    const assigneeId = req.nextUrl.searchParams.get("assigneeId");
    const parentType = req.nextUrl.searchParams.get("parentType");
    const parentId = req.nextUrl.searchParams.get("parentId");
    const scope = req.nextUrl.searchParams.get("scope") ?? "mine";

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const where: any = { deletedAt: null };
    if (status) where.status = status;
    if (category) where.category = category;
    if (parentType) where.parentType = parentType;
    if (parentId) where.parentId = parentId;
    // Visibility.
    //
    // `scope` no longer decides how much you see, only how little. There used
    // to be an org-wide tier behind `tasks:approve`; it is gone, because a
    // permission whose only use is reading everybody's work is a standing
    // exemption rather than an administrative tool. See lib/task-visibility.ts.
    const me = await db.employee.findFirst({ where: { userId }, select: { id: true } });
    if (!me) return NextResponse.json({ data: [] });

    if (scope === "mine") {
      where.assigneeId = me.id;
    } else {
      where.OR = [{ assigneeId: me.id }, { createdById: me.id }];
    }

    // Narrowing by assignee is allowed; widening by it is not. Asking for
    // somebody else's tasks returns only the ones you allocated to them, which
    // is what a manager checking on work they handed out actually wants.
    if (assigneeId) {
      where.assigneeId = assigneeId;
      if (assigneeId !== me.id) {
        delete where.OR;
        where.createdById = me.id;
      }
    }

    const tasks = await db.task.findMany({
      where,
      orderBy: [{ status: "asc" }, { dueDate: "asc" }, { priority: "desc" }],
      take: 200,
      include: {
        assignee: { select: { id: true, jobTitle: true, user: { select: { id: true, name: true, email: true, image: true } } } },
        createdBy: { select: { id: true, jobTitle: true, user: { select: { id: true, name: true } } } },
      },
    });
    return NextResponse.json({ data: tasks });
  } catch (err) {
    console.error("[GET /api/tasks]", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const session = await auth();
    if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const { role, id: userId } = session.user;
    if (!(await effectiveHasPermission(role as Role, "tasks", "write"))) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    // Generous per-user cap on task creation (each can notify an assignee).
    if (!rateLimit(`task-create:${userId}`, 60, 10 * 60 * 1000)) {
      return NextResponse.json({ error: "Too many tasks created in a short time. Please wait a few minutes." }, { status: 429 });
    }

    let body: unknown;
    try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
    const parsed = createSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: zodErrorMessage(parsed.error), details: parsed.error.flatten() }, { status: 422 });
    }
    const data = stripNullBytes(parsed.data);

    // Spec §1: parent-link is required unless PERSONAL.
    if (requiresParent(data.category)) {
      const parentError = await validateTaskParent(data.parentType, data.parentId);
      if (parentError) return NextResponse.json({ error: parentError }, { status: 422 });
    }

    // Resolve the current user's Employee row for createdById
    const creator = await db.employee.findFirst({ where: { userId }, select: { id: true } });
    if (!creator) {
      return NextResponse.json({ error: "No Employee profile for the signed-in user" }, { status: 409 });
    }

    // No assignee given means the person raising it keeps it. Leaving it unset
    // was the quiet third way round the rule below: a task nobody owns, that
    // the reminder job then has to guess a recipient for.
    const assigneeId = data.assigneeId ?? creator.id;

    const refusal = await refuseAssignment(creator.id, assigneeId, role as Role);
    if (refusal) return NextResponse.json({ error: refusal.error }, { status: refusal.status });

    const task = await db.task.create({
      data: {
        title: data.title,
        description: data.description,
        assigneeId,
        createdById: creator.id,
        priority: data.priority,
        status: "NOT_STARTED",
        dueDate: data.dueDate ? new Date(data.dueDate) : undefined,
        reminderDate: data.reminderDate ? new Date(data.reminderDate) : undefined,
        escalationDate: data.escalationDate ? new Date(data.escalationDate) : undefined,
        category: data.category,
        recurrence: data.recurrence,
        parentType: data.parentType,
        parentId: data.parentId,
        estimatedMinutes: data.estimatedMinutes,
      },
    });
    void logActivity(session.user.id, "CREATE", "Task", task.id, { route: "tasks" });

    // Spec Tasks §11 — tell the assignee, in the app and by email. Shared with
    // the other three assignment sites so they cannot drift apart; it decides
    // for itself whether there is anyone to tell. Awaited rather than fired and
    // forgotten: on a serverless runtime the function can be frozen the moment
    // the response is returned, and a dropped assignment email is exactly the
    // kind of loss nobody reports.
    await notifyTaskAssigned({
      taskId: task.id,
      actorUserId: session.user.id,
      reason: "created",
    });

    return NextResponse.json(task, { status: 201 });
  } catch (err) {
    console.error("[POST /api/tasks]", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
