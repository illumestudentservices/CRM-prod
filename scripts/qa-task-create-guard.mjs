/**
 * Create Task form: the Create button is gated by the Spec §1 parent rule, so a
 * category that needs a related record can't be submitted without one (which is
 * what produced the raw "parentType and parentId are both required" alert).
 *
 *   BASE_URL=http://localhost:3000 npx tsx --env-file=.env.local scripts/qa-task-create-guard.mjs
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

  await page.goto(`${BROWSER_BASE}/tasks`, { waitUntil: "domcontentloaded", timeout: 90000 });
  await page.getByRole("button", { name: "Create Task" }).first().click();
  await page.waitForSelector("#task-title", { timeout: 15000 });
  await page.fill("#task-title", "QA task guard test");

  const createBtn = page.getByRole("button", { name: "Create", exact: true });

  // Default category is Personal → no parent needed → Create enabled
  ok("default (Personal) → Create enabled", !(await createBtn.isDisabled()));

  // Switch to a category that needs a related record, pick none → Create disabled
  await page.locator("#task-category").click();
  await page.getByRole("option", { name: "Administration" }).click();
  await page.waitForTimeout(400);
  ok("needs-parent category, no record → Create DISABLED", await createBtn.isDisabled());

  // Pick a parent type + record → Create enabled again
  await page.locator("#task-parent-type").click();
  await page.getByRole("option", { name: "Recruitment partner" }).click();
  await page.waitForFunction(() => {
    const el = document.querySelector("#task-parent-id");
    return el && el.getAttribute("aria-disabled") !== "true" && !el.hasAttribute("disabled");
  }, { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(800);
  await page.locator("#task-parent-id").click();
  const opts = page.getByRole("option");
  await opts.nth(1).click(); // index 0 is "None"
  await page.waitForTimeout(400);
  ok("after choosing a record → Create enabled", !(await createBtn.isDisabled()));

  // Back to Personal → enabled (and parent cleared is irrelevant)
  await page.locator("#task-category").click();
  await page.getByRole("option", { name: "Personal", exact: true }).click();
  await page.waitForTimeout(400);
  ok("back to Personal → Create enabled", !(await createBtn.isDisabled()));
} catch (e) {
  fail++; console.error("CRASH", e?.stack || e);
} finally {
  if (browser) await browser.close().catch(() => {});
  await destroyUser(admin).catch(() => {});
  await db.$disconnect().catch(() => {});
  console.log(fail ? `\n  ${fail} failed` : "\n  all passed");
  process.exit(fail ? 1 : 0);
}
