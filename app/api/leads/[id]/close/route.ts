import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { zodErrorMessage } from "@/lib/zod-error";
import { auth } from "@/lib/auth";
import { db } from "@/lib/db";
import { auditOrigin } from "@/lib/activity-logger";
import type { Role } from "@/lib/permissions";
import { effectiveHasPermission } from "@/lib/effective-permissions";
import { canAccessLead, institutionIdsForUser } from "@/lib/lead-access";
import { STAGE_LABELS } from "@/lib/lead-pipeline";
import { displayName } from "@/lib/person-name";

/**
 * Closing a lead: Lost, Deferred, or Application Rejected.
 *
 * Separate from the stage route because each outcome carries mandatory fields
 * that only make sense for that outcome — putting them behind a generic stage
 * change would mean either accepting a close with no reason, or bolting
 * outcome-specific validation onto a route that shouldn't know about it.
 *
 * Reachable from any stage, per the spec.
 */

/** How far before the intake a deferred lead comes back to be worked. */
const DEFERRED_REOPEN_LEAD_DAYS = 90;

const lostSchema = z.object({
  outcome: z.literal("LOST"),
  lostReason: z.enum([
    "NO_RESPONSE",
    "FINANCIAL",
    "COMPETITOR",
    "ACADEMIC",
    "VISA",
    "PERSONAL",
    "OTHER",
  ]),
  lostDate: z.string().datetime(),
  // The spec lists Notes as mandatory, not optional.
  notes: z.string().min(1, "Notes are required").max(2000),
});

const deferredSchema = z.object({
  outcome: z.literal("DEFERRED"),
  deferredIntakeYear: z.number().int().min(2020).max(2040),
  deferredIntakeMonth: z.number().int().min(1).max(12),
  reason: z.string().min(1, "A reason is required").max(2000),
  followUpDate: z.string().datetime(),
});

const rejectedSchema = z.object({
  outcome: z.literal("APPLICATION_REJECTED"),
  institutionId: z.string().min(1, "Institution is required"),
  reason: z.string().min(1, "A reason is required").max(2000),
  notes: z.string().min(1, "Notes are required").max(2000),
});

/**
 * Spec §15 — the student pulled out of the process themselves.
 *
 * Distinct from LOST, which implies a competitive loss with a reason we could
 * in principle have influenced. A withdrawal has no lostReason to group on, so
 * recording it as LOST would quietly inflate every "why do we lose students"
 * breakdown with cases nobody lost.
 */
const withdrawnSchema = z.object({
  outcome: z.literal("WITHDRAWN"),
  reason: z.string().min(1, "A reason is required").max(2000),
  withdrawnDate: z.string().datetime(),
  notes: z.string().max(2000).optional(),
});

/**
 * Spec §15 — visa refused.
 *
 * Its own outcome rather than `lostReason: "VISA"`, which means "we lost them,
 * and visa difficulty was the cause". A refusal is a decision on one specific
 * application and can be reapplied for; conflating the two makes the visa
 * refusal rate unanswerable.
 */
const visaRefusedSchema = z.object({
  outcome: z.literal("VISA_REFUSED"),
  refusalDate: z.string().datetime(),
  refusalReason: z.string().min(1, "The refusal reason is required").max(2000),
  // Optional and three-valued: at the moment a refusal is recorded, whether
  // they will reapply is often genuinely not yet known.
  reapplying: z.boolean().optional(),
  notes: z.string().max(2000).optional(),
});

const closeSchema = z.discriminatedUnion("outcome", [
  lostSchema,
  deferredSchema,
  rejectedSchema,
  withdrawnSchema,
  visaRefusedSchema,
]);

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await auth();
    if (!session?.user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const { role, id: userId, regionId } = session.user;

    if (!(await effectiveHasPermission(role as Role, "leads", "write"))) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const { id } = await params;
    const lead = await db.lead.findFirst({
      where: { id, deletedAt: null },
      select: {
        id: true,
        stage: true,
        firstName: true, lastName: true,
        regionId: true,
        assignedICRId: true,
        institutionId: true,
      },
    });
    if (!lead) return NextResponse.json({ error: "Lead not found" }, { status: 404 });
    if (!canAccessLead(lead, userId, regionId, role as Role, await institutionIdsForUser(userId, role as Role))) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
    }

    const parsed = closeSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: zodErrorMessage(parsed.error), details: parsed.error.flatten() },
        { status: 422 }
      );
    }
    const data = parsed.data;

    if (lead.stage === data.outcome) {
      return NextResponse.json({ error: "Lead is already in this state" }, { status: 400 });
    }

    const now = new Date();
    const update: Record<string, unknown> = {
      stage: data.outcome,
      stageEnteredAt: now,
      lastProgressedAt: now,
      // The stage they were closed from. Closed outcomes overwrite `stage`, so
      // without this "where do we lose students" becomes unanswerable.
      stageBeforeClose: lead.stage,
      // A closed lead should not be chased.
      inactivity14NotifiedAt: now,
      inactivity21NotifiedAt: now,
    };

    let description: string;

    // A switch with an exhaustiveness guard, not an if/else chain ending in a
    // bare `else`. The chain used to treat "not LOST and not DEFERRED" as
    // APPLICATION_REJECTED, so adding an outcome to the union above would have
    // silently written rejection fields for a withdrawal.
    if (data.outcome === "LOST") {
      update.lostReason = data.lostReason;
      update.lostDate = new Date(data.lostDate);
      update.lostNotes = data.notes;
      description = `Marked Lost (${data.lostReason.replace(/_/g, " ").toLowerCase()}) from ${STAGE_LABELS[lead.stage]}. ${data.notes}`;
    } else if (data.outcome === "WITHDRAWN") {
      update.withdrawnReason = data.reason;
      update.withdrawnNotes = data.notes ?? null;
      update.withdrawnDate = new Date(data.withdrawnDate);
      description = `Withdrew from ${STAGE_LABELS[lead.stage]}. ${data.reason}`;
    } else if (data.outcome === "VISA_REFUSED") {
      update.visaRefusalDate = new Date(data.refusalDate);
      update.visaRefusalReason = data.refusalReason;
      // Left NULL when not supplied — "we have not asked yet" is a real state
      // and must not be recorded as "not reapplying".
      if (data.reapplying !== undefined) update.visaReapplying = data.reapplying;
      description =
        `Visa refused at ${STAGE_LABELS[lead.stage]}. ${data.refusalReason}` +
        (data.reapplying === true ? " Reapplying." : data.reapplying === false ? " Not reapplying." : "");
    } else if (data.outcome === "DEFERRED") {
      const intakeStart = new Date(Date.UTC(data.deferredIntakeYear, data.deferredIntakeMonth - 1, 1));
      update.deferredIntakeYear = data.deferredIntakeYear;
      update.deferredIntakeMonth = data.deferredIntakeMonth;
      update.deferredReason = data.reason;
      update.deferredFollowUpAt = new Date(data.followUpDate);
      // Stored rather than recomputed later, so the reopen date is inspectable
      // and stays put if the constant is ever tuned.
      update.deferredReopenAt = new Date(
        intakeStart.getTime() - DEFERRED_REOPEN_LEAD_DAYS * 86_400_000
      );
      description = `Deferred to ${data.deferredIntakeMonth}/${data.deferredIntakeYear} from ${STAGE_LABELS[lead.stage]}. ${data.reason}`;
    } else if (data.outcome === "APPLICATION_REJECTED") {
      update.institutionId = data.institutionId;
      description = `Application rejected from ${STAGE_LABELS[lead.stage]}. ${data.reason}`;
    } else {
      // Unreachable while the union and these branches agree. If a member is
      // added to closeSchema without a branch here, `data` stops narrowing to
      // never and this fails the build rather than silently closing the lead
      // with no outcome fields written.
      const unhandled: never = data;
      throw new Error(`Unhandled close outcome: ${JSON.stringify(unhandled)}`);
    }

    const [, cancelled] = await db.$transaction([
      db.lead.update({ where: { id }, data: update }),
      // Open future work on a closed lead would keep surfacing in task lists
      // and triggering reminders for someone who is no longer being worked.
      db.leadActivity.updateMany({
        where: { leadId: id, kind: "ENGAGEMENT", completedAt: null, cancelledAt: null },
        data: { cancelledAt: now, cancelledReason: `Lead closed as ${STAGE_LABELS[data.outcome]}` },
      }),
      db.leadActivity.create({
        data: {
          leadId: id,
          userId,
          kind: "SYSTEM",
          type: "LEAD_CLOSED",
          description,
          stageAtCreation: lead.stage,
          metadata: { from: lead.stage, to: data.outcome, ...data },
        },
      }),
      db.auditLog.create({
        data: {
          userId,
          action: "LEAD_CLOSED",
          entity: "Lead",
          entityId: id,
          changes: { from: lead.stage, to: data.outcome, ...data },
        
          ...(await auditOrigin()),
        },
      }),
    ]);

    // Tell the lead's ICR and that ICR's manager it was closed. Mirrors the
    // new-lead rule: the assigned ICR owns the record, falling back to whoever
    // closed it when production leaves a lead unassigned, and the manager is
    // resolved from that owner. Fire-and-forget — a failed email must never
    // undo a close that is already committed, and safeSend never throws.
    void (async () => {
      try {
        const { sendLeadClosedEmail } = await import("@/lib/email");
        const { resolveManager } = await import("@/lib/lead-notifications");
        const ownerId = lead.assignedICRId ?? userId;
        const [owner, manager, closedByUser] = await Promise.all([
          db.user.findUnique({ where: { id: ownerId }, select: { email: true, name: true } }),
          resolveManager(ownerId),
          db.user.findUnique({ where: { id: userId }, select: { name: true } }),
        ]);

        const shared = {
          leadName: displayName({ firstName: lead.firstName, lastName: lead.lastName }),
          outcome: STAGE_LABELS[data.outcome],
          closedBy: closedByUser?.name ?? "A team member",
          details: description,
          leadUrl: `${process.env.NEXTAUTH_URL ?? ""}/students/${id}`,
        };

        await Promise.all([
          owner?.email
            ? sendLeadClosedEmail({ to: owner.email, recipientName: owner.name ?? "there", isManagerCopy: false, ...shared })
            : Promise.resolve(),
          // Guarded against a manager who is also the owner — one person, one email.
          manager && manager.email !== owner?.email
            ? sendLeadClosedEmail({ to: manager.email, recipientName: manager.name, isManagerCopy: true, ...shared })
            : Promise.resolve(),
        ]);
      } catch (err) {
        console.error("[lead close notify] failed", err);
      }
    })();

    // Application Rejected is explicitly not the end of the road — the spec
    // asks that the ICR be prompted toward an alternative application rather
    // than the record simply closing.
    const prompt =
      data.outcome === "APPLICATION_REJECTED"
        ? {
            action: "CREATE_ALTERNATIVE_APPLICATION",
            message:
              "Consider an alternative institution for this student rather than closing the record.",
          }
        : data.outcome === "DEFERRED"
          ? {
              action: "SCHEDULED_REOPEN",
              message: `This lead will reopen automatically on ${(update.deferredReopenAt as Date).toISOString().slice(0, 10)}, ahead of the ${data.deferredIntakeMonth}/${data.deferredIntakeYear} intake.`,
            }
          : null;

    const updated = await db.lead.findUniqueOrThrow({
      where: { id },
      include: {
        assignedICR: { select: { id: true, name: true } },
        institution: { select: { id: true, name: true } },
      },
    });

    return NextResponse.json({
      data: updated,
      cancelledActivities: cancelled.count,
      prompt,
    });
  } catch (error) {
    console.error("[POST /api/leads/[id]/close]", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

// ─── DELETE: reopen a closed lead ────────────────────────────────────────────

/**
 * Restores a closed lead to the stage it was closed from. Because the gate only
 * counts activity completed since `stageEnteredAt`, a reopened lead correctly
 * needs fresh work rather than inheriting whatever satisfied it last time.
 */
export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth();
  if (!session?.user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { role, id: userId, regionId } = session.user;

  if (!(await effectiveHasPermission(role as Role, "leads", "write"))) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const { id } = await params;
  const lead = await db.lead.findFirst({
    where: { id, deletedAt: null },
    select: {
      id: true,
      stage: true,
      stageBeforeClose: true,
      regionId: true,
      assignedICRId: true,
      institutionId: true,
    },
  });
  if (!lead) return NextResponse.json({ error: "Lead not found" }, { status: 404 });
  if (!canAccessLead(lead, userId, regionId, role as Role, await institutionIdsForUser(userId, role as Role))) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  if (!["LOST", "DEFERRED", "APPLICATION_REJECTED"].includes(lead.stage)) {
    return NextResponse.json({ error: "This lead is not closed." }, { status: 400 });
  }

  // Leads closed before stageBeforeClose existed have nothing recorded; the
  // start of the pipeline is the honest fallback.
  const restoreTo =
    lead.stageBeforeClose && lead.stageBeforeClose !== "ENROLLED"
      ? lead.stageBeforeClose
      : "NEW_LEAD";
  const now = new Date();

  await db.$transaction([
    db.lead.update({
      where: { id },
      data: {
        stage: restoreTo,
        stageEnteredAt: now,
        lastProgressedAt: now,
        stageBeforeClose: null,
        inactivity14NotifiedAt: null,
        inactivity21NotifiedAt: null,
      },
    }),
    db.leadActivity.create({
      data: {
        leadId: id,
        userId,
        kind: "SYSTEM",
        type: "LEAD_REOPENED",
        description: `Reopened from ${STAGE_LABELS[lead.stage]} back to ${STAGE_LABELS[restoreTo]}`,
        stageAtCreation: lead.stage,
        metadata: { from: lead.stage, to: restoreTo },
      },
    }),
    db.auditLog.create({
      data: {
        userId,
        action: "LEAD_REOPENED",
        entity: "Lead",
        entityId: id,
        changes: { from: lead.stage, to: restoreTo },
      
        ...(await auditOrigin()),
      },
    }),
  ]);

  return NextResponse.json({ stage: restoreTo });
}
