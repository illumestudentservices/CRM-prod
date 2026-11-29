import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { zodErrorMessage } from "@/lib/zod-error";
import { auth } from "@/lib/auth";
import { db } from "@/lib/db";
import type { Role } from "@/lib/permissions";
import { effectiveHasPermission } from "@/lib/effective-permissions";
import { displayName } from "@/lib/person-name";
import { blindIndex } from "@/lib/field-crypto";

/// Spec §2 — before creating a new Student Profile, search for matches.
///
/// Match strategy (spec-compliant):
///   * Exact email → strongest signal
///   * Exact phone → strong signal
///   * (firstName + lastName) case-insensitive → weak
///   * Combined weak matches (name + partial phone) → moderate
///
/// Each match carries a confidence label so the UI can present clearly:
///   HIGH   - single strong match (email or phone exact)
///   MEDIUM - name + country match
///   LOW    - name-only match
const schema = z.object({
  firstName: z.string().optional(),
  lastName: z.string().optional(),
  email: z.string().optional(),
  phone: z.string().optional(),
  countryOfResidence: z.string().optional(),
  /// Spec §2 — DOB and passport are the two strongest identity signals
  /// after email. When present, treat an exact match as HIGH confidence.
  dateOfBirth: z.string().optional(),
  passportNumber: z.string().optional(),
});

interface MatchResult {
  id: string;
  displayName: string;
  email: string | null;
  phone: string | null;
  countryOfResidence: string;
  confidence: "HIGH" | "MEDIUM" | "LOW";
  matchedOn: string[];
  interestCount: number;
  currentOwner: { id: string; name: string | null } | null;
}

export async function POST(req: NextRequest) {
  try {
    const session = await auth();
    if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const { role } = session.user;
    if (!(await effectiveHasPermission(role as Role, "leads", "read"))) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    // This searches the whole lead table by email, phone, date of birth and
    // passport number and reports whether a match exists. INSTITUTION_CLIENT
    // holds leads:read, so the module permission alone let a partner university
    // probe for any student's presence by identifier — the results are not
    // tenancy-scoped and cannot usefully be, because the answer itself ("this
    // passport is already known to Illume") is the disclosure. Duplicate checking
    // is an internal staff task, so the role is refused outright.
    if (role === "INSTITUTION_CLIENT") {
      return NextResponse.json(
        { error: "Duplicate matching is not available to institution accounts" },
        { status: 403 }
      );
    }

    let body: unknown;
    try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: zodErrorMessage(parsed.error), details: parsed.error.flatten() }, { status: 422 });
    }
    const { firstName, lastName, email, phone, countryOfResidence, dateOfBirth, passportNumber } = parsed.data;

    if (!email && !phone && !firstName && !passportNumber && !dateOfBirth) {
      return NextResponse.json({ matches: [] });
    }

    // Build an OR of candidate signals — never match on an empty string.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const orConditions: any[] = [];
    if (email && email.length > 3) orConditions.push({ email: { equals: email, mode: "insensitive" } });
    if (phone && phone.length > 5) orConditions.push({ phone: { equals: phone } });
    if (passportNumber && passportNumber.length >= 3) {
      // passportNumber is encrypted at rest with a random IV, so it cannot be
      // matched by equality. Look it up through its blind index instead — a
      // deterministic, case- and whitespace-insensitive HMAC — which is exactly
      // what the old `mode: "insensitive"` equality did, without decrypting.
      orConditions.push({ passportNumberHash: blindIndex(passportNumber) });
    }
    if (dateOfBirth) {
      // Match date only (ignore time-of-day noise from timezone-shifted inputs).
      const d = new Date(dateOfBirth);
      if (!Number.isNaN(d.getTime())) {
        const day = new Date(d.getFullYear(), d.getMonth(), d.getDate());
        const next = new Date(day);
        next.setDate(next.getDate() + 1);
        orConditions.push({ dateOfBirth: { gte: day, lt: next } });
      }
    }
    if (firstName && lastName) {
      orConditions.push({
        AND: [
          { firstName: { equals: firstName, mode: "insensitive" } },
          { lastName: { equals: lastName, mode: "insensitive" } },
        ],
      });
    }
    if (orConditions.length === 0) return NextResponse.json({ matches: [] });

    const candidates = await db.lead.findMany({
      where: { deletedAt: null, OR: orConditions },
      select: {
        id: true, firstName: true, lastName: true, email: true, phone: true,
        countryOfResidence: true,
        dateOfBirth: true, passportNumber: true,
        assignedICR: { select: { id: true, name: true } },
        _count: { select: { institutionInterests: true } },
      },
      take: 25,
    });

    const results: MatchResult[] = candidates.map((c) => {
      const matched: string[] = [];
      let confidence: "HIGH" | "MEDIUM" | "LOW" = "LOW";
      if (email && c.email?.toLowerCase() === email.toLowerCase()) { matched.push("email"); confidence = "HIGH"; }
      if (phone && c.phone === phone) { matched.push("phone"); confidence = "HIGH"; }
      if (passportNumber && c.passportNumber && c.passportNumber.toLowerCase() === passportNumber.toLowerCase()) {
        matched.push("passport"); confidence = "HIGH";
      }
      if (dateOfBirth && c.dateOfBirth) {
        const inD = new Date(dateOfBirth);
        const rowD = new Date(c.dateOfBirth);
        if (inD.getFullYear() === rowD.getFullYear() && inD.getMonth() === rowD.getMonth() && inD.getDate() === rowD.getDate()) {
          matched.push("dob");
          if (confidence !== "HIGH") confidence = "MEDIUM";
        }
      }
      if (firstName && lastName && c.firstName.toLowerCase() === firstName.toLowerCase() && c.lastName.toLowerCase() === lastName.toLowerCase()) {
        matched.push("name");
        if (confidence !== "HIGH") {
          confidence = countryOfResidence && c.countryOfResidence.toLowerCase() === countryOfResidence.toLowerCase()
            ? "MEDIUM" : "LOW";
          if (countryOfResidence && c.countryOfResidence.toLowerCase() === countryOfResidence.toLowerCase()) matched.push("country");
        }
      }
      return {
        id: c.id,
        displayName: displayName({ firstName: c.firstName, lastName: c.lastName }),
        email: c.email,
        phone: c.phone,
        countryOfResidence: c.countryOfResidence,
        confidence,
        matchedOn: matched,
        interestCount: c._count.institutionInterests,
        currentOwner: c.assignedICR,
      };
    });

    // Rank HIGH before MEDIUM before LOW
    const order = { HIGH: 0, MEDIUM: 1, LOW: 2 };
    results.sort((a, b) => order[a.confidence] - order[b.confidence]);

    return NextResponse.json({ matches: results });
  } catch (err) {
    console.error("[POST /api/leads/find-matches]", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
