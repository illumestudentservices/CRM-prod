import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { zodErrorMessage } from "@/lib/zod-error";
import { auth } from "@/lib/auth";
import { db } from "@/lib/db";
import { auditOrigin } from "@/lib/activity-logger";
import type { Role } from "@/lib/permissions";
import { ACTIVE_EMPLOYEE } from "@/lib/hr-scope";
import { buildRegionPolicyResolver } from "@/lib/leave-policy-resolver";
import {
  LEAVE_POLICIES,
  computeEntitlement,
  leaveTypesForGender,
  type LeaveTypeKey,
} from "@/lib/leave-policy";

const HR_ROLES: Role[] = ["HR_MANAGER", "SUPER_ADMIN"];

// ─── GET /api/hr/leave/balances ────────────────────────────────────────────────

/**
 * Entitlement is derived from each employee's joining date and the policy, not
 * read from a stored allocation. Consumption rows are joined in where they
 * exist; an employee with no row simply has nothing used yet.
 */
export async function GET(req: NextRequest) {
  const session = await auth();
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const isHR = HR_ROLES.includes(session.user.role as Role);
  const year = parseInt(
    new URL(req.url).searchParams.get("year") ?? String(new Date().getUTCFullYear())
  );

  // ── Who you may see ────────────────────────────────────────────────────
  //
  // HR and Super Admins see everybody. Everyone else used to see only their
  // own row, which left a line manager unable to answer the first question
  // anybody asks them — "how much leave have I got left?" — about the very
  // people whose requests they approve.
  //
  // A manager now sees their own figures plus those of their DIRECT reports,
  // and no further: this is the same boundary as leave approval and task
  // assignment, so one idea of "my team" governs all three.
  const me = isHR
    ? null
    : await db.employee.findUnique({
        where: { userId: session.user.id },
        select: { id: true },
      });
  if (!isHR && !me) return NextResponse.json({ balances: [], canEdit: false });

  const employees = await db.employee.findMany({
    where: {
      ...ACTIVE_EMPLOYEE,
      ...(me ? { OR: [{ id: me.id }, { managerId: me.id }] } : {}),
    },
    select: {
      id: true,
      startDate: true,
      // Decides which parental types this employee is entitled to at all.
      gender: true,
      user: { select: { id: true, name: true, image: true, regionId: true } },
      department: { select: { name: true } },
      leaveBalances: { where: { year } },
    },
    orderBy: { user: { name: "asc" } },
  });

  // As-of matters: for the current year quote today's accrual, but for a past
  // year quote what had accrued by its end rather than a figure frozen at "now".
  const nowYear = new Date().getUTCFullYear();
  const asOf =
    year < nowYear ? new Date(Date.UTC(year, 11, 31)) : new Date();

  // Per employee, not a shared list: this used to map over every leave type,
  // so the response carried Maternity AND Paternity for the same person and the
  // screens built on it offered both. POST /api/hr/leave calls
  // checkGenderEligibility and refuses the mismatched one, so the employee was
  // being offered a choice the server would always reject.
  // Each employee's balance uses THEIR region's policy. Loaded once up front so
  // a long employee list does not hit the database per person.
  const resolvePolicies = await buildRegionPolicyResolver();

  const balances = employees.flatMap((emp) => {
    const policies = resolvePolicies(emp.user.regionId);
    return leaveTypesForGender(emp.gender).map((leaveType) => {
      const row = emp.leaveBalances.find((b) => b.leaveType === leaveType);
      const e = computeEntitlement(
        leaveType,
        emp.startDate,
        {
          usedDays: row?.usedDays ?? 0,
          pendingDays: row?.pendingDays ?? 0,
          adjustmentDays: row?.adjustmentDays ?? 0,
        },
        asOf,
        policies[leaveType]
      );
      return {
        id: row?.id ?? `${emp.id}:${leaveType}:${year}`,
        employeeId: emp.id,
        leaveType,
        year,
        // Named to match what the UI already expects
        totalDays: e.entitlementDays,
        usedDays: e.usedDays,
        pendingDays: e.pendingDays,
        adjustmentDays: row?.adjustmentDays ?? 0,
        availableDays: e.availableDays,
        accruedDays: e.accruedDays,
        inWaitingPeriod: e.inWaitingPeriod,
        eligibleFrom: e.eligibleFrom,
        nextAccrualOn: e.nextAccrualOn,
        tracksBalance: e.policy.tracksBalance,
        policySummary: e.policy.summary,
        employee: {
          id: emp.id,
          startDate: emp.startDate,
          user: emp.user,
          department: emp.department,
        },
      };
    });
  });

  // Decided here, not in the browser. The screen hides the control when this
  // is false, but the PATCH below is what actually enforces it.
  return NextResponse.json({
    balances,
    policies: LEAVE_POLICIES,
    canEdit: session.user.role === "SUPER_ADMIN",
  });
}

// ─── PATCH /api/hr/leave/balances ─────────────────────────────────────────────

const updateSchema = z.object({
  employeeId: z.string().min(1),
  leaveType: z.enum(["VACATION_PAID", "SICK", "MATERNITY", "PATERNITY"]),
  year: z.number().int(),
  /** Days granted (positive) or docked (negative) on top of computed entitlement. */
  adjustmentDays: z.number().min(-365).max(365),
  reason: z.string().min(1, "Reason is required"),
});

/**
 * HR can no longer overwrite the entitlement outright — that would be silently
 * undone the next time accrual is recomputed. Instead they record an adjustment
 * that sits on top of the policy figure, which stays visible and auditable.
 */
export async function PATCH(req: NextRequest) {
  const session = await auth();
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  // Super Admin only, narrower than the rest of this file on purpose.
  //
  // Everything else here answers to HR_ROLES, but changing a balance writes a
  // number that overrides the accrual policy and is reachable no other way —
  // there is no approval step behind it and no second pair of eyes. Set on
  // 2026-10-10: adjustments go through a Super Admin.
  if (session.user.role !== "SUPER_ADMIN") {
    return NextResponse.json(
      { error: "Only a Super Admin can adjust a leave balance." },
      { status: 403 }
    );
  }

  let body: unknown;
  try { body = await req.json(); } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = updateSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: zodErrorMessage(parsed.error), details: parsed.error.flatten() }, { status: 422 });
  }

  const { employeeId, leaveType, year, adjustmentDays, reason } = parsed.data;

  const balance = await db.leaveBalance.upsert({
    where: { employeeId_leaveType_year: { employeeId, leaveType, year } },
    update: { adjustmentDays },
    create: {
      employeeId,
      leaveType,
      year,
      totalDays: 0,
      adjustmentDays,
      usedDays: 0,
      pendingDays: 0,
    },
  });

  await db.auditLog.create({
    data: {
      userId: session.user.id,
      action: "UPDATE",
      entity: "LEAVE_BALANCE",
      entityId: balance.id,
      changes: { leaveType, year, adjustmentDays, reason },
    
      ...(await auditOrigin()),
    },
  });

  return NextResponse.json({ balance });
}
