/**
 * Mark 24 Dec and 31 Dec as HALF working days (company-wide / global).
 *
 * A half-day holiday means the office is open only half the day: leave booked on
 * that date is charged 0.5 instead of a full day, and a full day off cannot be
 * taken (see calcWorkingDays in app/api/hr/leave/route.ts). Needs migration
 * prisma/manual/049-holiday-half-day.sql applied first (adds the halfDay column).
 *
 * For each date:
 *   - if a GLOBAL holiday already exists on it, flip that row to halfDay = true;
 *   - otherwise create a new global half-day holiday.
 * Idempotent: a row already halfDay is left alone. Region-specific holidays are
 * never touched.
 *
 * By default it seeds the CURRENT and NEXT calendar year (so it keeps working as
 * years roll over). Pass --years 2026,2027 to pin exact years.
 *
 *   cd /var/www/illume-crm && sudo -u illume bash -lc \
 *     "cd /var/www/illume-crm && npx tsx --env-file=.env scripts/seed-dec-half-days.ts [--dry] [--years 2026,2027]"
 */
import { db } from "@/lib/db";

// 0-based month (11 = December). Each half-day: month/day + a readable name.
const HALF_DAYS = [
  { month: 11, day: 24, name: "Christmas Eve (half day)" },
  { month: 11, day: 31, name: "New Year's Eve (half day)" },
];

function parseYears(): number[] {
  const i = process.argv.indexOf("--years");
  if (i !== -1 && process.argv[i + 1]) {
    return process.argv[i + 1]
      .split(",")
      .map((s) => parseInt(s.trim(), 10))
      .filter((n) => Number.isFinite(n));
  }
  const now = new Date().getUTCFullYear();
  return [now, now + 1];
}

async function resolveActorId(): Promise<string> {
  const it = await db.user.findFirst({
    where: { email: "it@illumestudentservices.ca", deletedAt: null },
    select: { id: true },
  });
  if (it) return it.id;
  const admin = await db.user.findFirst({
    where: { role: "SUPER_ADMIN", isActive: true, deletedAt: null },
    orderBy: { createdAt: "asc" },
    select: { id: true },
  });
  if (!admin) throw new Error("No actor (it@ or any SUPER_ADMIN) found for createdById");
  return admin.id;
}

async function run() {
  const dry = process.argv.includes("--dry");
  const years = parseYears();
  const actorId = await resolveActorId();
  console.log(`Seeding half-days for year(s): ${years.join(", ")}${dry ? "  (dry run)" : ""}\n`);

  for (const year of years) {
    for (const hd of HALF_DAYS) {
      const date = new Date(Date.UTC(year, hd.month, hd.day));
      const label = `${date.toISOString().slice(0, 10)} ${hd.name}`;

      // Any GLOBAL holiday already on this exact date.
      const existing = await db.holiday.findMany({
        where: {
          isGlobal: true,
          date: { gte: date, lte: date },
        },
        select: { id: true, name: true, halfDay: true },
      });

      if (existing.length > 0) {
        for (const row of existing) {
          if (row.halfDay) {
            console.log(`  = ${label} — already half-day ("${row.name}")`);
            continue;
          }
          console.log(`  ~ ${label} — converting "${row.name}" to half-day${dry ? " (dry)" : ""}`);
          if (!dry) await db.holiday.update({ where: { id: row.id }, data: { halfDay: true } });
        }
        continue;
      }

      console.log(`  + ${label} — creating global half-day${dry ? " (dry)" : ""}`);
      if (!dry) {
        await db.holiday.create({
          data: {
            name: hd.name,
            date,
            isGlobal: true,
            halfDay: true,
            description: "Office open half the day — leave is charged as 0.5.",
            createdById: actorId,
          },
        });
      }
    }
  }

  console.log(dry ? "\nDRY RUN — nothing written." : "\nDone.");
  await db.$disconnect();
}

run().catch(async (e) => {
  console.error("FAILED:", e?.message ?? e);
  await db.$disconnect().catch(() => {});
  process.exit(1);
});
