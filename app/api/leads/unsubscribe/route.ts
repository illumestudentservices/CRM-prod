import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { verifyUnsubscribe } from "@/lib/lead-email-triggers";

/**
 * GET /api/leads/unsubscribe?l=<leadId>&t=<signature>
 *
 * The one-click unsubscribe target for automated workflow emails. PUBLIC — the
 * recipient is a prospective student, not a logged-in user, so the link proves
 * itself with an HMAC of the lead id (see lib/lead-email-triggers). On success
 * the lead is marked do-not-contact across every channel and a branded
 * confirmation page is returned. Registered as a public route in proxy.ts.
 *
 * Always returns a friendly HTML page (never JSON): a human clicked a link in
 * an inbox and must see words, not a 400 body.
 */

function page(title: string, message: string, ok: boolean): NextResponse {
  const accent = ok ? "#15803D" : "#B91C1C";
  const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${title} — Illume</title></head>
<body style="margin:0;background:#F1F5F9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;color:#0F172A;">
  <div style="max-width:560px;margin:60px auto;padding:0 20px;">
    <div style="background:#fff;border:1px solid #E2E8F0;border-radius:14px;overflow:hidden;">
      <div style="background:#1E3A5F;height:4px;"></div>
      <div style="padding:36px 36px 40px;">
        <div style="font-size:12px;font-weight:700;letter-spacing:.08em;color:#1E3A5F;text-transform:uppercase;">Illume Student Advisory Services</div>
        <h1 style="font-size:22px;margin:14px 0 10px;color:${accent};">${title}</h1>
        <p style="font-size:15px;line-height:1.6;color:#475569;margin:0;">${message}</p>
      </div>
    </div>
    <p style="text-align:center;font-size:12px;color:#94A3B8;margin:18px 0 0;">&copy; ${new Date().getFullYear()} Illume Student Advisory Services</p>
  </div>
</body></html>`;
  return new NextResponse(html, {
    status: ok ? 200 : 400,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
  });
}

export async function GET(req: NextRequest) {
  const url = new URL(req.url);
  const leadId = url.searchParams.get("l") ?? "";
  const sig = url.searchParams.get("t") ?? "";

  if (!leadId || !sig || !verifyUnsubscribe(leadId, sig)) {
    return page(
      "Link not valid",
      "This unsubscribe link is invalid or incomplete. If you keep receiving emails you did not ask for, please reply to the Illume counsellor who contacted you.",
      false,
    );
  }

  try {
    const lead = await db.lead.findFirst({ where: { id: leadId, deletedAt: null }, select: { id: true, doNotContact: true } });
    if (!lead) {
      // A valid signature but no live record — treat as already handled rather
      // than leaking whether an id exists.
      return page("You're unsubscribed", "You will not receive further automated emails from Illume.", true);
    }

    if (!lead.doNotContact) {
      await db.lead.update({
        where: { id: lead.id },
        data: { doNotContact: true, doNotContactAt: new Date() },
      });
      await db.leadActivity
        .create({
          data: {
            leadId: lead.id,
            userId: null,
            kind: "SYSTEM",
            type: "UNSUBSCRIBE",
            description: "Student unsubscribed via a workflow-email link; marked do-not-contact.",
          },
        })
        .catch(() => {});
    }

    return page(
      "You're unsubscribed",
      "You will no longer receive automated emails from Illume. Your preference has been recorded. If this was a mistake, reply to your Illume counsellor and they can restore contact.",
      true,
    );
  } catch (err) {
    console.error("[unsubscribe] failed", err);
    return page(
      "Something went wrong",
      "We could not update your preference just now. Please try again shortly, or reply to the Illume counsellor who contacted you.",
      false,
    );
  }
}
