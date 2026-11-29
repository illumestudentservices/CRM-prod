/**
 * Redesigned notification bell: opens a polished panel with per-type icon chips,
 * header count, rows, and a 'View all' footer; mark-all-read works; no errors.
 *
 *   BASE_URL=http://localhost:3000 npx tsx --env-file=.env.local scripts/qa-notif-bell-redesign.mjs
 */
import { chromium } from "playwright";
import { BASE, createAndLogin, destroyUser, db, TAG } from "./qa-lib.mjs";

const BROWSER_BASE = BASE.replace("127.0.0.1", "localhost");
const u = await createAndLogin({ role: "ICR", withEmployee: true });
const TYPES = ["TASK_ASSIGNED", "LEAD_CAPTURED", "ISSUE_OVERDUE", "ACCOUNT_HEALTH", "ANNOUNCEMENT"];
let browser, fail = 0;
const ok = (n, c, x = "") => { if (c) console.log(`  ✓ ${n}`); else { fail++; console.log(`  ✗ ${n} ${x}`); } };
const bodyHas = (page, t) => page.evaluate((s) => document.body.innerText.includes(s), t);

try {
  for (let i = 0; i < TYPES.length; i++) {
    await db.notification.create({ data: { userId: u.user.id, title: `${TAG} Notif ${i}`, message: "Something happened you should know about.", type: TYPES[i], isRead: false } });
  }
  browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 950 } });
  await ctx.addCookies([...u.jar.cookies.entries()].map(([name, value]) => ({ name, value, domain: "localhost", path: "/" })));
  const page = await ctx.newPage();
  const errs = [];
  page.on("pageerror", (e) => errs.push(e.message));

  await page.goto(`${BROWSER_BASE}/dashboard`, { waitUntil: "domcontentloaded", timeout: 90000 });
  await page.waitForTimeout(1500);
  await page.getByRole("button", { name: "Notifications" }).click();
  await page.waitForFunction((t) => document.body.innerText.includes(t), `${TAG} Notif 0`, { timeout: 10000 }).catch(() => {});

  ok("panel header shows 'Notifications'", await bodyHas(page, "Notifications"));
  ok("seeded notifications listed", await bodyHas(page, `${TAG} Notif 0`) && await bodyHas(page, `${TAG} Notif 4`));
  ok("'Mark all read' present", await bodyHas(page, "Mark all read"));
  ok("'View all notifications' footer present", await bodyHas(page, "View all notifications"));
  // per-type icon chips: each row has a rounded icon chip (an svg in a rounded-full span)
  const chips = await page.locator("div[role='menu'] span.rounded-full svg").count();
  ok("per-type icon chips render (>=5)", chips >= 5, `got ${chips}`);
  ok("no JS errors", errs.length === 0, [...new Set(errs)].join(" | "));

  // Mark all read empties the bell
  await page.getByRole("button", { name: "Mark all read" }).click();
  await page.waitForFunction((t) => !document.body.innerText.includes(t), `${TAG} Notif 0`, { timeout: 8000 }).catch(() => {});
  ok("mark all read clears the bell", (await bodyHas(page, "You're all caught up")) && !(await bodyHas(page, `${TAG} Notif 0`)));
} catch (e) {
  fail++; console.error("CRASH", e?.stack || e);
} finally {
  if (browser) await browser.close().catch(() => {});
  await db.notification.deleteMany({ where: { userId: u.user.id } }).catch(() => {});
  await destroyUser(u).catch(() => {});
  await db.$disconnect().catch(() => {});
  console.log(fail ? `\n  ${fail} failed` : "\n  all passed");
  process.exit(fail ? 1 : 0);
}
