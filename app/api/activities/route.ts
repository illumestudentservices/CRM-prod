import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { zodErrorMessage } from "@/lib/zod-error";
import { auth } from "@/lib/auth";
import { db } from "@/lib/db";
import { effectiveHasPermission } from "@/lib/effective-permissions";
import { generateFollowUpTasks } from "@/lib/auto-tasks";
import { propagateActivityCompletion } from "@/lib/activity-propagation";
import { activityVisibilityWhere } from "@/lib/activity-scope";
import type { ActivityType, Role } from "@prisma/client";
import { ACTIVITY_TYPES } from "@/lib/activity-types";
import { logActivity } from "@/lib/activity-logger";

// ─── Validation schemas ───────────────────────────────────────────────────────

const actionItemSchema = z.object({
  title: z.string().min(1),
  assignee: z.string().optional(),
  dueDate: z.string().optional(),
  completed: z.boolean().default(false),
});

const attendeeSchema = z.object({
  name: z.string().min(1),
  email: z.string().email().optional().nullable(),
  organization: z.string().optional().nullable(),
  role: z.string().optional().nullable(),
  notes: z.string().optional().nullable(),
});

const createActivitySchema = z.object({
  type: z.enum(ACTIVITY_TYPES as unknown as [ActivityType, ...ActivityType[]]),
  title: z.string().min(2, "Title must be at least 2 characters"),
  description: z.string().optional().nullable(),
  date: z.string().min(1, "Date is required"),
  endDate: z.string().optional().nullable(),
  // Spec §3 (Field Operations) — lifecycle status. Optional: when the form
  // sends it, the user's choice wins; when absent (older callers), it is derived
  // from the date below. Without this, an activity logged for TODAY was always
  // guessed COMPLETED, so a planned visit never appeared under "Planned".
  status: z.enum(["PLANNED", "IN_PROGRESS", "COMPLETED", "CANCELLED"]).optional(),
  location: z.string().optional().nullable(),
  city: z.string().optional().nullable(),
  country: z.string().optional().nullable(),
  studentsEngaged: z.number().int().min(0).optional().nullable(),
  counsellorsEngaged: z.number().int().min(0).optional().nullable(),
  leadsGenerated: z.number().int().min(0).optional().nullable(),
  applicationsGenerated: z.number().int().min(0).optional().nullable(),
  cost: z.number().min(0).optional().nullable(),
  outcomes: z.string().optional().nullable(),
  followUp: z.string().optional().nullable(),
  actionItems: z.array(actionItemSchema).optional().nullable(),
  topics: z.string().optional().nullable(),
  institutionId: z.preprocess(
    (v) => (!v || v === "none" ? undefined : v),
    z.string().min(1).optional()
  ),
  marketId: z.preprocess(
    (v) => (!v || v === "none" ? undefined : v),
    z.string().min(1).optional()
  ),
  schoolId: z.preprocess(
    (v) => (!v || v === "none" ? undefined : v),
    z.string().min(1).optional()
  ),
  sourceId: z.preprocess(
    (v) => (!v || v === "none" ? undefined : v),
    z.string().min(1).optional()
  ),
  // Campaign and Student were missing entirely, though the columns exist. Spec
  // §1 lists six linkable entities — Client, Recruitment Partner, School,
  // Campaign, Market and Student — and the route accepted only four, so field
  // work done for a campaign or about a specific student could not say so.
  campaignId: z.preprocess(
    (v) => (!v || v === "none" ? undefined : v),
    z.string().min(1).optional()
  ),
  leadId: z.preprocess(
    (v) => (!v || v === "none" ? undefined : v),
    z.string().min(1).optional()
  ),
  eventId: z.preprocess(
    (v) => (!v || v === "none" ? undefined : v),
    z.string().min(1).optional()
  ),
  attendees: z.array(attendeeSchema).optional().nullable(),
}).superRefine((d, ctx) => {
  // Spec §1: "Every Field Operation must relate to one or more CRM entities."
  // and "No activity should exist in isolation." Every link was optional, so an
  // activity could be saved attached to nothing — a record of work that cannot
  // be reported against any client, partner, market or student, and therefore
  // cannot appear in any delivery report.
  if (!d.institutionId && !d.marketId && !d.schoolId && !d.sourceId && !d.campaignId && !d.leadId && !d.eventId) {
    ctx.addIssue({
      path: ["institutionId"],
      code: z.ZodIssueCode.custom,
      message:
        "Link this activity to at least one record — a client, partner, school, campaign, market, event or student.",
    });
  }
});

const listQuerySchema = z.object({
  type: z.enum(ACTIVITY_TYPES as unknown as [ActivityType, ...ActivityType[]]).optional(),
  search: z.string().optional(),
});

// ─── GET /api/activities ──────────────────────────────────────────────────────

export async function GET(req: NextRequest) {
  try {
    const session = await auth();
    if (!session?.user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    if (!(await effectiveHasPermission(session.user.role, "activities", "read"))) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const { searchParams } = req.nextUrl;
    const queryResult = listQuerySchema.safeParse(
      Object.fromEntries(searchParams.entries())
    );

    if (!queryResult.success) {
      return NextResponse.json(
        { error: "Invalid query parameters", details: queryResult.error.flatten() },
        { status: 400 }
      );
    }

    const { type, search } = queryResult.data;

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const where: any = {
      deletedAt: null,
      // Field activity is personal: individual contributors see only what they
      // logged; supervisors (managers, Super Admin, HQ) see everyone's. Matches
      // the Field Operations page so the API cannot be used to read around it.
      ...activityVisibilityWhere(session.user.role as Role, session.user.id),
      ...(type && { type }),
      ...(search && {
        OR: [
          { title: { contains: search, mode: "insensitive" } },
          { description: { contains: search, mode: "insensitive" } },
          { city: { contains: search, mode: "insensitive" } },
          { country: { contains: search, mode: "insensitive" } },
          { location: { contains: search, mode: "insensitive" } },
        ],
      }),
    };

    const activities = await db.activity.findMany({
      where,
      include: {
        user: { select: { id: true, name: true, image: true } },
        institution: { select: { id: true, name: true } },
        market: { select: { id: true, name: true } },
        school: { select: { id: true, name: true } },
        source: { select: { id: true, name: true } },
        _count: { select: { attendees: true } },
      },
      orderBy: { date: "desc" },
      take: 100,
    });

    return NextResponse.json({ data: activities });
  } catch (error) {
    console.error("[GET /api/activities]", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

// ─── POST /api/activities ─────────────────────────────────────────────────────

export async function POST(req: NextRequest) {
  try {
    const session = await auth();
    if (!session?.user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    if (!(await effectiveHasPermission(session.user.role, "activities", "write"))) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const userId = session.user.id;

    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
    }

    const parsed = createActivitySchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: zodErrorMessage(parsed.error, "Validation failed"), details: parsed.error.flatten() },
        { status: 422 }
      );
    }

    const data = parsed.data;

    // Auto-calculate ROI for fairs
    let roi: number | null = null;
    if (data.type === "FAIR" && data.cost && data.cost > 0 && data.leadsGenerated && data.leadsGenerated > 0) {
      roi = data.leadsGenerated / data.cost;
    }

    // Spec §3 (Field Operations) — lifecycle status. The user's explicit choice
    // from the form wins. Only when none is sent do we DERIVE one from the date,
    // and the derivation now treats TODAY as PLANNED (not COMPLETED): work dated
    // today has not necessarily happened, and guessing COMPLETED is exactly what
    // hid planned activities. A date strictly in the past ⇒ COMPLETED (logged
    // after the fact); today or future ⇒ PLANNED.
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const activityDate = new Date(data.date);
    const activityEndDate = data.endDate ? new Date(data.endDate) : null;
    const derivedPast = activityEndDate ? activityEndDate < startOfToday : activityDate < startOfToday;
    const status = data.status ?? (derivedPast ? ("COMPLETED" as const) : ("PLANNED" as const));
    const isCompleted = status === "COMPLETED";

    // Every link is verified to exist rather than trusted. A stale or
    // hand-crafted id would otherwise reach Prisma and surface as a 500 with a
    // foreign-key message, instead of a 422 naming the field the user chose.
    const linkChecks: Array<[string, string | undefined, () => Promise<unknown>]> = [
      ["client", data.institutionId, () => db.institution.findFirst({ where: { id: data.institutionId, deletedAt: null }, select: { id: true } })],
      ["market", data.marketId, () => db.market.findUnique({ where: { id: data.marketId }, select: { id: true } })],
      ["school", data.schoolId, () => db.school.findFirst({ where: { id: data.schoolId, deletedAt: null }, select: { id: true } })],
      ["recruitment partner", data.sourceId, () => db.recruitmentPartner.findUnique({ where: { id: data.sourceId }, select: { id: true } })],
      ["campaign", data.campaignId, () => db.campaign.findUnique({ where: { id: data.campaignId }, select: { id: true } })],
      ["student", data.leadId, () => db.lead.findFirst({ where: { id: data.leadId, deletedAt: null }, select: { id: true } })],
      ["event", data.eventId, () => db.event.findFirst({ where: { id: data.eventId, deletedAt: null }, select: { id: true } })],
    ];
    for (const [label, value, check] of linkChecks) {
      if (!value) continue;
      if (!(await check())) {
        return NextResponse.json({ error: `That ${label} was not found.` }, { status: 422 });
      }
    }

    const activity = await db.activity.create({
      data: {
        type: data.type,
        status,
        title: data.title,
        description: data.description ?? null,
        date: activityDate,
        endDate: activityEndDate,
        // Spec §8 — actualDate is authoritative for "when did the work
        // happen"; endDate has been used as a proxy but was inconsistent.
        // Stamp it when the activity is logged as already done.
        actualDate: isCompleted ? (activityEndDate ?? activityDate) : null,
        outcomeSummary: isCompleted ? (data.outcomes ?? null) : null,
        location: data.location ?? null,
        city: data.city ?? null,
        country: data.country ?? null,
        studentsEngaged: data.studentsEngaged ?? null,
        counsellorsEngaged: data.counsellorsEngaged ?? null,
        leadsGenerated: data.leadsGenerated ?? null,
        applicationsGenerated: data.applicationsGenerated ?? null,
        cost: data.cost ?? null,
        roi,
        outcomes: data.outcomes ?? null,
        followUp: data.followUp ?? null,
        actionItems: data.actionItems ?? undefined,
        topics: data.topics ?? null,
        userId,
        institutionId: data.institutionId ?? null,
        marketId: data.marketId ?? null,
        schoolId: data.schoolId ?? null,
        sourceId: data.sourceId ?? null,
        campaignId: data.campaignId ?? null,
        leadId: data.leadId ?? null,
        eventId: data.eventId ?? null,
        ...(data.attendees && data.attendees.length > 0
          ? {
              attendees: {
                create: data.attendees.map((a) => ({
                  name: a.name,
                  email: a.email ?? null,
                  organization: a.organization ?? null,
                  role: a.role ?? null,
                  notes: a.notes ?? null,
                })),
              },
            }
          : {}),
      },
      include: {
        user: { select: { id: true, name: true, image: true } },
        institution: { select: { id: true, name: true } },
        market: { select: { id: true, name: true } },
        school: { select: { id: true, name: true } },
        source: { select: { id: true, name: true } },
        attendees: true,
        _count: { select: { attendees: true } },
      },
    });
    void logActivity(userId, "CREATE", "Activity", activity.id, { route: "activities" });

    // Spec §11 (Field Operations) — cross-record propagation. Completing an
    // activity updates its linked partner/school "last engagement" so relationship
    // dashboards don't lie.
    if (isCompleted) {
      try {
        await propagateActivityCompletion(activity);
      } catch (propagationError) {
        // Never block the activity create on a propagation hiccup — the
        // authoritative record is the Activity row. Log for debugging only.
        console.error("[activity propagation failed]", propagationError);
      }
    }

    // Spec §12 (Field Operations) — fire the follow-up task templates that
    // were previously dead code (lib/auto-tasks.ts). Best-effort: don't fail
    // the activity create if the auto-tasks path errors.
    try {
      const suggestions = generateFollowUpTasks(activity.type, activity.title, activity.id);
      if (suggestions.length > 0) {
        const creator = await db.employee.findFirst({
          where: { userId },
          select: { id: true },
        });
        if (creator) {
          await db.task.createMany({
            data: suggestions.map((s) => ({
              title: s.title,
              description: s.description,
              priority: s.priority as "LOW" | "MEDIUM" | "HIGH" | "URGENT",
              status: "NOT_STARTED",
              category: "OTHER",
              sourceActivityId: activity.id,
              parentType: "FIELD_OPERATION",
              parentId: activity.id,
              createdById: creator.id,
              assigneeId: creator.id,
            })),
          });
        }
      }
    } catch (taskError) {
      console.error("[activity auto-tasks failed]", taskError);
    }

    return NextResponse.json({ data: activity }, { status: 201 });
  } catch (error) {
    console.error("[POST /api/activities]", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
