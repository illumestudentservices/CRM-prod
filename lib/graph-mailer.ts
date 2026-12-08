/**
 * Send email AS an Illume staff member's own M365 mailbox, via Microsoft Graph.
 *
 * Why this exists: a workflow email to a student should come from the student's
 * actual counsellor (name@illumestudentservices.ca), land in that counsellor's
 * Sent Items, and have replies go to them — not from a faceless noreply@. Staff
 * run on Microsoft 365, so Graph can do this directly.
 *
 * ★ APPLICATION PERMISSION, NOT DELEGATED. The app authenticates as itself
 *   (client-credentials) and calls POST /users/{mailbox}/sendMail. This needs
 *   the Graph APPLICATION permission `Mail.Send` with admin consent. There is
 *   no per-user OAuth sign-in — which is the whole point, because the sender is
 *   an automated trigger, not a person at a keyboard.
 *
 * ★ LOCK IT DOWN. Application `Mail.Send` can otherwise send as ANY mailbox in
 *   the tenant. Restrict it with an Exchange Application Access Policy scoped to
 *   a mail-enabled security group of the people who may be sent as (the ICRs),
 *   so a leaked secret cannot send as the CEO. See the setup notes handed to IT.
 *
 * Config (prod .env, none committed):
 *   MS_GRAPH_TENANT_ID, MS_GRAPH_CLIENT_ID, MS_GRAPH_CLIENT_SECRET
 *   MS_GRAPH_SEND_DOMAIN  (optional; defaults to illumestudentservices.ca)
 *
 * When unset, isGraphConfigured() is false and callers fall back to the system
 * mailer — so this ships dormant and nothing changes until IT wires it up.
 */

const TENANT = process.env.MS_GRAPH_TENANT_ID ?? "";
const CLIENT_ID = process.env.MS_GRAPH_CLIENT_ID ?? "";
const CLIENT_SECRET = process.env.MS_GRAPH_CLIENT_SECRET ?? "";
const SEND_DOMAIN = (process.env.MS_GRAPH_SEND_DOMAIN ?? "illumestudentservices.ca").toLowerCase();

export function isGraphConfigured(): boolean {
  return Boolean(TENANT && CLIENT_ID && CLIENT_SECRET);
}

/**
 * True only for an address we can actually send as: a real mailbox on the
 * Illume M365 domain. A staff member on gmail (there are a couple) has no
 * tenant mailbox, so Graph cannot send as them and the caller must fall back.
 */
export function canSendAs(email: string | null | undefined): boolean {
  if (!email) return false;
  return email.trim().toLowerCase().endsWith(`@${SEND_DOMAIN}`);
}

// ─── Token (client-credentials, cached in-memory) ────────────────────────────

let cachedToken: { value: string; expiresAt: number } | null = null;

async function getToken(): Promise<string | null> {
  const now = Date.now();
  // 60s safety margin so a token never expires mid-request.
  if (cachedToken && cachedToken.expiresAt - 60_000 > now) return cachedToken.value;

  try {
    const res = await fetch(`https://login.microsoftonline.com/${TENANT}/oauth2/v2.0/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: CLIENT_ID,
        client_secret: CLIENT_SECRET,
        scope: "https://graph.microsoft.com/.default",
        grant_type: "client_credentials",
      }),
    });
    if (!res.ok) {
      console.error(`[graph] token error (${res.status}):`, await res.text());
      return null;
    }
    const json = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!json.access_token) return null;
    cachedToken = {
      value: json.access_token,
      expiresAt: now + (json.expires_in ?? 3600) * 1000,
    };
    return cachedToken.value;
  } catch (err) {
    console.error("[graph] token fetch failed:", err);
    return null;
  }
}

// ─── Send ────────────────────────────────────────────────────────────────────

/**
 * Send an HTML email as `fromUser`'s mailbox. Returns ok=false (never throws)
 * so the caller can fall back to the system mailer. `saveToSentItems` keeps a
 * copy in the counsellor's Sent folder, which is half the reason to do this.
 */
export async function sendAsUser(opts: {
  fromUser: string;
  to: string;
  subject: string;
  html: string;
  replyTo?: string;
}): Promise<{ ok: boolean; error?: string }> {
  if (!isGraphConfigured()) return { ok: false, error: "Graph not configured" };
  const token = await getToken();
  if (!token) return { ok: false, error: "No Graph token" };

  const message: Record<string, unknown> = {
    subject: opts.subject,
    body: { contentType: "HTML", content: opts.html },
    toRecipients: [{ emailAddress: { address: opts.to } }],
  };
  if (opts.replyTo) {
    message.replyTo = [{ emailAddress: { address: opts.replyTo } }];
  }

  try {
    const res = await fetch(
      `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(opts.fromUser)}/sendMail`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ message, saveToSentItems: true }),
      },
    );
    // sendMail returns 202 Accepted with an empty body on success.
    if (res.status === 202) return { ok: true };
    const errText = await res.text();
    console.error(`[graph] sendMail error (${res.status}) as ${opts.fromUser}:`, errText);
    return { ok: false, error: `Graph ${res.status}` };
  } catch (err) {
    console.error("[graph] sendMail failed:", err);
    return { ok: false, error: "Graph request failed" };
  }
}
