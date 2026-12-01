import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { db } from "@/lib/db";
import type { Role } from "@prisma/client";
import { effectiveHasPermission } from "@/lib/effective-permissions";
import { activityVisibilityWhere } from "@/lib/activity-scope";
import { generatePdfFromHtml } from "@/lib/pdf-generator";
import { buildZip, type ZipEntry } from "@/lib/zip";
import { logActivity } from "@/lib/activity-logger";

/**
 * GET /api/field-operations/export
 *
 * Full-detail PDF export of Field Operations (activities) — every field, not the
 * 13-column client slice. Scoped with `activityVisibilityWhere`, so a viewer can
 * only export the activities they can see (an ICR gets their own; a supervisor
 * gets all). Every page carries an "Exported by <name> (<email>) on <when>"
 * watermark.
 *
 *   ?attachments=1  → returns a .zip containing the PDF plus every activity's
 *                     attached files (grouped in per-activity folders) and a
 *                     README with the same watermark. Otherwise returns the PDF.
 *   ?source=<id> / ?institution=<id>  → optional filters, mirroring the page.
 */

const EXPORT_CAP = 2000; // safety bound on rows per export

function esc(s: unknown): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Make a string safe to use as a file/folder name inside the zip. */
function safePathPart(s: string, fallback: string): string {
  const cleaned = s.replace(/[\/\\:*?"<>|\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim();
  return cleaned.slice(0, 80) || fallback;
}

const fmtDate = (d: Date | string | null) => {
  if (!d) return "—";
  try {
    return new Date(d).toLocaleDateString("en-CA", { year: "numeric", month: "short", day: "numeric" });
  } catch {
    return "—";
  }
};
const fmtMoney = (n: unknown) =>
  n == null ? "—" : `$${Number(n).toLocaleString("en-CA", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function activityBlock(a: any, files: { name: string }[]): string {
  const row = (label: string, value: unknown) =>
    value == null || value === "" || value === "—"
      ? ""
      : `<tr><th>${esc(label)}</th><td>${esc(value)}</td></tr>`;
  const multi = (label: string, value: unknown) =>
    value == null || value === ""
      ? ""
      : `<tr><th>${esc(label)}</th><td class="wrap">${esc(value)}</td></tr>`;

  const leadName = a.lead ? `${a.lead.firstName ?? ""} ${a.lead.lastName ?? ""}`.trim() : "";
  const attachLine = files.length
    ? files.map((f) => esc(f.name)).join(", ")
    : "None";

  return `<section class="act">
    <h2>${esc(a.title || "(untitled activity)")}</h2>
    <table class="kv">
      ${row("Type", a.type)}
      ${row("Status", a.status)}
      ${row("Date", fmtDate(a.date))}
      ${row("End date", a.endDate ? fmtDate(a.endDate) : "")}
      ${row("Actual date", a.actualDate ? fmtDate(a.actualDate) : "")}
      ${row("Logged by", a.user?.name)}
      ${row("City", a.city)}
      ${row("Country", a.country)}
      ${row("Location / venue", a.location)}
      ${row("Client (institution)", a.institution?.name)}
      ${row("Market", a.market?.name)}
      ${row("School", a.school?.name)}
      ${row("Source (partner)", a.source?.name)}
      ${row("Linked student", leadName)}
      ${row("Campaign", a.campaign?.name)}
      ${row("Event", a.event?.name)}
      ${row("Students engaged", a.studentsEngaged)}
      ${row("Counsellors engaged", a.counsellorsEngaged)}
      ${row("Leads generated", a.leadsGenerated)}
      ${row("Applications generated", a.applicationsGenerated)}
      ${row("Cost", a.cost == null ? "" : fmtMoney(a.cost))}
      ${row("ROI", a.roi)}
      ${row("Attendees", a._count?.attendees)}
      ${row("Follow-up required", a.followUpRequired ? "Yes" : "")}
      ${multi("Follow-up", a.followUpDescription || a.followUp)}
      ${row("Follow-up due", a.followUpDueDate ? fmtDate(a.followUpDueDate) : "")}
      ${multi("Topics", a.topics)}
      ${multi("Description", a.description)}
      ${multi("Outcomes", a.outcomeSummary || a.outcomes)}
      <tr><th>Attachments</th><td class="wrap">${attachLine}</td></tr>
    </table>
  </section>`;
}

function buildHtml(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  activities: any[],
  filesByActivity: Map<string, { name: string }[]>,
  exportedBy: string,
): string {
  const when = new Date().toLocaleString("en-GB");
  const stamp = `Exported by ${esc(exportedBy)} on ${esc(when)} — Illume Student Advisory Services — Confidential`;
  const blocks = activities.map((a) => activityBlock(a, filesByActivity.get(a.id) ?? [])).join("\n");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<title>Field Operations Export</title>
<style>
  * { box-sizing: border-box; }
  body { font: 11px/1.45 -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif; color:#0f2335; margin:0; padding:0 0 46px; }
  h1 { font-size:18px; color:#0f3d5c; margin:0 0 2px; }
  .sub { color:#64748b; font-size:11px; margin:0 0 14px; }
  .act { border:1px solid #e2e8f0; border-radius:8px; padding:10px 12px; margin:0 0 10px; page-break-inside:avoid; }
  .act h2 { font-size:13px; color:#0f3d5c; margin:0 0 6px; }
  table.kv { width:100%; border-collapse:collapse; }
  .kv th { width:150px; text-align:left; vertical-align:top; color:#64748b; font-weight:600; padding:2px 8px 2px 0; font-size:10.5px; }
  .kv td { padding:2px 0; vertical-align:top; }
  .kv td.wrap { white-space:pre-wrap; }
  /* position:fixed repeats on every printed page in Chromium */
  .watermark { position:fixed; bottom:0; left:0; right:0; padding:6px 0; text-align:center;
    font-size:9px; color:#94a3b8; border-top:1px solid #e2e8f0; background:#fff; }
</style></head><body>
  <h1>Field Operations — Full Export</h1>
  <p class="sub">${activities.length} ${activities.length === 1 ? "activity" : "activities"} · generated ${esc(when)}</p>
  ${blocks || '<p class="sub">No activities to export.</p>'}
  <div class="watermark">${stamp}</div>
</body></html>`;
}

export async function GET(req: NextRequest) {
  const session = await auth();
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const role = session.user.role as Role;
  if (!(await effectiveHasPermission(role, "field_operations", "read"))) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const url = new URL(req.url);
  const withAttachments = url.searchParams.get("attachments") === "1";
  const sourceId = url.searchParams.get("source");
  const institutionId = url.searchParams.get("institution");

  const scope = activityVisibilityWhere(role, session.user.id);
  const activities = await db.activity.findMany({
    where: {
      deletedAt: null,
      ...scope,
      ...(sourceId && sourceId !== "all" ? { sourceId } : {}),
      ...(institutionId && institutionId !== "all" ? { institutionId } : {}),
    },
    include: {
      user: { select: { name: true } },
      institution: { select: { name: true } },
      market: { select: { name: true } },
      school: { select: { name: true } },
      source: { select: { name: true } },
      lead: { select: { firstName: true, lastName: true } },
      campaign: { select: { name: true } },
      event: { select: { name: true } },
      _count: { select: { attendees: true } },
    },
    orderBy: { date: "desc" },
    take: EXPORT_CAP,
  });

  const ids = activities.map((a) => a.id);

  // Attachment metadata for the listing (names shown in the PDF on every export).
  const attachments = ids.length
    ? await db.attachment.findMany({
        where: { parentType: "ACTIVITY", parentId: { in: ids }, deletedAt: null },
        select: { id: true, name: true, parentId: true },
        orderBy: { createdAt: "asc" },
      })
    : [];

  const filesByActivity = new Map<string, { name: string }[]>();
  for (const f of attachments) {
    const list = filesByActivity.get(f.parentId) ?? [];
    list.push({ name: f.name });
    filesByActivity.set(f.parentId, list);
  }

  // The file bytes are fetched only when bundling a zip (they are large).
  const bytesById = new Map<string, Buffer>();
  if (withAttachments && attachments.length) {
    const blobs = await db.attachment.findMany({
      where: { id: { in: attachments.map((a) => a.id) } },
      select: { id: true, data: true },
    });
    for (const b of blobs) if (b.data) bytesById.set(b.id, Buffer.from(b.data as Uint8Array));
  }

  const exportedBy = `${session.user.name ?? "Unknown"} (${session.user.email ?? ""})`.trim();
  const html = buildHtml(activities, filesByActivity, exportedBy);

  let pdf: Buffer;
  try {
    pdf = await generatePdfFromHtml(html);
  } catch (err) {
    console.error("[field-operations/export] PDF generation failed", err);
    return NextResponse.json({ error: "Could not generate the PDF export." }, { status: 500 });
  }

  const datestamp = new Date().toISOString().slice(0, 10);

  await logActivity(session.user.id, "EXPORT", "DataExport", "field-operations", {
    format: withAttachments ? "zip" : "pdf",
    recordCount: activities.length,
    attachments: withAttachments ? attachments.length : 0,
    via: "server",
  }).catch(() => {});

  if (!withAttachments) {
    return new NextResponse(new Uint8Array(pdf), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="field-operations-${datestamp}.pdf"`,
        "Cache-Control": "no-store",
      },
    });
  }

  // Bundle the PDF + every attachment's bytes into a zip, grouped per activity.
  const titleById = new Map(activities.map((a) => [a.id, a.title as string]));
  const entries: ZipEntry[] = [
    { name: `field-operations-${datestamp}.pdf`, data: pdf },
    {
      name: "README.txt",
      data: Buffer.from(
        `Field Operations export\r\nExported by ${exportedBy}\r\nGenerated ${new Date().toLocaleString("en-GB")}\r\n` +
          `Illume Student Advisory Services — Confidential\r\n\r\n` +
          `This archive contains the full details PDF and every activity's attached files, ` +
          `grouped in per-activity folders under /attachments.\r\n`,
        "utf8",
      ),
    },
  ];
  const usedNames = new Set<string>();
  for (const f of attachments) {
    const bytes = bytesById.get(f.id);
    if (!bytes) continue;
    const folder = safePathPart(
      `${titleById.get(f.parentId) ?? "activity"} (${f.parentId.slice(0, 8)})`,
      "activity",
    );
    const fileName = safePathPart(f.name, "file");
    let path = `attachments/${folder}/${fileName}`;
    let i = 1;
    while (usedNames.has(path)) {
      path = `attachments/${folder}/${i}-${fileName}`;
      i++;
    }
    usedNames.add(path);
    entries.push({ name: path, data: bytes });
  }

  const zip = buildZip(entries);
  return new NextResponse(new Uint8Array(zip), {
    status: 200,
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="field-operations-${datestamp}.zip"`,
      "Cache-Control": "no-store",
    },
  });
}
