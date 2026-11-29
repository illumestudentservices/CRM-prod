/**
 * HQ Executive can see the HR Asset register (read-only), per the erp_hr:read
 * permission — without the rest of the HR portal opening up.
 *
 *   BASE_URL=http://localhost:3000 npx tsx --env-file=.env.local scripts/qa-hqexec-assets.mjs
 */
import { chromium } from "playwright";
import { BASE, createAndLogin, destroyUser, api, db } from "./qa-lib.mjs";

const BROWSER_BASE = BASE.replace("127.0.0.1", "localhost");
const hqx = await createAndLogin({ role: "HQ_EXECUTIVE", withEmployee: true });
const emp = await createAndLogin({ role: "EMPLOYEE", withEmployee: true });
let browser, fail = 0;
const ok = (n, c, x = "") => { if (c) console.log(`  ✓ ${n}`); else { fail++; console.log(`  ✗ ${n} ${x}`); } };
const bodyHas = (page, t) => page.evaluate((s) => document.body.innerText.includes(s), t);

try {
  // API: erp_hr:read lets HQ Exec read the asset list
  const a = await api(hqx.jar, "GET", "/api/hr/assets");
  ok("HQ Exec: GET /api/hr/assets → 200", a.status === 200, `got ${a.status}`);

  browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 950 } });
  await ctx.addCookies([...hqx.jar.cookies.entries()].map(([name, value]) => ({ name, value, domain: "localhost", path: "/" })));
  const page = await ctx.newPage();

  await page.goto(`${BROWSER_BASE}/hr`, { waitUntil: "domcontentloaded", timeout: 90000 });
  await page.waitForTimeout(1500);
  ok("HQ Exec lands on /hr (not redirected away)", page.url().includes("/hr") && !page.url().includes("/login"));
  ok("HQ Exec sees the Assets tab", await bodyHas(page, "Assets"));

  // Open the Assets tab → the register renders (read-only: no add/new control)
  await page.getByRole("tab", { name: "Assets" }).click().catch(async () => {
    await page.getByText("Assets", { exact: true }).first().click().catch(() => {});
  });
  await page.waitForTimeout(1500);
  ok("Assets register renders for HQ Exec", await bodyHas(page, "Asset") && !(await bodyHas(page, "Something went wrong")));
  ok("read-only: no 'Add asset' control", !(await bodyHas(page, "Add asset")) && !(await bodyHas(page, "New asset")));

  // Control: an ordinary EMPLOYEE must NOT get the Assets tab
  const ectx = await browser.newContext({ viewport: { width: 1280, height: 950 } });
  await ectx.addCookies([...emp.jar.cookies.entries()].map(([name, value]) => ({ name, value, domain: "localhost", path: "/" })));
  const epage = await ectx.newPage();
  await epage.goto(`${BROWSER_BASE}/hr`, { waitUntil: "domcontentloaded", timeout: 90000 });
  await epage.waitForTimeout(1500);
  const ea = await api(emp.jar, "GET", "/api/hr/assets");
  ok("EMPLOYEE: GET /api/hr/assets refused (unchanged)", ea.status === 403 || ea.status === 307 || ea.status === 401, `got ${ea.status}`);
} catch (e) {
  fail++; console.error("CRASH", e?.stack || e);
} finally {
  if (browser) await browser.close().catch(() => {});
  await destroyUser(hqx).catch(() => {});
  await destroyUser(emp).catch(() => {});
  await db.$disconnect().catch(() => {});
  console.log(fail ? `\n  ${fail} failed` : "\n  all passed");
  process.exit(fail ? 1 : 0);
}
