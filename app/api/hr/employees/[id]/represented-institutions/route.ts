import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { zodErrorMessage } from "@/lib/zod-error";
import { auth } from "@/lib/auth";
import { db } from "@/lib/db";
import type { Role } from "@/lib/permissions";
import { effectiveHasPermission } from "@/lib/effective-permissions";
import { logActivity } from "@/lib/activity-logger";

/**
 * The universities a rep represents, stored as that user's ICR-role rows on the
 * institution team (InstitutionUser). A rep can represent many — this replaces
 * cramming a single college into the job title. Scopes their lead import to
 * those universities; it does NOT widen general data access (institutionIdsForUser
 * only gates INSTITUTION_CLIENT). HR / Super Admin edit; the rep sees their own.
 *
 * PUT { institutionIds: string[] } sets the full list (adds new, removes dropped).
 * Only this user's accountRole=ICR rows are touched — a manager assignment on the
 * same institution is left alone.
 */

const putSchema = z.object({ institutionIds: z.array(z.string().min(1)).max(200) });

export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!(await effectiveHasPermission(session.user.role as Role, "erp_hr", "write"))) {
    return NextResponse.json({ error: "You don't have permission to change this." }, { status: 403 });
  }

  const { id } = await params;
  const employee = await db.employee.findUnique({
    where: { id },
    select: { id: true, userId: true, user: { select: { region: { select: { name: true } } } } },
  });
  if (!employee) return NextResponse.json({ error: "Employee not found" }, { status: 404 });

  let body: unknown;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 }); }
  const parsed = putSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: zodErrorMessage(parsed.error) }, { status: 422 });

  const wanted = [...new Set(parsed.data.institutionIds)];
  // Every id must be a real, live institution.
  if (wanted.length) {
    const found = await db.institution.count({ where: { id: { in: wanted }, deletedAt: null } });
    if (found !== wanted.length) return NextResponse.json({ error: "One of those universities was not found." }, { status: 422 });
  }

  const userId = employee.userId;
  const current = await db.institutionUser.findMany({
    where: { userId, accountRole: "ICR", assignmentStatus: "ACTIVE" },
    select: { institutionId: true },
  });
  const currentIds = new Set(current.map((r) => r.institutionId));
  const toAdd = wanted.filter((iid) => !currentIds.has(iid));
  const toRemove = [...currentIds].filter((iid) => !wanted.includes(iid));

  const regionName = employee.user.region?.name ?? null;

  // Add: upsert so an existing (non-ICR) assignment on the same institution is
  // left as it is rather than colliding on the composite key.
  for (const institutionId of toAdd) {
    await db.institutionUser.upsert({
      where: { institutionId_userId: { institutionId, userId } },
      create: { institutionId, userId, accountRole: "ICR", assignmentStatus: "ACTIVE", assignmentStartDate: new Date(), region: regionName },
      update: {},
    });
  }
  // Remove: only this user's ICR rows — never a manager assignment.
  if (toRemove.length) {
    await db.institutionUser.deleteMany({ where: { userId, accountRole: "ICR", institutionId: { in: toRemove } } });
  }

  void logActivity(session.user.id, "UPDATE", "Employee", employee.id, { route: "represented-institutions", added: toAdd.length, removed: toRemove.length });

  return NextResponse.json({ ok: true, represented: wanted.length, added: toAdd.length, removed: toRemove.length });
}
