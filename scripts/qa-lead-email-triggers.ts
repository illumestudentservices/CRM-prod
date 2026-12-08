/**
 * Offline checks for the workflow-email building blocks — the parts that do not
 * touch the DB: merge-token substitution (and its escaping), the unsubscribe
 * signature, and the rendered email's compliance block.
 *
 *   npx tsx --env-file=.env scripts/qa-lead-email-triggers.ts
 *
 * The consent gate and idempotency are DB-bound and are verified live on prod
 * after deploy (create a Keyano trigger, move a test lead, read lead_email_sends).
 */
import { applyTokens, signUnsubscribe, verifyUnsubscribe, unsubscribeUrl, renderTriggerEmail } from "../lib/lead-email-triggers";
import { canSendAs, isGraphConfigured } from "../lib/graph-mailer";
import type { LeadEmailTrigger } from "@prisma/client";

let pass = 0, fail = 0;
function check(name: string, cond: boolean) {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}`); }
}

const vals = { firstName: "José", lastName: "O'Hara", fullName: "José O'Hara", institution: "Keyano College", stage: "New Lead" };

console.log("Merge tokens");
check("subject substitutes raw", applyTokens("Welcome to {{institution}}", vals, { escape: false }) === "Welcome to Keyano College");
check("body escapes the apostrophe in a name",
  applyTokens("Hi {{lastName}}", vals, { escape: true }) === "Hi O&#39;Hara");
check("unknown token left untouched", applyTokens("Hi {{unknown}}", vals, { escape: true }) === "Hi {{unknown}}");
check("subject strips newlines from a value", applyTokens("{{firstName}}", { ...vals, firstName: "x\ny" }, { escape: false }) === "x y");

console.log("Unsubscribe signature");
const sig = signUnsubscribe("lead_abc123");
check("verifies its own signature", verifyUnsubscribe("lead_abc123", sig));
check("rejects a tampered signature", !verifyUnsubscribe("lead_abc123", sig.slice(0, -1) + (sig.endsWith("0") ? "1" : "0")));
check("rejects a different lead id", !verifyUnsubscribe("lead_other", sig));
check("url carries lead id and token", unsubscribeUrl("lead_abc123").includes("l=lead_abc123") && unsubscribeUrl("lead_abc123").includes(`t=${sig}`));

console.log("Rendered email");
const trigger = {
  id: "t1", institutionId: "i1", stage: "NEW_LEAD", name: "welcome",
  subject: "Hello {{firstName}}", bodyHtml: "<p>Hi {{firstName}}, welcome to {{institution}}.</p>",
  consentType: "SERVICE", isActive: true, createdById: "u1", createdAt: new Date(), updatedAt: new Date(),
} as unknown as LeadEmailTrigger;
const { subject, html } = renderTriggerEmail(trigger, vals, "lead_abc123");
check("subject rendered", subject === "Hello José");
check("body present", html.includes("welcome to Keyano College"));
check("unsubscribe link present", html.includes("/api/leads/unsubscribe?l=lead_abc123"));
check("identifies the sender", html.includes("Illume Student Advisory Services"));
check("names why they received it", html.toLowerCase().includes("you are receiving this message because"));

const withDoNotReply = renderTriggerEmail(trigger, vals, "lead_abc123").html;
const asCounsellor = renderTriggerEmail(trigger, vals, "lead_abc123", null).html;
check("default footer warns do-not-reply", withDoNotReply.toLowerCase().includes("do not reply"));
check("counsellor send drops do-not-reply", !asCounsellor.toLowerCase().includes("do not reply"));

console.log("Graph send-as gate");
check("sends as an Illume .ca mailbox", canSendAs("annie@illumestudentservices.ca"));
check("rejects a gmail staff address", !canSendAs("someone@gmail.com"));
check("rejects a null address", !canSendAs(null));
check("isGraphConfigured returns a boolean", typeof isGraphConfigured() === "boolean");

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
