import { auth } from "@/lib/auth";
import { db } from "@/lib/db";
import { visibleTaskWhereForUser } from "@/lib/task-visibility";
import { deriveLeaveBalances } from "@/lib/leave-policy";
import { policiesForRegion, buildRegionPolicyResolver } from "@/lib/leave-policy-resolver";
import { redirect } from "next/navigation";
import Link from "next/link";
import { PageHeader } from "@/components/shared/page-header";
import { Button } from "@/components/ui/button";
import { HRDashboardStats } from "./_components/hr-dashboard-stats";
import { HRTabsClient } from "./_components/hr-tabs-client";
import { ACTIVE_EMPLOYEE, OWNED_BY_LIVE_EMPLOYEE } from "@/lib/hr-scope";
import { canRequestAccount, canReviewAccountRequest } from "@/lib/account-requests";
import { effectiveHasPermission } from "@/lib/effective-permissions";
import type { Role } from "@/lib/permissions";
import {
  canRequestOffboarding,
  canReviewOffboardingRequest,
} from "@/lib/offboarding-requests";

/**
 * Tabs that exist on BOTH /hr and an employee's own profile, so a ?tab= can be
 * carried across the redirect below. Anything else is dropped rather than
 * passed on: Radix renders an empty panel for a value with no trigger, so
 * forwarding `tab=attendance` would land an employee on a blank page under no
 * highlighted tab.
 */
const TABS_SHARED_WITH_OWN_PROFILE = new Set(["leave", "holidays"]);

export default async function HRPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string }>;
}) {
  const session = await auth();
  if (!session) redirect("/login");

  const { tab } = await searchParams;

  const { role, id: userId } = session.user;
  const isHR = role === "HR_MANAGER" || role === "SUPER_ADMIN";
  // The IT asset register sits under erp_hr:read. HR Managers and Super Admins
  // get full use; anyone else with that permission (e.g. HQ Executives) gets a
  // read-only view (write actions below stay gated on isHR). Lets HQ Execs see
  // the equipment register without opening the rest of the HR portal to them.
  const canSeeAssets = isHR || (await effectiveHasPermission(role as Role, "erp_hr", "read"));
  const canSeeAccountRequests = canRequestAccount(role) || canReviewAccountRequest(role);
  const canSeeOffboarding = canRequestOffboarding(role) || canReviewOffboardingRequest(role);

  // The viewer's own employee record. Looked up for everyone, not just the
  // EMPLOYEE redirect below, because an HR or Regional Manager needs it to
  // apply for their own leave from this page.
  const me = await db.employee.findUnique({
    where: { userId },
    select: {
      id: true, startDate: true, gender: true,
      leaveBalances: { where: { year: new Date().getUTCFullYear() } },
    },
  });

  // Opens the Leave Balances tab to line managers. Counted rather than
  // inferred from the role: "manager" here means somebody with reports, which
  // is the same boundary leave approval and task assignment already use, and
  // it does not track the role column — several Regional Managers have no
  // reports and some HQ Executives have a dozen.
  const hasDirectReports = me
    ? (await db.employee.count({
        where: { managerId: me.id, user: { deletedAt: null } },
      })) > 0
    : false;

  // For self-service roles: redirect to their own profile. An ICR gets the
  // same HR & ERP experience as an EMPLOYEE here — their own record, leave,
  // holidays, attendance, tasks and timesheets — and NOT the company-wide
  // dashboard (org headcount, org-wide leave utilisation, performance scores)
  // that this page renders for managers. ICRs are individual contributors, so
  // they are treated exactly like EMPLOYEE on the HR & ERP module.
  //
  // The ?tab= is carried over. It used to be dropped, so the dashboard's own
  // "Annual Leave Left" card — which links to /hr?tab=leave — put an employee
  // on the Profile tab and left them to find Leave themselves. Every link into
  // this page that names a tab was affected the same way.
  if ((role === "EMPLOYEE" || role === "ICR") && me) {
    const keep = tab && TABS_SHARED_WITH_OWN_PROFILE.has(tab) ? `?tab=${tab}` : "";
    redirect(`/hr/employees/${me.id}${keep}`);
  }

  // Gender-filtered, so nobody is offered a leave type the server will refuse.
  const myLeavePolicies = await policiesForRegion(session.user.regionId);
  const myLeaveBalances = me
    ? deriveLeaveBalances(me.startDate, me.leaveBalances, me.gender, undefined, myLeavePolicies).map((b) => ({
        leaveType: b.leaveType,
        totalDays: b.totalDays,
        availableDays: b.availableDays,
      }))
    : [];

  const [totalEmployees, onLeaveToday, openTasks, pendingLeave] = await Promise.all([
    db.employee.count({ where: ACTIVE_EMPLOYEE }),
    db.leaveRequest.count({
      where: {
        status: "APPROVED",
        startDate: { lte: new Date() },
        endDate: { gte: new Date() },
        ...OWNED_BY_LIVE_EMPLOYEE,
      },
    }),
    // Scoped like everything else that reads a task. This counted every open
    // task in the company, sitting directly above a board that now shows only
    // your own and the ones you allocated — a card reading 47 over a list of 3
    // both leaks the difference and reads as a bug.
    db.task.count({
      where: await visibleTaskWhereForUser(session.user.id, {
        status: { in: ["TODO", "IN_PROGRESS"] },
        deletedAt: null,
      }),
    }),
    db.leaveRequest.count({ where: { status: "PENDING", ...OWNED_BY_LIVE_EMPLOYEE } }),
  ]);

  // Stats for HRDashboardStats
  const deptHeadcount = await db.department.findMany({
    // Counted with the same rule as the headcount above, or the chart would
    // disagree with the stat card sitting directly beside it.
    include: { _count: { select: { employees: { where: ACTIVE_EMPLOYEE } } } },
  });

  // Utilisation is used-against-entitlement, and entitlement is derived per
  // employee from their joining date. A groupBy over the stored totalDays column
  // summed a column that is always 0, so the chart read "n days used of 0".
  const leaveEmployees = await db.employee.findMany({
    where: ACTIVE_EMPLOYEE,
    select: {
      startDate: true,
      gender: true,
      user: { select: { regionId: true } },
      leaveBalances: {
        where: { year: new Date().getUTCFullYear() },
        select: { leaveType: true, usedDays: true, pendingDays: true, adjustmentDays: true },
      },
    },
  });

  // Each employee's utilisation uses their region's policy; resolver loaded once.
  const resolveLeavePolicies = await buildRegionPolicyResolver();
  const utilisation = new Map<string, { used: number; total: number }>();
  for (const emp of leaveEmployees) {
    for (const b of deriveLeaveBalances(emp.startDate, emp.leaveBalances, emp.gender, undefined, resolveLeavePolicies(emp.user.regionId))) {
      const acc = utilisation.get(b.leaveType) ?? { used: 0, total: 0 };
      acc.used += b.usedDays;
      acc.total += b.totalDays;
      utilisation.set(b.leaveType, acc);
    }
  }
  const leaveUtilization = [...utilisation.entries()].map(([type, v]) => ({
    type,
    used: Number(v.used.toFixed(2)),
    total: Number(v.total.toFixed(2)),
  }));

  const trainingCompletion = await db.trainingRecord.count({
    where: { completedAt: { not: null }, ...OWNED_BY_LIVE_EMPLOYEE },
  });
  const trainingTotal = await db.trainingRecord.count({ where: OWNED_BY_LIVE_EMPLOYEE });

  const perfScores = await db.performanceReview.findMany({
    where: { score: { not: null }, ...OWNED_BY_LIVE_EMPLOYEE },
    select: { score: true },
  });

  return (
    <div className="space-y-6">
      <PageHeader
        title="HR & ERP"
        description="Workforce management, HR operations, and internal tools"
        actions={
          role === "SUPER_ADMIN" || role === "HR_MANAGER" ? (
            <Button asChild variant="outline">
              <Link href="/hr/leave-policies">Leave Policies</Link>
            </Button>
          ) : undefined
        }
      />

      <HRDashboardStats
        deptHeadcount={deptHeadcount.map((d) => ({ name: d.name, count: d._count.employees }))}
        leaveUtilization={leaveUtilization}
        trainingCompletion={trainingTotal > 0 ? Math.round((trainingCompletion / trainingTotal) * 100) : 0}
        perfScoreDistribution={perfScores.map((p) => ({ score: p.score ?? 0 }))}
      />

      <HRTabsClient
        myEmployeeId={me?.id ?? null}
        myLeaveBalances={myLeaveBalances}
        isHR={isHR}
        canSeeAssets={canSeeAssets}
        hasDirectReports={hasDirectReports}
        isSuperAdmin={role === "SUPER_ADMIN"}
        canSeeAccountRequests={canSeeAccountRequests}
        canSeeOffboarding={canSeeOffboarding}
        userId={userId}
        totalEmployees={totalEmployees}
        onLeaveToday={onLeaveToday}
        openTasks={openTasks}
        pendingLeave={pendingLeave}
      />
    </div>
  );
}
