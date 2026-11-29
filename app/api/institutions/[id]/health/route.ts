import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { zodErrorMessage } from "@/lib/zod-error";
import { auth } from "@/lib/auth";
import { db } from "@/lib/db";
import type { Role } from "@/lib/permissions";
import { effectiveHasPermission } from "@/lib/effective-permissions";
import { assertInstitutionVisible } from "@/lib/lead-access";
import { hasCapability } from "@/lib/granular-permissions";
import { logActivity } from "@/lib/activity-logger";

/**
 * Spec §11 (Clients) — Account Health.
 *
 * Health is a traffic-light on Institution (GREEN / AMBER / RED / GREY).
 * When set to AMBER or RED, an AccountIntervention record MUST be created
 * with reason + corrective action + action owner + review date.
 *
 * PATCH /api/institutions/[id]/health
 *   - Updates institution.accountHealth in the same request as the
 *     intervention insertion (transactional). Refuses AMBER/RED without a
 *     full intervention payload.
 * GET returns the current health + any un-resolved interventions.
 */

const blankToUndefined = (v: unknown) =>
  v === "" || v === null || v === "none" ? undefined : v;

const updateSchema = z.object({
  health: z.enum(["GREEN", "AMBER", "RED", "GREY"]),
  intervention: z
    .object({
      reason: z.string().min(3),
      correctiveAction: z.string().min(3),
      actionOwnerId: z.string().min(1),
      reviewDate: z.string().datetime(),
    })
    .optional(),
});

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth();
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!(await effectiveHasPermission(session.user.role as Role, "institutions", "read"))) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const { id } = await params;

  if (!(await assertInstitutionVisible(id, session.user.id, session.user.role))) {
    return NextResponse.json({ error: "Institution not found" }, { status: 404 });
  }

  const inst = await db.institution.findUnique({
    where: { id },
    select: { id: true, accountHealth: true },
  });
  if (!inst) return NextResponse.json({ error: "Institution not found" }, { status: 404 });

  const openInterventions = await db.accountIntervention.findMany({
    where: { institutionId: id, resolvedAt: null },
    include: { actionOwner: { select: { id: true, name: true, email: true } } },
    orderBy: { reviewDate: "asc" },
  });

  return NextResponse.json({
    data: {
      health: inst.accountHealth,
      openInterventions,
    },
  });
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth();
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!(await effectiveHasPermission(session.user.role as Role, "institutions", "write"))) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  // The account health rating drives escalation and client reporting, so it is not just
  // another editable field. The institutions.set_health capability existed for
  // exactly this and had never been wired to a route, leaving the rating writable
  // by every institutions:write holder. hasCapability still requires
  // institutions:write underneath, so this can only narrow, never widen.
  if (!(await hasCapability(session.user.role as Role, "institutions.set_health"))) {
    return NextResponse.json(
      { error: "Your role is not permitted to change account health" },
      { status: 403 }
    );
  }
  const userId = session.user.id;
  const { id: institutionId } = await params;

  if (!(await assertInstitutionVisible(institutionId, session.user.id, session.user.role))) {
    return NextResponse.json({ error: "Institution not found" }, { status: 404 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = updateSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: zodErrorMessage(parsed.error), details: parsed.error.flatten() },
      { status: 422 }
    );
  }
  const d = parsed.data;

  // Spec §11 hard requirement: AMBER/RED require a matching intervention.
  const needsIntervention = d.health === "AMBER" || d.health === "RED";
  if (needsIntervention && !d.intervention) {
    return NextResponse.json(
      {
        error:
          "Setting Amber or Red requires reason, corrective action, action owner, and review date.",
      },
      { status: 422 }
    );
  }

  const inst = await db.institution.findUnique({
    where: { id: institutionId },
    select: { id: true, name: true, accountHealth: true, accountManagerId: true, regionalManagerId: true },
  });
  if (!inst) return NextResponse.json({ error: "Institution not found" }, { status: 404 });

  // Transaction: flip the health + create the intervention together.
  const result = await db.$transaction(async (tx) => {
    const updated = await tx.institution.update({
      where: { id: institutionId },
      data: { accountHealth: d.health },
      select: { id: true, accountHealth: true },
    });

    let intervention = null;
    if (d.intervention && needsIntervention) {
      intervention = await tx.accountIntervention.create({
        data: {
          institutionId,
          health: d.health,
          reason: d.intervention.reason,
          correctiveAction: d.intervention.correctiveAction,
          actionOwnerId: d.intervention.actionOwnerId,
          reviewDate: new Date(d.intervention.reviewDate),
          createdById: userId,
        },
      });

      // Notify the action owner if it's someone else.
      if (intervention.actionOwnerId !== userId) {
        try {
          await tx.notification.create({
            data: {
              userId: intervention.actionOwnerId,
              title: `Account health set to ${d.health}`,
              message: intervention.reason.slice(0, 140),
              type: "ACCOUNT_HEALTH",
              link: `/institutions/${institutionId}?tab=health`,
            },
          });
        } catch {
          /* non-fatal */
        }
      }
    }

    return { institution: updated, intervention };
  });

  void logActivity(userId, "HEALTH_CHANGE", "Institution", institutionId, {
    route: "institutions/[id]/health",
    health: result.institution.accountHealth,
    // Spec 11 requires an intervention alongside an AMBER or RED rating, so
    // whether one was recorded is part of the event, not a detail.
    interventionId: result.intervention?.id ?? null,
  });

  // Tell the people who answer for the client — the account manager and the
  // regional manager — when health WORSENS. The intervention's action owner is
  // already notified above; this is the relationship owners, who otherwise only
  // learn their client is in trouble by happening to look. Only on a drop into
  // AMBER/RED, so an improvement or a no-op change stays quiet.
  const RANK: Record<string, number> = { GREY: 0, GREEN: 1, AMBER: 2, RED: 3 };
  const worsened =
    (RANK[d.health] ?? 0) > (RANK[inst.accountHealth] ?? 0) &&
    (d.health === "AMBER" || d.health === "RED");
  if (worsened) {
    const alreadyNotified = result.intervention?.actionOwnerId ?? null;
    const recipients = [...new Set(
      [inst.accountManagerId, inst.regionalManagerId].filter(
        (id): id is string => !!id && id !== userId && id !== alreadyNotified
      )
    )];
    for (const rid of recipients) {
      try {
        await db.notification.create({
          data: {
            userId: rid,
            title: `Client health dropped to ${d.health}: ${inst.name}`,
            message: `${inst.name}'s account health changed from ${inst.accountHealth} to ${d.health}. Review the account.`,
            type: "ACCOUNT_HEALTH",
            link: `/institutions/${institutionId}?tab=health`,
          },
        });
      } catch {
        /* non-fatal — an alert must never fail the health change */
      }
    }
  }

  return NextResponse.json({ data: result });
}
