/**
 * Smoke-crawl the dashboard as a Super Admin and flag any page that throws a JS
 * error, returns 5xx, or renders an error/NaN/undefined. Surfaces real broken pages.
 *
 *   BASE_URL=http://localhost:3000 npx tsx --env-file=.env.local scripts/qa-page-crawl.mjs
 */
import { chromium } from "playwright";
import { BASE, createAndLogin, destroyUser, db } from "./qa-lib.mjs";

const BROWSER_BASE = BASE.replace("127.0.0.1", "localhost");
const admin = await createAndLogin({ role: process.env.ROLE || "SUPER_ADMIN", withEmployee: true });

const STATIC = [
  "/dashboard", "/account", "/activities", "/activity-log", "/analytics", "/directory",
  "/events", "/field-operations", "/forecasting", "/hr", "/hr/leave-policies", "/icr-transition",
  "/institutions", "/knowledge", "/market-intelligence", "/markets", "/notifications",
  "/recruitment-network", "/recruitment-network/campaigns", "/recruitment-network/events",
  "/recruitment-network/partners", "/recruitment-network/performance", "/recruitment-planning",
  "/recruitment-planning/campaigns", "/recruitment-planning/events", "/recycle-bin", "/reports",
  "/reports/auto-populate", "/reports/icr-monthly", "/reports/new", "/reports/qbr",
  "/risk-compliance", "/search", "/settings", "/stakeholders", "/students", "/students/import",
  "/students/offline", "/tasks", "/travel", "/whatsapp",
];

let browser;
const broken = [];
try {
  // Dynamic detail pages with real ids
  const [inst, lead, partner, event, plan] = await Promise.all([
    db.institution.findFirst({ where: { deletedAt: null }, select: { id: true } }),
    db.lead.findFirst({ where: { deletedAt: null }, select: { id: true } }),
    db.recruitmentPartner.findFirst({ where: { deletedAt: null }, select: { id: true } }),
    db.event.findFirst({ where: { deletedAt: null }, select: { id: true } }),
    db.quarterlyRecruitmentPlan.findFirst({ select: { id: true } }).catch(() => null),
  ]);
  const routes = [...STATIC];
  if (inst) routes.push(`/institutions/${inst.id}`);
  if (lead) routes.push(`/students/${lead.id}`);
  if (partner) routes.push(`/recruitment-network/partners/${partner.id}`);
  if (event) routes.push(`/events/${event.id}`);
  if (plan) routes.push(`/recruitment-planning/${plan.id}`);

  browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 950 } });
  await ctx.addCookies([...admin.jar.cookies.entries()].map(([name, value]) => ({ name, value, domain: "localhost", path: "/" })));
  const page = await ctx.newPage();

  for (const path of routes) {
    const errs = [];
    const onErr = (e) => errs.push(`JS: ${e.message.split("\n")[0]}`);
    const onResp = (r) => { if (r.status() >= 500 && r.url().includes(BROWSER_BASE)) errs.push(`HTTP ${r.status()} ${r.url().replace(BROWSER_BASE, "")}`); };
    page.on("pageerror", onErr); page.on("response", onResp);
    let status = 0;
    try {
      const resp = await page.goto(`${BROWSER_BASE}${path}`, { waitUntil: "domcontentloaded", timeout: 60000 });
      status = resp?.status() ?? 0;
      await page.waitForTimeout(1200);
      const body = await page.locator("body").innerText();
      if (/Application error|client-side exception|Unhandled Runtime|This page could not be found|\bInternal Server Error\b/i.test(body)) errs.push("error text in body");
      if (/\bNaN\b/.test(body)) errs.push("NaN in body");
      if (/\bundefined\b/.test(body)) errs.push("'undefined' in body");
    } catch (e) {
      errs.push(`nav: ${String(e).split("\n")[0]}`);
    }
    page.off("pageerror", onErr); page.off("response", onResp);
    const uniq = [...new Set(errs)];
    if (status >= 400 || uniq.length) {
      broken.push({ path, status, errs: uniq });
      console.log(`  ✗ ${path} [${status}] ${uniq.join(" | ")}`);
    } else {
      console.log(`  ✓ ${path}`);
    }
  }
} catch (e) {
  console.error("CRASH", e?.stack || e);
} finally {
  if (browser) await browser.close().catch(() => {});
  await destroyUser(admin).catch(() => {});
  await db.$disconnect().catch(() => {});
  console.log(`\n=== ${broken.length} page(s) with problems ===`);
  for (const b of broken) console.log(`  ${b.path} [${b.status}] ${b.errs.join(" | ")}`);
  process.exit(0);
}
