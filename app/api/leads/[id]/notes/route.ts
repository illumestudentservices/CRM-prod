import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { zodErrorMessage } from "@/lib/zod-error";
import { auth } from "@/lib/auth";
import { db } from "@/lib/db";
import { effectiveHasPermission } from "@/lib/effective-permissions";
import type { Role } from "@/lib/permissions";
import { canAccessLead, institutionIdsForUser } from "@/lib/lead-access";
import { logActivity } from "@/lib/activity-logger";
import { rateLimit } from "@/lib/rate-limit";

const noteSchema = z.object({
  content: z.string().min(1, "Note content is required").max(5000),
});

// ─── GET /api/leads/:id/notes ─────────────────────────────────────────────────

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await auth();
    if (!session?.user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    if (!(await effectiveHasPermission(session.user.role, "leads", "read"))) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const { id } = await params;
    const { role, id: userId, regionId } = session.user;

    const lead = await db.lead.findUnique({
      where: { id },
      select: {
        id: true, deletedAt: true,
        regionId: true, assignedICRId: true, institutionId: true,
      },
    });

    if (!lead || lead.deletedAt) {
      return NextResponse.json({ error: "Lead not found" }, { status: 404 });
    }

    // This was the only /api/leads/[id]/* sub-route with no ownership check, so
    // leads:read alone exposed any student's notes by id — an ICR could read
    // another ICR's students and one INSTITUTION_CLIENT could read another's.
    // Notes are free text and routinely carry the most sensitive detail on a
    // student, so the module permission is not a sufficient gate on its own.
    if (!canAccessLead(lead, userId, regionId, role as Role, await institutionIdsForUser(userId, role as Role))) {
      return NextResponse.json({ error: "Lead not found" }, { status: 404 });
    }

    const notes = await db.leadNote.findMany({
      where: { leadId: id },
      orderBy: { createdAt: "desc" },
    });

    // Fetch authors
    const authorIds = [...new Set(notes.map((n) => n.authorId))];
    const authors =
      authorIds.length > 0
        ? await db.user.findMany({
            where: { id: { in: authorIds } },
            select: { id: true, name: true, image: true },
          })
        : [];

    const authorMap = Object.fromEntries(authors.map((a) => [a.id, a]));

    const notesWithAuthors = notes.map((note) => ({
      ...note,
      author: authorMap[note.authorId] ?? null,
    }));

    return NextResponse.json(notesWithAuthors);
  } catch (error) {
    console.error("[GET /api/leads/:id/notes]", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

// ─── POST /api/leads/:id/notes ────────────────────────────────────────────────

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await auth();
    if (!session?.user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    if (!(await effectiveHasPermission(session.user.role, "leads", "write"))) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    // Per-user throttle so one account cannot spam a student's note thread.
    if (!rateLimit(`lead-note:${session.user.id}`, 40, 10 * 60 * 1000)) {
      return NextResponse.json({ error: "Too many notes in a short time. Please wait a few minutes." }, { status: 429 });
    }

    const { id } = await params;
    const { role, id: userId, regionId } = session.user;

    const lead = await db.lead.findUnique({
      where: { id },
      select: {
        id: true, deletedAt: true,
        regionId: true, assignedICRId: true, institutionId: true,
      },
    });

    if (!lead || lead.deletedAt) {
      return NextResponse.json({ error: "Lead not found" }, { status: 404 });
    }

    // Same ownership rule as the read path: without it, leads:write let any
    // holder append a note to any student's record.
    if (!canAccessLead(lead, userId, regionId, role as Role, await institutionIdsForUser(userId, role as Role))) {
      return NextResponse.json({ error: "Lead not found" }, { status: 404 });
    }

    const body = await req.json();
    const parsed = noteSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json(
        { error: zodErrorMessage(parsed.error, "Invalid input") },
        { status: 400 }
      );
    }

    const { content } = parsed.data;

    // Create note + activity in a transaction
    const [note] = await db.$transaction([
      db.leadNote.create({
        data: {
          leadId: id,
          content,
          authorId: session.user.id,
        },
      }),
      db.leadActivity.create({
        data: {
          leadId: id,
          userId: session.user.id,
          type: "NOTE_ADDED",
          description: `Note added by ${session.user.name ?? "User"}`,
          metadata: { preview: content.slice(0, 100) },
        },
      }),
    ]);

    void logActivity(session.user.id, "CREATE", "LeadNote", note.id, {
      route: "leads/[id]/notes",
      leadId: id,
    });

    // Return note with author
    const author = {
      id: session.user.id,
      name: session.user.name ?? null,
      image: session.user.image ?? null,
    };

    return NextResponse.json({ ...note, author }, { status: 201 });
  } catch (error) {
    console.error("[POST /api/leads/:id/notes]", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
