/**
 * A new-hire ("Welcome to Illume") board announcement is hidden a week after it
 * is posted — the board feed filters out expired announcements (same filter the
 * HR announcements list uses). Proves the week-old welcome disappears while a
 * fresh one still shows.
 *
 *   npx tsx --env-file=.env.local scripts/qa-newhire-announcement-expiry.ts
 */
import { db, TAG } from "./qa-lib.mjs";
import { visibleAnnouncementWhere } from "@/lib/announcement-visibility";

let pass = 0, fail = 0;
const ok = (c: boolean, m: string, extra = "") => { if (c) { pass++; console.log("  ✓ " + m); } else { fail++; console.log("  ✗ " + m + (extra ? " → " + extra : "")); } };
const days = (n: number) => new Date(Date.now() + n * 24 * 60 * 60 * 1000);

async function main() {
  const ids: string[] = [];
  try {
    // Week-old welcome: posted 8 days ago, expires 7 days after posting (= 1 day ago).
    const old = await db.announcement.create({
      data: { title: `${TAG} Welcome to Illume, Old Hire`, content: "welcome", isGlobal: true, publishedAt: days(-8), expiresAt: days(-1) },
      select: { id: true },
    });
    ids.push(old.id);
    // Fresh welcome: posted now, expires in 7 days.
    const fresh = await db.announcement.create({
      data: { title: `${TAG} Welcome to Illume, New Hire`, content: "welcome", isGlobal: true, publishedAt: days(0), expiresAt: days(7) },
      select: { id: true },
    });
    ids.push(fresh.id);

    // What a normal viewer would see on the board.
    const visible = await db.announcement.findMany({
      where: visibleAnnouncementWhere({ id: "someone", regionId: null }),
      select: { id: true, title: true },
    });
    const titles = new Set(visible.map((a) => a.id));

    ok(!titles.has(old.id), "week-old welcome announcement is hidden from the board");
    ok(titles.has(fresh.id), "a fresh welcome announcement still shows");
  } finally {
    for (const id of ids) await db.announcement.delete({ where: { id } }).catch(() => {});
    console.log(`\nTOTAL ${pass} pass / ${fail} fail`);
    await db.$disconnect();
    process.exit(fail ? 1 : 0);
  }
}
main().catch(async (e) => { console.error("[fatal]", e?.stack || e); await db.$disconnect(); process.exit(1); });
