/**
 * Dialogs without a description no longer trip Radix's "Missing `Description`"
 * warning (the shared DialogContent opts out cleanly), and still open/function.
 *
 *   BASE_URL=http://localhost:3000 npx tsx --env-file=.env.local scripts/qa-dialog-a11y.mjs
 */
import { chromium } from "playwright";
import { BASE, createAndLogin, destroyUser, db } from "./qa-lib.mjs";

const BROWSER_BASE = BASE.replace("127.0.0.1", "localhost");
const admin = await createAndLogin({ role: "SUPER_ADMIN", withEmployee: true });
let browser, fail = 0;
const ok = (n, c, x = "") => { if (c) console.log(`  ✓ ${n}`); else { fail++; console.log(`  ✗ ${n} ${x}`); } };

try {
  browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 950 } });
  await ctx.addCookies([...admin.jar.cookies.entries()].map(([name, value]) => ({ name, value, domain: "localhost", path: "/" })));
  const page = await ctx.newPage();
  const missingDesc = [];
  page.on("console", (m) => { if (/Missing `Description`|aria-describedby=\{undefined\}/.test(m.text())) missingDesc.push(m.text().split("\n")[0]); });

  // Create Task dialog has no DialogDescription.
  await page.goto(`${BROWSER_BASE}/tasks`, { waitUntil: "domcontentloaded", timeout: 90000 });
  await page.getByRole("button", { name: "Create Task" }).first().click();
  await page.waitForSelector("#task-title", { timeout: 15000 });
  await page.waitForTimeout(1200);
  ok("Create Task dialog opens", await page.isVisible("#task-title"));
  ok("no 'Missing Description' warning for a no-description dialog", missingDesc.length === 0, missingDesc.join(" | "));
} catch (e) {
  fail++; console.error("CRASH", e?.stack || e);
} finally {
  if (browser) await browser.close().catch(() => {});
  await destroyUser(admin).catch(() => {});
  await db.$disconnect().catch(() => {});
  console.log(fail ? `\n  ${fail} failed` : "\n  all passed");
  process.exit(fail ? 1 : 0);
}
