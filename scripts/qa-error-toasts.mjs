/**
 * Error messages now show as in-app toasts, not the native "site says" alert box.
 * Proves: the task guard fires a toast (no browser dialog), and the institution /
 * student detail pages mount cleanly with the new useToast hook.
 *
 *   BASE_URL=http://localhost:3000 npx tsx --env-file=.env.local scripts/qa-error-toasts.mjs
 */
import { chromium } from "playwright";
import { BASE, createAndLogin, destroyUser, db } from "./qa-lib.mjs";

const BROWSER_BASE = BASE.replace("127.0.0.1", "localhost");
const admin = await createAndLogin({ role: "SUPER_ADMIN", withEmployee: true });
let browser, fail = 0;
const ok = (n, c, x = "") => { if (c) console.log(`  ✓ ${n}`); else { fail++; console.log(`  ✗ ${n} ${x}`); } };
const bodyHas = (page, t) => page.evaluate((s) => document.body.innerText.includes(s), t);

try {
  browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 950 } });
  await ctx.addCookies([...admin.jar.cookies.entries()].map(([name, value]) => ({ name, value, domain: "localhost", path: "/" })));
  const page = await ctx.newPage();
  let nativeDialog = false;
  page.on("dialog", (d) => { nativeDialog = true; d.dismiss().catch(() => {}); });

  // ── A failed task create → in-app toast, not a native alert ───────────────
  // Force the create endpoints to fail so we exercise the error path the user hit.
  await page.route("**/api/hr/tasks", (r) => r.request().method() === "POST"
    ? r.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "Simulated failure" }) })
    : r.continue());
  await page.route("**/api/tasks/bulk", (r) => r.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "Simulated failure" }) }));

  await page.goto(`${BROWSER_BASE}/tasks`, { waitUntil: "domcontentloaded", timeout: 90000 });
  await page.getByRole("button", { name: "Create Task" }).first().click();
  await page.waitForSelector("#task-title", { timeout: 15000 });
  await page.fill("#task-title", "QA toast test"); // category defaults to Personal → Create enabled
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await page.waitForFunction(() => document.body.innerText.includes("Couldn't create the task"), { timeout: 8000 }).catch(() => {});
  ok("failed create shows an in-app toast", await bodyHas(page, "Couldn't create the task"));
  ok("no native 'site says' dialog fired", nativeDialog === false);

  // ── Pages using the new hook mount cleanly ────────────────────────────────
  const inst = await db.institution.findFirst({ where: { deletedAt: null }, select: { id: true } });
  const lead = await db.lead.findFirst({ where: { deletedAt: null }, select: { id: true } });
  for (const [label, path] of [
    ["institution detail (contacts/documents panels)", inst ? `/institutions/${inst.id}` : null],
    ["student detail (institution-interests panel)", lead ? `/students/${lead.id}` : null],
  ]) {
    if (!path) { ok(`${label}: (no seed row, skipped)`, true); continue; }
    const errs = [];
    const onErr = (e) => errs.push(e.message);
    page.on("pageerror", onErr);
    const resp = await page.goto(`${BROWSER_BASE}${path}`, { waitUntil: "domcontentloaded", timeout: 90000 });
    await page.waitForTimeout(1200);
    page.off("pageerror", onErr);
    ok(`${label}: renders, no error`, (resp?.status() ?? 0) < 400 && errs.length === 0, [...new Set(errs)].join(" | "));
  }
} catch (e) {
  fail++; console.error("CRASH", e?.stack || e);
} finally {
  if (browser) await browser.close().catch(() => {});
  await destroyUser(admin).catch(() => {});
  await db.$disconnect().catch(() => {});
  console.log(fail ? `\n  ${fail} failed` : "\n  all passed");
  process.exit(fail ? 1 : 0);
}
