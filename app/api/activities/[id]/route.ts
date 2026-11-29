import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { zodErrorMessage } from "@/lib/zod-error";
import { auth } from "@/lib/auth";
import { db } from "@/lib/db";
import { effectiveHasPermission } from "@/lib/effective-permissions";
import { trashRecord } from "@/lib/recycle-bin";
import type { ActivityType, Role } from "@prisma/client";
import { ACTIVITY_TYPES } from "@/lib/activity-types";
import { canSeeAllFieldOps } from "@/lib/activity-scope";
import { logActivity } from "@/lib/activity-logger";

// Object-level scope for a single activity. The LIST route
// (activityVisibilityWhere) shows non-supervisors only the activities they
// logged; without the same check here, the [id] route could be used to read,
// edit or delete around that scope by guessing an id. 404 (not 403) so it can't
// be used to tell a real id from a forbidden one.
function canReachActivity(role: string, userId: string, ownerId: string): boolean {
  return canSeeAllFieldOps(role as Role) || ownerId === userId;
}

// ─── Validation ───────────────────────────────────────────────────────────────

const actionItemSchema = z.object({
  title: z.string().min(1),
  assignee: z.string().optional(),
  dueDate: z.string().optional(),
  completed: z.boolean().default(false),
});

const updateActivitySchema = z.object({
  type: z.enum(ACTIVITY_TYPES as unknown as [ActivityType, ...ActivityType[]]).optional(),
  status: z.enum(["PLANNED", "IN_PROGRESS", "COMPLETED", "CLOSED", "CANCELLED"]).optional(),
  title: z.string().min(2).optional(),
  description: z.string().optional().nullable(),
  date: z.string().optional(),
  endDate: z.string().optional().nullable(),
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
  institutionId: z.string().min(1).optional().nullable(),
  marketId: z.string().min(1).optional().nullable(),
  schoolId: z.string().min(1).optional().nullable(),
  sourceId: z.string().min(1).optional().nullable(),
});

// ─── GET /api/activities/[id] ─────────────────────────────────────────────────

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await auth();
    if (!session?.user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    if (!(await effectiveHasPermission(session.user.role, "activities", "read"))) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const { id } = await params;

    const activity = await db.activity.findFirst({
      where: { id, deletedAt: null },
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

    if (!activity) {
      return NextResponse.json({ error: "Activity not found" }, { status: 404 });
    }

    if (!canReachActivity(session.user.role, session.user.id, activity.userId)) {
      return NextResponse.json({ error: "Activity not found" }, { status: 404 });
    }

    return NextResponse.json({ data: activity });
  } catch (error) {
    console.error("[GET /api/activities/[id]]", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

// ─── PATCH /api/activities/[id] ───────────────────────────────────────────────

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await auth();
    if (!session?.user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    if (!(await effectiveHasPermission(session.user.role, "activities", "write"))) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const { id } = await params;

    const existing = await db.activity.findFirst({
      where: { id, deletedAt: null },
    });

    if (!existing) {
      return NextResponse.json({ error: "Activity not found" }, { status: 404 });
    }

    if (!canReachActivity(session.user.role, session.user.id, existing.userId)) {
      return NextResponse.json({ error: "Activity not found" }, { status: 404 });
    }

    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
    }

    const parsed = updateActivitySchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: zodErrorMessage(parsed.error), details: parsed.error.flatten() },
        { status: 422 }
      );
    }

    const data = parsed.data;

    // Determine final type and cost/leads for ROI calculation
    const finalType = data.type ?? existing.type;
    const finalCost = data.cost !== undefined ? data.cost : existing.cost;
    const finalLeads = data.leadsGenerated !== undefined ? data.leadsGenerated : existing.leadsGenerated;

    // Auto-calculate ROI for fairs
    let roi: number | null = existing.roi;
    if (finalType === "FAIR" && finalCost && finalCost > 0 && finalLeads && finalLeads > 0) {
      roi = finalLeads / finalCost;
    } else if (finalType === "FAIR") {
      roi = null;
    }

    const updateData: Record<string, unknown> = { roi };
    if (data.type !== undefined) updateData.type = data.type;
    if (data.status !== undefined) {
      updateData.status = data.status;
      // Keep actualDate in step with the status: stamp it when moving to a done
      // state, clear it when moving back to planned/in-progress.
      const doneDate = data.date ? new Date(data.date) : existing.date;
      updateData.actualDate = data.status === "COMPLETED" || data.status === "CLOSED" ? (existing.actualDate ?? doneDate) : null;
    }
    if (data.title !== undefined) updateData.title = data.title;
    if (data.description !== undefined) updateData.description = data.description;
    if (data.date !== undefined) updateData.date = new Date(data.date);
    if (data.endDate !== undefined) updateData.endDate = data.endDate ? new Date(data.endDate) : null;
    if (data.location !== undefined) updateData.location = data.location;
    if (data.city !== undefined) updateData.city = data.city;
    if (data.country !== undefined) updateData.country = data.country;
    if (data.studentsEngaged !== undefined) updateData.studentsEngaged = data.studentsEngaged;
    if (data.counsellorsEngaged !== undefined) updateData.counsellorsEngaged = data.counsellorsEngaged;
    if (data.leadsGenerated !== undefined) updateData.leadsGenerated = data.leadsGenerated;
    if (data.applicationsGenerated !== undefined) updateData.applicationsGenerated = data.applicationsGenerated;
    if (data.cost !== undefined) updateData.cost = data.cost;
    if (data.outcomes !== undefined) updateData.outcomes = data.outcomes;
    if (data.followUp !== undefined) updateData.followUp = data.followUp;
    if (data.actionItems !== undefined) updateData.actionItems = data.actionItems;
    if (data.topics !== undefined) updateData.topics = data.topics;
    if (data.institutionId !== undefined) updateData.institution = data.institutionId ? { connect: { id: data.institutionId } } : { disconnect: true };
    if (data.marketId !== undefined) updateData.market = data.marketId ? { connect: { id: data.marketId } } : { disconnect: true };
    if (data.schoolId !== undefined) updateData.school = data.schoolId ? { connect: { id: data.schoolId } } : { disconnect: true };
    if (data.sourceId !== undefined) updateData.source = data.sourceId ? { connect: { id: data.sourceId } } : { disconnect: true };

    const updated = await db.activity.update({
      where: { id },
      data: updateData,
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
    void logActivity(session.user.id, "UPDATE", "Activity", updated.id, { route: "activities/[id]" });

    return NextResponse.json({ data: updated });
  } catch (error) {
    console.error("[PATCH /api/activities/[id]]", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

// ─── DELETE /api/activities/[id] — soft delete ────────────────────────────────

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await auth();
    if (!session?.user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    if (!(await effectiveHasPermission(session.user.role, "activities", "delete"))) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const { id } = await params;

    const existing = await db.activity.findFirst({
      where: { id, deletedAt: null },
    });

    if (!existing) {
      return NextResponse.json({ error: "Activity not found" }, { status: 404 });
    }

    if (!canReachActivity(session.user.role, session.user.id, existing.userId)) {
      return NextResponse.json({ error: "Activity not found" }, { status: 404 });
    }

    await trashRecord({ entityType: "Activity", entityId: id, userId: session.user.id });

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("[DELETE /api/activities/[id]]", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
