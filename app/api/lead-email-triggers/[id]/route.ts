import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { zodErrorMessage } from "@/lib/zod-error";
import { auth } from "@/lib/auth";
import { db } from "@/lib/db";
import { auditOrigin } from "@/lib/activity-logger";
import type { Role } from "@/lib/permissions";
import { effectiveHasPermission } from "@/lib/effective-permissions";

/** Update or delete one workflow-email trigger. Gated on institutions:write. */

const patchSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  subject: z.string().trim().min(1).max(200).optional(),
  bodyHtml: z.string().trim().min(1).max(20000).optional(),
  consentType: z.enum(["SERVICE", "MARKETING"]).optional(),
  isActive: z.boolean().optional(),
});

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const role = session.user.role as Role;
  if (!(await effectiveHasPermission(role, "institutions", "write"))) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const { id } = await params;
  const existing = await db.leadEmailTrigger.findUnique({ where: { id } });
  if (!existing) return NextResponse.json({ error: "Not found" }, { status: 404 });

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const parsed = patchSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      { error: zodErrorMessage(parsed.error), details: parsed.error.flatten() },
      { status: 422 },
    );
  }

  try {
    const updated = await db.leadEmailTrigger.update({ where: { id }, data: parsed.data });
    await db.auditLog.create({
      data: {
        userId: session.user.id,
        action: "UPDATE",
        entity: "LeadEmailTrigger",
        entityId: id,
        changes: parsed.data as Record<string, unknown>,
        ...(await auditOrigin()),
      },
    });
    return NextResponse.json({ data: updated });
  } catch (err: unknown) {
    if (err && typeof err === "object" && "code" in err && (err as { code?: string }).code === "P2002") {
      return NextResponse.json(
        { error: "This client already has an active email for that stage. Switch that one off first." },
        { status: 409 },
      );
    }
    console.error("[PATCH /api/lead-email-triggers/[id]]", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const role = session.user.role as Role;
  if (!(await effectiveHasPermission(role, "institutions", "write"))) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const { id } = await params;
  const existing = await db.leadEmailTrigger.findUnique({ where: { id } });
  if (!existing) return NextResponse.json({ error: "Not found" }, { status: 404 });

  // Sends reference this trigger (ON DELETE CASCADE in SQL), so deleting also
  // clears the idempotency log — acceptable, since a deleted trigger can never
  // fire again anyway.
  await db.leadEmailTrigger.delete({ where: { id } });
  await db.auditLog.create({
    data: {
      userId: session.user.id,
      action: "DELETE",
      entity: "LeadEmailTrigger",
      entityId: id,
      changes: { name: existing.name, stage: existing.stage },
      ...(await auditOrigin()),
    },
  });
  return NextResponse.json({ ok: true });
}
