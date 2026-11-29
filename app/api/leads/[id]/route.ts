import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { zodErrorMessage } from "@/lib/zod-error";
import { auth } from "@/lib/auth";
import { db } from "@/lib/db";
import { auditOrigin } from "@/lib/activity-logger";
import type { Role } from "@/lib/permissions";
import { effectiveHasPermission } from "@/lib/effective-permissions";
import { trashRecord } from "@/lib/recycle-bin";
import { institutionIdsForUser } from "@/lib/lead-access";
import { inRegion } from "@/lib/region-scope";
import { redactFields, checkFieldWrites } from "@/lib/granular-permissions";
import { COUNSELLING_OUTCOME_LABELS, LEAD_TEMPERATURE_VALUES } from "@/lib/lead-options";

/** Derived from the label map so the two lists cannot drift apart. */
const COUNSELLING_OUTCOME_VALUES = Object.keys(COUNSELLING_OUTCOME_LABELS) as [
  keyof typeof COUNSELLING_OUTCOME_LABELS,
  ...(keyof typeof COUNSELLING_OUTCOME_LABELS)[]
];

// ─── Validation ───────────────────────────────────────────────────────────────

const updateLeadSchema = z.object({
  // min(1) to match the create schema — a one-letter given name is real, and
  // the schema is `.strict()`, so leaving `fullName` here would have made the
  // edit form's firstName/lastName a 422 and the name uneditable.
  firstName: z.string().min(1).optional(),
  lastName: z.string().min(1).optional(),
  email: z.string().email().optional(),
  phone: z.string().min(6).optional(),
  nationality: z.string().min(2).optional(),
  countryOfResidence: z.string().min(2).optional(),
  interestedProgram: z.string().min(2).optional(),
  faculty: z.string().optional().nullable(),
  studyLevel: z.enum(["UNDERGRADUATE", "POSTGRADUATE", "PATHWAY", "FOUNDATION"]).optional(),
  intakeYear: z.number().int().min(2020).max(2035).optional(),
  intakeMonth: z.number().int().min(1).max(12).optional(),

  /**
   * Spec §2 dedup keys — and the reason EVERY edit used to fail.
   *
   * This schema is `.strict()`, and the edit form sends `passportNumber` on
   * every save (null when the box is empty) plus `dateOfBirth` whenever it is
   * filled. Neither was listed, so zod refused the whole request:
   *
   *   422 {"error":"Validation failed",
   *        "details":{"formErrors":["Unrecognized key: \"passportNumber\""]}}
   *
   * Not "the passport was ignored" — the entire save was rejected, so nothing
   * on the form could be changed at all. Seen on production: every attempt to
   * edit a student returned 422, which is also why filling in the fields the
   * stage gate asks for appeared to do nothing whatsoever.
   *
   * Both are real editable fields with inputs on the form, so they are accepted
   * rather than stripped out of the payload.
   */
  passportNumber: z.string().min(1).optional().nullable(),
  dateOfBirth: z.string().datetime().optional().nullable(),

  notes: z.string().optional().nullable(),
  regionId: z.string().min(1).optional().nullable(),
  assignedICRId: z.string().min(1).optional().nullable(),
  institutionId: z.string().min(1).optional().nullable(),
  sourceId: z.string().min(1).optional().nullable(),
  eventId: z.string().min(1).optional().nullable(),
  lastContactedAt: z.string().datetime().optional().nullable(),

  // ─── Pipeline capture fields ──────────────────────────────────────────
  // The gate blocks progression on these, so they must be writable. Omitting
  // them meant the API accepted them, returned 200, and silently discarded
  // them — the caller believed the data was saved and the gate kept blocking.
  intendedDestination: z.string().min(1).optional().nullable(),
  preferredCountry: z.string().min(1).optional().nullable(),
  /**
   * Hot / Warm / Cold. Nullable so a judgement can be taken back off a record
   * that was set by mistake, which drops the student back behind the New Lead
   * gate rather than leaving a wrong answer standing.
   */
  leadTemperature: z.enum(LEAD_TEMPERATURE_VALUES).optional().nullable(),
  budgetRange: z
    .enum(["UNDER_10K", "FROM_10K_TO_20K", "FROM_20K_TO_35K", "FROM_35K_TO_50K", "OVER_50K", "UNDECIDED"])
    .optional()
    .nullable(),
  currentQualification: z.string().min(1).optional().nullable(),
  counsellingOutcome: z.string().min(1).optional().nullable(),
  /**
   * Spec §5 — the categorical outcome the Contacted gate now tests. The column
   * existed since the spec §5 work but was accepted by no route and written by
   * nothing, so none of the seven outcomes could be recorded.
   */
  counsellingOutcomeEnum: z
    .enum(COUNSELLING_OUTCOME_VALUES)
    .optional()
    .nullable(),
  /**
   * Spec §1 — per-channel communication preferences (migration 037).
   * Nullable so an answer can be withdrawn back to "never asked", the same
   * three-valued treatment as marketingConsent.
   */
  phoneContactConsent: z.boolean().optional().nullable(),
  smsContactConsent: z.boolean().optional().nullable(),
  whatsappContactConsent: z.boolean().optional().nullable(),
  /** Blanket override across every channel. Not three-valued — see the schema. */
  doNotContact: z.boolean().optional(),
  /** Spec §1 / §4 — marketing campaign attribution (migration 037). */
  campaignId: z.string().min(1).optional().nullable(),
  academicQualification: z.string().min(1).optional().nullable(),
  englishStatus: z
    .enum(["IELTS", "TOEFL", "PTE", "DUOLINGO", "MOI", "NATIVE_SPEAKER", "NOT_TAKEN", "EXEMPT"])
    .optional()
    .nullable(),
  eligibilityConfirmedAt: z.string().datetime().optional().nullable(),
  enrolmentDate: z.string().datetime().optional().nullable(),

  // Nullable so an answer can be withdrawn back to "never asked" — a student
  // who asks to be forgotten should not leave a standing "declined" record
  // behind. The schema is .strict(), so omitting this would make the consent
  // control on the edit form a 422.
  marketingConsent: z.boolean().optional().nullable(),
})
  // Reject unknown keys rather than dropping them. Silently discarding a field
  // while returning 200 is worse than refusing it: the caller has no way to
  // know the write did not happen.
  .strict();

// ─── Access control helper ────────────────────────────────────────────────────

async function canAccessLead(
  leadId: string,
  userId: string,
  regionId: string | null,
  role: Role
): Promise<{ allowed: boolean; lead?: Awaited<ReturnType<typeof fetchLead>> }> {
  const lead = await fetchLead(leadId);

  if (!lead) return { allowed: false };

  switch (role) {
    case "SUPER_ADMIN":
    case "HQ_EXECUTIVE":
    case "HQ_ANALYTICS":
      return { allowed: true, lead };
    case "REGIONAL_MANAGER":
      // Was `!regionId || lead.regionId === regionId` — "a manager with no
      // region belongs to every region" — which let a regionless manager open
      // any student in the organisation by id, one at a time, even once the
      // list endpoints were scoped. See lib/region-scope.ts.
      return { allowed: inRegion(lead, regionId), lead };
    case "ICR":
      return { allowed: lead.assignedICRId === userId, lead };
    case "INSTITUTION_CLIENT": {
      // Scope to the institutions this client is actually assigned to.
      // Previously `!!lead.institutionId`, which let any client read any
      // other client's students by id.
      if (!lead.institutionId) return { allowed: false, lead };
      const ids = await institutionIdsForUser(userId, role);
      return { allowed: ids.includes(lead.institutionId), lead };
    }
    default:
      return { allowed: false };
  }
}

async function fetchLead(id: string) {
  return db.lead.findFirst({
    where: { id, deletedAt: null },
    include: {
      region: { select: { id: true, name: true, code: true } },
      assignedICR: { select: { id: true, name: true, email: true, image: true } },
      institution: { select: { id: true, name: true, country: true, type: true, accountStatus: true } },
      source: { select: { id: true, name: true, type: true } },
      createdBy: { select: { id: true, name: true, email: true } },
      activities: {
        orderBy: { createdAt: "desc" },
        take: 20,
        include: { user: { select: { id: true, name: true, image: true } } },
      },
      notesLog: {
        orderBy: { createdAt: "desc" },
        select: { id: true, content: true, authorId: true, createdAt: true },
      },
      documents: {
        orderBy: { uploadedAt: "desc" },
        select: { id: true, name: true, url: true, type: true, size: true, uploadedAt: true, uploadedBy: true },
      },
    },
  });
}

// ─── GET /api/leads/[id] ──────────────────────────────────────────────────────

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await auth();
    if (!session?.user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { role, id: userId, regionId } = session.user;

    if (!(await effectiveHasPermission(role as Role, "leads", "read"))) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const { id } = await params;
    const { allowed, lead } = await canAccessLead(id, userId, regionId, role);

    if (!lead) {
      return NextResponse.json({ error: "Lead not found" }, { status: 404 });
    }
    if (!allowed) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    // Field-level read control (Phase 10). Columns the role may not read are
    // deleted from the payload rather than nulled — a null would read as "no
    // passport on file", which is a different and misleading claim.
    return NextResponse.json({ data: await redactFields(role, "leads", lead) });
  } catch (error) {
    console.error("[GET /api/leads/[id]]", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

// ─── PATCH /api/leads/[id] ────────────────────────────────────────────────────

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await auth();
    if (!session?.user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { role, id: userId, regionId } = session.user;

    if (!(await effectiveHasPermission(role as Role, "leads", "write"))) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const { id } = await params;
    const { allowed, lead } = await canAccessLead(id, userId, regionId, role);

    if (!lead) {
      return NextResponse.json({ error: "Lead not found" }, { status: 404 });
    }
    if (!allowed) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
    }

    // Stage moves must go through PATCH /api/leads/[id]/stage, which enforces
    // the pipeline gate. Accepting `stage` here would bypass every requirement
    // in the pipeline spec, so refuse it loudly rather than ignoring it.
    if (body && typeof body === "object" && "stage" in body) {
      return NextResponse.json(
        {
          error:
            "Stage cannot be changed here. Use PATCH /api/leads/[id]/stage, which enforces the pipeline requirements.",
        },
        { status: 400 }
      );
    }

    const parsed = updateLeadSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: zodErrorMessage(parsed.error), details: parsed.error.flatten() },
        { status: 422 }
      );
    }

    const updates = parsed.data;

    // Field-level write control (Phase 10). Reject the whole request rather
    // than silently dropping the offending keys — a caller who thinks they
    // updated a passport number and didn't is worse off than one who got an
    // error naming the field.
    const writeCheck = await checkFieldWrites(role as Role, "leads", updates);
    if (!writeCheck.ok) {
      return NextResponse.json(
        {
          error: `Your role cannot change: ${writeCheck.rejected.join(", ")}`,
          fields: writeCheck.rejected,
        },
        { status: 403 }
      );
    }

    // The timestamp is what makes the consent record defensible, so it moves
    // with the flag rather than being set independently. Clearing consent back
    // to "never asked" clears the date too, so a stale date cannot be read as
    // evidence of an answer that no longer exists.
    const consentStamp =
      "marketingConsent" in updates
        ? { marketingConsentAt: updates.marketingConsent === null ? null : new Date() }
        : {};

    // Same rule for the blanket do-not-contact instruction: the date is what
    // makes it defensible, and lifting the instruction clears the date so a
    // stale one cannot be read as a standing request.
    const doNotContactStamp =
      "doNotContact" in updates
        ? { doNotContactAt: updates.doNotContact ? new Date() : null }
        : {};

    const updatedLead = await db.lead.update({
      where: { id },
      data: { ...updates, ...consentStamp, ...doNotContactStamp },
      include: {
        region: { select: { id: true, name: true } },
        assignedICR: { select: { id: true, name: true, email: true } },
        institution: { select: { id: true, name: true } },
      },
    });

    // Audit log
    await db.auditLog.create({
      data: {
        userId,
        action: "UPDATE",
        entity: "Lead",
        entityId: id,
        changes: updates,
      
        ...(await auditOrigin()),
      },
    });

    return NextResponse.json({ data: updatedLead });
  } catch (error) {
    console.error("[PATCH /api/leads/[id]]", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

// ─── DELETE /api/leads/[id] — soft delete ─────────────────────────────────────

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await auth();
    if (!session?.user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { role, id: userId, regionId } = session.user;

    if (!(await effectiveHasPermission(role as Role, "leads", "delete"))) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const { id } = await params;
    const { allowed, lead } = await canAccessLead(id, userId, regionId, role);

    if (!lead) {
      return NextResponse.json({ error: "Lead not found" }, { status: 404 });
    }
    if (!allowed) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    await trashRecord({ entityType: "Lead", entityId: id, userId: session.user.id });

    await db.auditLog.create({
      data: {
        userId,
        action: "DELETE",
        entity: "Lead",
        entityId: id,
        changes: { deletedAt: new Date().toISOString() },
      
        ...(await auditOrigin()),
      },
    });

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("[DELETE /api/leads/[id]]", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
