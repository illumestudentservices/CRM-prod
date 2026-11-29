/**
 * "Check every form" — hit the real user-facing create/update endpoints with an
 * empty body and flag any that CRASH (500) or LEAK a technical message instead of
 * returning a clean, friendly 4xx. Empty bodies are rejected by validation before
 * any write. Destructive / side-effecting endpoints are intentionally excluded.
 *
 *   BASE_URL=http://localhost:3000 npx tsx --env-file=.env.local scripts/qa-form-error-probe.mjs
 */
import { createAndLogin, destroyUser, api, db } from "./qa-lib.mjs";

const ID = "00000000-0000-0000-0000-000000000000";
// The create/update endpoints behind the dashboard's forms and buttons.
const ENDPOINTS = [
  "/tasks", "/hr/tasks",
  "/leads", `/leads/${ID}/notes`, `/leads/${ID}/activities`, `/leads/${ID}/applications`, `/leads/${ID}/checklist`, `/leads/${ID}/close`,
  "/activities", `/activities/${ID}/tasks`,
  "/institutions", `/institutions/${ID}/contacts`, `/institutions/${ID}/contracts`, `/institutions/${ID}/documents`, `/institutions/${ID}/issues`, `/institutions/${ID}/kpis`, `/institutions/${ID}/deliverables`, `/institutions/${ID}/engagement`, `/institutions/${ID}/knowledge`,
  "/institution-interests", `/institution-interests/${ID}/stage`, `/institution-interests/${ID}/close`, `/institution-interests/${ID}/reopen`,
  "/hr/employees", "/hr/assets", "/hr/holidays", "/hr/leave", "/hr/attendance", "/hr/announcements", "/hr/timesheets", "/hr/account-requests", "/hr/performance-reviews", "/hr/succession-plans", "/hr/knowledge-base",
  "/events", `/events/${ID}/expenses`, "/event-participations",
  "/campaigns", "/markets", "/partner-contacts", `/recruitment-network/partners/${ID}/notes`,
  "/forecasts", "/icr-reports", "/compliance", "/market-intelligence/suggestions", "/knowledge/proposals",
];
const LEAK = /PrismaClient|\bprisma\b|\n\s+at\s|\.ts:\d+:\d+|Cannot read|is not a function|is not defined|undefined is not|ECONNREFUSED|Unexpected token|TypeError|ReferenceError|\[object Object\]/i;

const admin = await createAndLogin({ role: "SUPER_ADMIN", withEmployee: true });
let fail = 0, probed = 0;
const findings = [];
try {
  for (const path of ENDPOINTS) {
    let r;
    try { r = await api(admin.jar, "POST", `/api${path}`, {}); }
    catch (e) { findings.push(`${path} :: request threw ${String(e).slice(0, 60)}`); fail++; continue; }
    probed++;
    const msg = typeof r.payload?.error === "string" ? r.payload.error : JSON.stringify(r.payload ?? "").slice(0, 160);
    if (r.status === 500) { findings.push(`${path} :: 500 — ${msg.slice(0, 110)}`); fail++; }
    else if (LEAK.test(msg)) { findings.push(`${path} :: LEAK — ${msg.slice(0, 110)}`); fail++; }
    else if (r.status >= 200 && r.status < 300) { findings.push(`${path} :: accepted empty body (${r.status}) — validation gap`); fail++; }
    else console.log(`  ✓ ${path} → ${r.status} "${msg.slice(0, 70)}"`);
  }
  console.log(`\nProbed ${probed}/${ENDPOINTS.length} endpoints.`);
  for (const f of findings) console.log(`  ✗ ${f}`);
} catch (e) {
  console.error("CRASH", e?.stack || e);
} finally {
  await destroyUser(admin).catch(() => {});
  await db.$disconnect().catch(() => {});
  console.log(fail ? `\n${fail} problem(s)` : "\nall clean");
  process.exit(fail ? 1 : 0);
}
