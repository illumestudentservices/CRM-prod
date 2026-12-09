/**
 * Grant a paid-leave carry-over to ONE employee (HR exception, done on request).
 *
 * Moves up to `--days` unused VACATION_PAID days from `--from` into `--to`, and
 * records a LeaveCarryover row so the existing daily expire job keeps only what
 * is booked inside the window and erases the rest after the deadline.
 *
 * Default window = Q1 of the to-year (1 Jan – 31 Mar), book-by 31 Mar: i.e. the
 * carried days are "use them in the first quarter or lose them". Override with
 * --window-start / --window-end / --deadline (YYYY-MM-DD) if a case differs.
 *
 * Measured like the region sweep: "unused" is the available balance at the
 * fromYear year-end under the employee's REGIONAL policy, so a full year of
 * monthly accrual is counted. Carried = min(days, unused). Idempotent: a second
 * run for the same (employee, type, from, to) is refused by the unique row.
 *
 *   # dry run (shows what it WOULD do, writes nothing):
 *   npx tsx --env-file=.env scripts/grant-carryover.ts --emp ILL-0059 --days 5 --dry
 *   # apply:
 *   npx tsx --env-file=.env scripts/grant-carryover.ts --emp ILL-0059 --days 5
 */
import { db } from "@/lib/db";
import { computeEntitlement, type LeaveTypeKey } from "@/lib/leave-policy";
import { policiesForRegion } from "@/lib/leave-policy-resolver";

const TYPE = "VACATION_PAID" as LeaveTypeKey & "VACATION_PAID";
const round2 = (n: number) => Math.round(n * 100) / 100;
const utc = (y: number, m0: number, d: number) => new Date(Date.UTC(y, m0, d));
const iso = (d: Date) => d.toISOString().slice(0, 10);

function arg(name: string, def?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
}

async function main() {
  const empCode = arg("emp"); // e.g. ILL-0059
  const empId = arg("id"); // or the raw employee uuid
  const days = Number(arg("days", "5"));
  const fromYear = Number(arg("from", "2026"));
  const toYear = Number(arg("to", String(fromYear + 1)));
  const grantedBy = arg("granted-by", "IT-carryover-grant")!;
  const dry = process.argv.includes("--dry");

  // Default booking window = Q1 of the to-year (per the 2026→2027 Q1 requirement).
  const windowStart = arg("window-start") ? new Date(arg("window-start")!) : utc(toYear, 0, 1);
  const windowEnd = arg("window-end") ? new Date(arg("window-end")!) : utc(toYear, 2, 31); // 31 Mar
  const bookingDeadline = arg("deadline") ? new Date(arg("deadline")!) : utc(toYear, 2, 31);

  if (!empCode && !empId) throw new Error("Pass --emp ILL-#### or --id <uuid>");
  if (!(days > 0)) throw new Error("--days must be > 0");

  const employee = await db.employee.findFirst({
    where: empId ? { id: empId } : { employeeId: empCode },
    include: { user: { select: { name: true, regionId: true } } },
  });
  if (!employee) throw new Error(`Employee not found: ${empId ?? empCode}`);

  const policies = await policiesForRegion(employee.user.regionId);
  const policy = policies[TYPE];

  const existing = await db.leaveCarryover.findUnique({
    where: { employeeId_leaveType_fromYear_toYear: { employeeId: employee.id, leaveType: TYPE, fromYear, toYear } },
  });

  const fromRow = await db.leaveBalance.findUnique({
    where: { employeeId_leaveType_year: { employeeId: employee.id, leaveType: TYPE, year: fromYear } },
  });
  const toRowBefore = await db.leaveBalance.findUnique({
    where: { employeeId_leaveType_year: { employeeId: employee.id, leaveType: TYPE, year: toYear } },
  });

  // Unused at the fromYear year-end, under the regional policy.
  const asOf = utc(fromYear, 11, 31);
  const ent = computeEntitlement(
    TYPE,
    employee.startDate,
    { usedDays: fromRow?.usedDays ?? 0, pendingDays: fromRow?.pendingDays ?? 0, adjustmentDays: fromRow?.adjustmentDays ?? 0 },
    asOf,
    policy,
  );
  const unused = round2(ent.availableDays);
  const carried = round2(Math.min(days, Math.max(0, unused)));

  console.log("── Carry-over grant ──────────────────────────────────────────");
  console.log(`Employee        : ${employee.user.name} (${empCode ?? employee.id})`);
  console.log(`Type            : ${TYPE}`);
  console.log(`From → To year  : ${fromYear} → ${toYear}`);
  console.log(`Unused ${fromYear} (yr-end): ${unused} days  (used ${fromRow?.usedDays ?? 0}, adj ${fromRow?.adjustmentDays ?? 0})`);
  console.log(`Cap requested   : ${days} days`);
  console.log(`Will carry      : ${carried} days`);
  console.log(`Window (take in): ${iso(windowStart)} … ${iso(windowEnd)}  (book-by ${iso(bookingDeadline)})`);
  console.log(`${fromYear} adj: ${fromRow?.adjustmentDays ?? 0} → ${round2((fromRow?.adjustmentDays ?? 0) - carried)}`);
  console.log(`${toYear} adj: ${toRowBefore?.adjustmentDays ?? 0} → ${round2((toRowBefore?.adjustmentDays ?? 0) + carried)}`);

  if (existing) {
    console.log(`\nAlready granted (carryover id ${existing.id}, ${existing.days} days) — nothing changed.`);
    return;
  }
  if (carried <= 0) {
    console.log(`\nNothing to carry — no change.`);
    return;
  }
  if (dry) {
    console.log(`\nDRY RUN — no changes written. Re-run without --dry to apply.`);
    return;
  }

  await db.$transaction(async (tx) => {
    await tx.leaveBalance.upsert({
      where: { employeeId_leaveType_year: { employeeId: employee.id, leaveType: TYPE, year: fromYear } },
      create: { employeeId: employee.id, leaveType: TYPE, year: fromYear, adjustmentDays: -carried },
      update: { adjustmentDays: { decrement: carried } },
    });
    await tx.leaveBalance.upsert({
      where: { employeeId_leaveType_year: { employeeId: employee.id, leaveType: TYPE, year: toYear } },
      create: { employeeId: employee.id, leaveType: TYPE, year: toYear, adjustmentDays: carried },
      update: { adjustmentDays: { increment: carried } },
    });
    await tx.leaveCarryover.create({
      data: {
        employeeId: employee.id,
        leaveType: TYPE,
        fromYear,
        toYear,
        days: carried,
        windowStart,
        windowEnd,
        bookingDeadline,
        grantedBy,
      },
    });
  });

  console.log(`\n✅ Granted ${carried} day(s) carry-over to ${employee.user.name} for ${toYear} Q1.`);
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
