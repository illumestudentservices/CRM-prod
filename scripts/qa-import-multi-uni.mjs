/**
 * Multi-university rep: the import template has an example row per university with
 * the EXACT name, and the import screen lists those exact names with an
 * "exactly" instruction.
 *
 *   BASE_URL=http://localhost:3000 npx tsx --env-file=.env.local scripts/qa-import-multi-uni.mjs
 */
import { chromium } from "playwright";
import { BASE, createAndLogin, destroyUser, db, TAG } from "./qa-lib.mjs";

const BROWSER_BASE = BASE.replace("127.0.0.1", "localhost");
const rep = await createAndLogin({ role: "ICR", withEmployee: true });
const uniA = `${TAG} Alpha University (Campus)`;
const uniB = `${TAG} Beta College`;
let browser, fail = 0;
const ok = (n, c, x = "") => { if (c) console.log(`  ✓ ${n}`); else { fail++; console.log(`  ✗ ${n} ${x}`); } };
const bodyHas = (p, t) => p.evaluate((s) => document.body.innerText.includes(s), t);

try {
  const a = await db.institution.create({ data: { name: uniA, country: "QA", type: "UNIVERSITY", createdById: rep.user.id }, select: { id: true } });
  const b = await db.institution.create({ data: { name: uniB, country: "QA", type: "UNIVERSITY", createdById: rep.user.id }, select: { id: true } });
  for (const i of [a.id, b.id]) {
    await db.institutionUser.create({ data: { institutionId: i, userId: rep.user.id, accountRole: "ICR", assignmentStatus: "ACTIVE" } });
  }

  // Template: header + one example row per university, each with the exact name.
  const res = await fetch(`${BASE}/api/leads/import/template`, { headers: { Cookie: rep.jar.header() } });
  ok("template downloads (200)", res.status === 200, `got ${res.status}`);
  const csv = await res.text();
  const lines = csv.trim().split(/\r?\n/);
  ok("template has header + 2 example rows", lines.length === 3, `got ${lines.length} lines`);
  ok("template includes exact name A (with brackets)", csv.includes(uniA));
  ok("template includes exact name B", csv.includes(uniB));

  // Import screen: exact-name guidance + the names.
  browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 950 } });
  await ctx.addCookies([...rep.jar.cookies.entries()].map(([name, value]) => ({ name, value, domain: "localhost", path: "/" })));
  const page = await ctx.newPage();
  await page.goto(`${BROWSER_BASE}/students/import`, { waitUntil: "domcontentloaded", timeout: 90000 });
  await page.waitForTimeout(1500);
  ok("screen says 2 universities + exact", (await bodyHas(page, "2 universities")) && (await bodyHas(page, "exactly")));
  ok("screen lists both exact names", (await bodyHas(page, uniA)) && (await bodyHas(page, uniB)));
} catch (e) {
  fail++; console.error("CRASH", e?.stack || e);
} finally {
  if (browser) await browser.close().catch(() => {});
  await db.institutionUser.deleteMany({ where: { userId: rep.user.id } }).catch(() => {});
  await db.institution.deleteMany({ where: { name: { in: [uniA, uniB] } } }).catch(() => {});
  await destroyUser(rep).catch(() => {});
  await db.$disconnect().catch(() => {});
  console.log(fail ? `\n  ${fail} failed` : "\n  all passed");
  process.exit(fail ? 1 : 0);
}
