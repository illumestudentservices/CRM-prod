import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { zodErrorMessage } from "@/lib/zod-error";
import { auth } from "@/lib/auth";
import { db } from "@/lib/db";
import { auditOrigin } from "@/lib/activity-logger";
import { grantEmployeeCarryover } from "@/lib/leave-carryover";

/**
 * POST /api/hr/leave/carryover
 *
 * The Super-Admin "Carry forward" action on the Leave Balances screen. Moves up
 * to 5 unused paid-leave days from one employee's `fromYear` into the next year,
 * usable in that year's FIRST QUARTER (1 Jan – 31 Mar) only — the daily expire
 * job erases whatever is not booked in that window.
 *
 * Super Admin only, matching the balance-adjust PATCH: this writes to a balance,
 * so it answers to the same role, not merely HR.
 */

const MAX_CARRYOVER_DAYS = 5;

const schema = z.object({
  employeeId: z.string().min(1),
  /** The year the days are carried FROM (the year being viewed). */
  fromYear: z.number().int().gte(2020).lte(2100),
  /** Capped server-side at 5 regardless of what the client asks for. */
  days: z.number().positive().max(MAX_CARRYOVER_DAYS).optional(),
});

export async function POST(req: NextRequest) {
  const session = await auth();
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  // Same gate as adjusting a balance (PATCH /api/hr/leave/balances): writing to a
  // balance is a Super Admin action, not merely HR.
  if (session.user.role !== "SUPER_ADMIN") {
    return NextResponse.json({ error: "Only a Super Admin can carry leave forward." }, { status: 403 });
  }

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      { error: zodErrorMessage(parsed.error), details: parsed.error.flatten() },
      { status: 422 },
    );
  }
  const { employeeId, fromYear } = parsed.data;
  const capDays = Math.min(MAX_CARRYOVER_DAYS, parsed.data.days ?? MAX_CARRYOVER_DAYS);

  try {
    const result = await grantEmployeeCarryover({
      employeeId,
      fromYear,
      capDays,
      grantedBy: `admin:${session.user.email ?? session.user.id}`,
    });

    if (result.status === "granted") {
      await db.auditLog.create({
        data: {
          userId: session.user.id,
          action: "LEAVE_CARRYOVER",
          entity: "Employee",
          entityId: employeeId,
          changes: {
            carried: result.carried,
            fromYear: result.fromYear,
            toYear: result.toYear,
            windowEnd: result.window.windowEnd.toISOString().slice(0, 10),
          },
          ...(await auditOrigin()),
        },
      }).catch(() => {});
    }

    const toYear = result.toYear;
    const message =
      result.status === "granted"
        ? `Carried ${result.carried} day${result.carried === 1 ? "" : "s"} to ${toYear}, usable 1 Jan – 31 Mar ${toYear}.`
        : result.status === "already-granted"
          ? `Already carried forward to ${toYear} for this employee (${result.carried} days).`
          : `No unused paid leave to carry forward for ${result.fromYear}.`;

    return NextResponse.json({ ...result, message });
  } catch (err) {
    console.error("[POST /api/hr/leave/carryover]", err);
    return NextResponse.json({ error: "Could not carry the leave forward." }, { status: 500 });
  }
}
