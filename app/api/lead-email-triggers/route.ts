import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { zodErrorMessage } from "@/lib/zod-error";
import { auth } from "@/lib/auth";
import { db } from "@/lib/db";
import { auditOrigin } from "@/lib/activity-logger";
import type { Role } from "@/lib/permissions";
import type { LeadStage } from "@prisma/client";
import { PIPELINE_STAGES } from "@/lib/lead-pipeline";
import { effectiveHasPermission } from "@/lib/effective-permissions";

/**
 * Automated workflow-email triggers, scoped to one client (institution).
 *
 * Gated on `institutions` — read to list, write to create. These belong to a
 * client record, and HQ Executives (who own their clients and hold
 * institutions:write) are exactly who marketing asked to be able to set them up.
 */

const bodySchema = z.object({
  institutionId: z.string().min(1),
  // Only funnel stages — a trigger on a closed outcome (Lost / Rejected) is a
  // different, more sensitive thing and is deliberately not offered here.
  stage: z.enum(PIPELINE_STAGES as unknown as [LeadStage, ...LeadStage[]]),
  name: z.string().trim().min(1).max(120),
  subject: z.string().trim().min(1).max(200),
  bodyHtml: z.string().trim().min(1).max(20000),
  consentType: z.enum(["SERVICE", "MARKETING"]).default("SERVICE"),
  isActive: z.boolean().optional().default(true),
});

export async function GET(req: NextRequest) {
  const session = await auth();
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const role = session.user.role as Role;
  if (!(await effectiveHasPermission(role, "institutions", "read"))) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const institutionId = new URL(req.url).searchParams.get("institution");
  if (!institutionId) return NextResponse.json({ error: "institution is required" }, { status: 400 });

  const triggers = await db.leadEmailTrigger.findMany({
    where: { institutionId },
    orderBy: [{ isActive: "desc" }, { stage: "asc" }, { createdAt: "desc" }],
  });

  // How many students each trigger has actually reached — the one number that
  // tells an admin "this is live and working".
  const counts = await db.leadEmailSend.groupBy({
    by: ["triggerId", "status"],
    where: { triggerId: { in: triggers.map((t) => t.id) } },
    _count: { _all: true },
  });
  const sentByTrigger = new Map<string, number>();
  for (const c of counts) {
    if (c.status === "SENT") sentByTrigger.set(c.triggerId, c._count._all);
  }

  return NextResponse.json({
    data: triggers.map((t) => ({ ...t, sentCount: sentByTrigger.get(t.id) ?? 0 })),
  });
}

export async function POST(req: NextRequest) {
  const session = await auth();
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const role = session.user.role as Role;
  if (!(await effectiveHasPermission(role, "institutions", "write"))) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      { error: zodErrorMessage(parsed.error), details: parsed.error.flatten() },
      { status: 422 },
    );
  }
  const data = parsed.data;

  const institution = await db.institution.findFirst({
    where: { id: data.institutionId, deletedAt: null },
    select: { id: true, name: true },
  });
  if (!institution) return NextResponse.json({ error: "Client not found" }, { status: 404 });

  try {
    const created = await db.leadEmailTrigger.create({
      data: {
        institutionId: data.institutionId,
        stage: data.stage,
        name: data.name,
        subject: data.subject,
        bodyHtml: data.bodyHtml,
        consentType: data.consentType,
        isActive: data.isActive,
        createdById: session.user.id,
      },
    });

    await db.auditLog.create({
      data: {
        userId: session.user.id,
        action: "CREATE",
        entity: "LeadEmailTrigger",
        entityId: created.id,
        changes: { institution: institution.name, stage: data.stage, name: data.name, consentType: data.consentType },
        ...(await auditOrigin()),
      },
    });

    return NextResponse.json({ data: created }, { status: 201 });
  } catch (err: unknown) {
    // Partial unique index: one ACTIVE trigger per (institution, stage).
    if (err && typeof err === "object" && "code" in err && (err as { code?: string }).code === "P2002") {
      return NextResponse.json(
        { error: "This client already has an active email for that stage. Switch the old one off, or edit it instead." },
        { status: 409 },
      );
    }
    console.error("[POST /api/lead-email-triggers]", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
