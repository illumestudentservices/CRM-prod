import { chromium } from "playwright";
import { BASE, createAndLogin, destroyUser, db } from "./qa-lib.mjs";
const BROWSER_BASE = BASE.replace("127.0.0.1", "localhost");
const admin = await createAndLogin({ role: "SUPER_ADMIN", withEmployee: true });
const rep = await createAndLogin({ role: "ICR", withEmployee: true });
let browser, fail = 0;
const ok = (n, c, x = "") => { if (c) console.log(`  ✓ ${n}`); else { fail++; console.log(`  ✗ ${n} ${x}`); } };
const bodyHas = (p, t) => p.evaluate((s) => document.body.innerText.includes(s), t);
try {
  browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 950 } });
  await ctx.addCookies([...admin.jar.cookies.entries()].map(([name, value]) => ({ name, value, domain: "localhost", path: "/" })));
  const page = await ctx.newPage();
  const errs = [];
  page.on("pageerror", (e) => errs.push(e.message));
  const resp = await page.goto(`${BROWSER_BASE}/hr/employees/${rep.employee.id}`, { waitUntil: "domcontentloaded", timeout: 90000 });
  await page.waitForTimeout(1800);
  ok("rep profile loads, no error", (resp?.status() ?? 0) < 400 && errs.length === 0, [...new Set(errs)].join(" | "));
  ok("'Represented universities' card shows", await bodyHas(page, "Represented universities"));
  ok("has the add-university control", await bodyHas(page, "Add a university"));
  ok("empty state for a new rep", await bodyHas(page, "No universities assigned yet"));
} catch (e) { fail++; console.error("CRASH", e?.stack || e); }
finally {
  if (browser) await browser.close().catch(() => {});
  await db.institutionUser.deleteMany({ where: { userId: rep.user.id } }).catch(() => {});
  for (const u of [admin, rep]) await destroyUser(u).catch(() => {});
  await db.$disconnect().catch(() => {});
  console.log(fail ? `\n  ${fail} failed` : "\n  all passed");
  process.exit(fail ? 1 : 0);
}
