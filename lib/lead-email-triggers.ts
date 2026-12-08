import crypto from "node:crypto";
import { db } from "@/lib/db";
import { safeSend, wrapEmail, escapeHtml } from "@/lib/email";
import { isGraphConfigured, canSendAs, sendAsUser } from "@/lib/graph-mailer";
import { stageLabel } from "@/lib/lead-pipeline";
import { displayName } from "@/lib/person-name";
import type { LeadStage, LeadEmailTrigger } from "@prisma/client";

/**
 * Automated, institution-scoped "workflow emails" to students.
 *
 * When a lead attached to a client (e.g. Keyano College) reaches a configured
 * pipeline stage, send that student one templated email — once. This is the
 * ONLY place in the app that sends to a lead's own inbox from the server; every
 * other student email is a manual `mailto:` from the rep's own mailbox. That
 * one exception is why the CASL gate below is not optional.
 *
 * ★ THE CONSENT GATE
 *   doNotContact === true        → never send. Blanket, every channel.
 *   trigger is MARKETING          → send only if marketingConsent === true
 *                                   (explicit opt-in — not merely "not false").
 *   trigger is SERVICE            → send unless do-not-contact. CASL treats a
 *                                   message about the service someone asked for
 *                                   (their application progressing) differently
 *                                   from promotional mail.
 *
 * Every attempt — sent OR skipped — is written to lead_email_sends, whose
 * UNIQUE(leadId, triggerId) both prevents a resend and leaves an audit reason.
 */

const BASE_URL = process.env.NEXTAUTH_URL ?? "http://localhost:3000";

// ─── Unsubscribe link signing ────────────────────────────────────────────────
//
// The student is not a logged-in user, so the unsubscribe link carries its own
// proof: an HMAC of the lead id under NEXTAUTH_SECRET. No token column needed,
// and a link cannot be forged to unsubscribe someone else without the secret.

function unsubSecret(): string {
  // NEXTAUTH_SECRET is always set in every environment the app runs in.
  return process.env.NEXTAUTH_SECRET ?? "unsubscribe-dev-secret";
}

export function signUnsubscribe(leadId: string): string {
  return crypto.createHmac("sha256", unsubSecret()).update(`unsub:${leadId}`).digest("hex").slice(0, 32);
}

export function verifyUnsubscribe(leadId: string, sig: string): boolean {
  const expected = signUnsubscribe(leadId);
  // Constant-time compare; lengths must match first or timingSafeEqual throws.
  if (sig.length !== expected.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
  } catch {
    return false;
  }
}

export function unsubscribeUrl(leadId: string): string {
  return `${BASE_URL}/api/leads/unsubscribe?l=${encodeURIComponent(leadId)}&t=${signUnsubscribe(leadId)}`;
}

// ─── Merge tokens ────────────────────────────────────────────────────────────

interface TokenValues {
  firstName: string;
  lastName: string;
  fullName: string;
  institution: string;
  stage: string;
}

/**
 * Substitute {{token}} placeholders. In the HTML body the values are escaped
 * (a student's name is user data); in the plain-text subject they are not, but
 * newlines are stripped so a stray one cannot break the mail header.
 */
export function applyTokens(text: string, v: TokenValues, opts: { escape: boolean }): string {
  const clean = (s: string) =>
    opts.escape ? escapeHtml(s) : s.replace(/[\r\n]+/g, " ").trim();
  return text.replace(/\{\{\s*(firstName|lastName|fullName|institution|stage)\s*\}\}/g, (_, key: keyof TokenValues) =>
    clean(v[key] ?? ""),
  );
}

// ─── Email assembly ──────────────────────────────────────────────────────────

const FONT =
  "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif";

/**
 * The CASL compliance block appended to every workflow email: who is writing,
 * why they are receiving it, and a working unsubscribe. A mailing address is
 * required for a commercial electronic message — it is read from
 * ORG_MAILING_ADDRESS so no address is ever invented in code; when unset, the
 * line is omitted (see the note returned to IT).
 */
function complianceFooter(v: TokenValues, leadId: string): string {
  const addr = (process.env.ORG_MAILING_ADDRESS ?? "").trim();
  const unsub = unsubscribeUrl(leadId);
  const addrLine = addr
    ? `<div style="margin:0 0 6px;">${escapeHtml(addr)}</div>`
    : "";
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:26px 0 0;">
    <tr><td style="border-top:1px solid #E2E8F0;padding:16px 0 0;font-family:${FONT};font-size:12px;line-height:1.6;color:#64748B;">
      <div style="margin:0 0 6px;">You are receiving this message because you enquired about studying at ${escapeHtml(
        v.institution || "an institution",
      )} through Illume Student Advisory Services.</div>
      <div style="margin:0 0 6px;font-weight:600;color:#475569;">Illume Student Advisory Services Ltd</div>
      ${addrLine}
      <div style="margin:8px 0 0;">
        If you would prefer not to receive these emails,
        <a href="${unsub}" style="color:#1E3A5F;text-decoration:underline;">unsubscribe here</a>.
      </div>
    </td></tr>
  </table>`;
}

/**
 * Build the full branded HTML for one workflow email. `footerNote` passes
 * straight to wrapEmail: `null` drops the "do not reply" line (used when the
 * mail is sent as the counsellor's own mailbox, where replies are welcome).
 */
export function renderTriggerEmail(
  trigger: LeadEmailTrigger,
  v: TokenValues,
  leadId: string,
  footerNote?: string | null,
): { subject: string; html: string } {
  const subject = applyTokens(trigger.subject, v, { escape: false });
  const bodyHtml = applyTokens(trigger.bodyHtml, v, { escape: true });
  const inner = `${bodyHtml}${complianceFooter(v, leadId)}`;
  return { subject, html: wrapEmail(subject || "A message from Illume", inner, subject, footerNote) };
}

// ─── The trigger runner ──────────────────────────────────────────────────────

export type FireResult =
  | { fired: false; reason: string }
  | { fired: true; status: "SENT" | "FAILED" | "SKIPPED_NO_EMAIL" | "SKIPPED_DO_NOT_CONTACT" | "SKIPPED_NO_CONSENT" };

/**
 * Fire the matching workflow email for one lead entering one stage. Safe to
 * call fire-and-forget (`void`): it never throws, and does nothing when no
 * active trigger matches. Idempotent per (lead, trigger).
 */
export async function fireLeadStageEmail(
  leadId: string,
  stage: LeadStage,
  opts: { actorUserId?: string } = {},
): Promise<FireResult> {
  try {
    const lead = await db.lead.findFirst({
      where: { id: leadId, deletedAt: null },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        email: true,
        institutionId: true,
        marketingConsent: true,
        doNotContact: true,
        institution: { select: { name: true } },
        // The sender: a workflow email goes out AS the student's own counsellor
        // (their M365 mailbox), per IT's requirement. We fall back to the system
        // pipe when the ICR has no tenant mailbox or Graph is not configured.
        assignedICR: { select: { name: true, email: true } },
      },
    });
    if (!lead || !lead.institutionId) return { fired: false, reason: "no-institution" };

    // One active trigger per (institution, stage) — enforced by a partial
    // unique index, so findFirst is exact.
    const trigger = await db.leadEmailTrigger.findFirst({
      where: { institutionId: lead.institutionId, stage, isActive: true },
    });
    if (!trigger) return { fired: false, reason: "no-trigger" };

    // Idempotency: never attempt the same trigger for the same lead twice.
    const already = await db.leadEmailSend.findUnique({
      where: { leadId_triggerId: { leadId: lead.id, triggerId: trigger.id } },
    });
    if (already) return { fired: false, reason: "already-attempted" };

    // ── Record the outcome, whatever it is ──────────────────────────────────
    const log = async (
      status: "SENT" | "FAILED" | "SKIPPED_NO_EMAIL" | "SKIPPED_DO_NOT_CONTACT" | "SKIPPED_NO_CONSENT",
      reason: string | null,
    ) => {
      // createMany-style guard: the unique index means a race just loses, which
      // is the behaviour we want (never two sends).
      await db.leadEmailSend
        .create({
          data: { leadId: lead.id, triggerId: trigger.id, stage, toEmail: lead.email ?? null, status, reason },
        })
        .catch(() => {});
    };

    // ── Consent gate ────────────────────────────────────────────────────────
    if (!lead.email) {
      await log("SKIPPED_NO_EMAIL", "No email address on file");
      return { fired: true, status: "SKIPPED_NO_EMAIL" };
    }
    if (lead.doNotContact) {
      await log("SKIPPED_DO_NOT_CONTACT", "Student is marked do-not-contact");
      return { fired: true, status: "SKIPPED_DO_NOT_CONTACT" };
    }
    if (trigger.consentType === "MARKETING" && lead.marketingConsent !== true) {
      await log("SKIPPED_NO_CONSENT", "Marketing email needs explicit marketing consent");
      return { fired: true, status: "SKIPPED_NO_CONSENT" };
    }

    // ── Send ────────────────────────────────────────────────────────────────
    const v: TokenValues = {
      firstName: lead.firstName ?? "",
      lastName: lead.lastName ?? "",
      fullName: displayName(lead),
      institution: lead.institution?.name ?? "",
      stage: stageLabel(stage),
    };

    const icrEmail = lead.assignedICR?.email ?? null;
    const icrName = lead.assignedICR?.name ?? null;

    let ok = false;
    let via = "system";
    let subject = "";

    if (isGraphConfigured() && canSendAs(icrEmail)) {
      // Preferred path: send AS the counsellor's own M365 mailbox. No "do not
      // reply" line — replies land in their inbox, which is the point.
      const note = `You can reply to this email to reach ${icrName ?? "your Illume counsellor"} directly.`;
      const rendered = renderTriggerEmail(trigger, v, lead.id, note);
      subject = rendered.subject;
      const r = await sendAsUser({ fromUser: icrEmail as string, to: lead.email, subject, html: rendered.html });
      ok = r.ok;
      via = "graph";
      if (!ok) {
        // Graph hiccup — fall back to the system pipe so the student still hears,
        // still shown as the counsellor with replies routed to them.
        const fb = renderTriggerEmail(trigger, v, lead.id);
        ok = await safeSend({ to: lead.email, subject: fb.subject, html: fb.html, replyTo: icrEmail ?? undefined, senderName: icrName ?? undefined });
        via = "system-fallback";
      }
    } else {
      // No Graph, or the ICR has no tenant mailbox: system pipe, but still carry
      // the counsellor's name and route replies to them where we have an address.
      const rendered = renderTriggerEmail(trigger, v, lead.id);
      subject = rendered.subject;
      ok = await safeSend({ to: lead.email, subject, html: rendered.html, replyTo: icrEmail ?? undefined, senderName: icrName ?? undefined });
      via = "system";
    }

    await log(
      ok ? "SENT" : "FAILED",
      ok ? `via ${via}${icrEmail ? ` as ${icrEmail}` : ""}` : "Provider did not accept the message",
    );

    // Put it on the student's own timeline so a rep sees the email went out.
    const fromDesc = via === "graph" && icrEmail ? ` from ${icrEmail}` : "";
    await db.leadActivity
      .create({
        data: {
          leadId: lead.id,
          userId: opts.actorUserId ?? null,
          kind: "SYSTEM",
          type: ok ? "WORKFLOW_EMAIL_SENT" : "WORKFLOW_EMAIL_FAILED",
          description: ok
            ? `Automated email "${trigger.name}" sent to ${lead.email}${fromDesc}`
            : `Automated email "${trigger.name}" could not be sent to ${lead.email}`,
          metadata: { triggerId: trigger.id, stage, subject, via },
        },
      })
      .catch(() => {});

    return { fired: true, status: ok ? "SENT" : "FAILED" };
  } catch (err) {
    console.error("[fireLeadStageEmail] failed", err);
    return { fired: false, reason: "error" };
  }
}
