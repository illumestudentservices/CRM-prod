import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import bcrypt from "bcryptjs";
import { db } from "@/lib/db";
import { validatePassword, hashResetToken } from "@/lib/password";
import { isPasswordReused, recordPasswordInHistory, PASSWORD_REUSED_MESSAGE } from "@/lib/password-history";
import { rateLimit, clientIp } from "@/lib/rate-limit";

const schema = z.object({
  token: z.string().min(1),
  password: z.string().min(1),
});

// GET — validate token (check if valid/expired without consuming it)
export async function GET(req: NextRequest) {
  // Per-IP cap: tokens are high-entropy so brute force is already impractical,
  // but nothing stopped one source hammering this check endpoint.
  if (!rateLimit(`reset-verify:${clientIp(req)}`, 40, 15 * 60 * 1000)) {
    return NextResponse.json({ valid: false, reason: "rate_limited" }, { status: 429 });
  }
  const token = new URL(req.url).searchParams.get("token");
  if (!token) return NextResponse.json({ error: "Token required" }, { status: 400 });

  try {
    const record = await db.passwordResetToken.findUnique({
      where: { token: hashResetToken(token) },
      select: { usedAt: true, expiresAt: true },
    });

    if (!record) return NextResponse.json({ valid: false, reason: "not_found" });
    if (record.usedAt) return NextResponse.json({ valid: false, reason: "used" });
    if (record.expiresAt < new Date()) return NextResponse.json({ valid: false, reason: "expired" });

    return NextResponse.json({ valid: true });
  } catch (err) {
    console.error("[verify-reset-token GET]", err);
    return NextResponse.json({ valid: false, reason: "error" });
  }
}

// POST — set new password using the magic link token
export async function POST(req: NextRequest) {
  // Per-IP cap on password-set attempts.
  if (!rateLimit(`reset-set:${clientIp(req)}`, 20, 15 * 60 * 1000)) {
    return NextResponse.json({ error: "Too many attempts. Please wait a few minutes." }, { status: 429 });
  }
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Please check the form and try again." }, { status: 422 });
  }

  const { token, password } = parsed.data;

  // Validate password complexity
  const complexity = validatePassword(password);
  if (!complexity.valid) {
    return NextResponse.json({ error: "Password does not meet requirements", details: complexity.errors }, { status: 422 });
  }

  try {
    const record = await db.passwordResetToken.findUnique({
      where: { token: hashResetToken(token) },
      include: { user: { select: { id: true } } },
    });

    if (!record) return NextResponse.json({ error: "Invalid or expired link" }, { status: 400 });
    if (record.usedAt) return NextResponse.json({ error: "This link has already been used" }, { status: 400 });
    if (record.expiresAt < new Date()) return NextResponse.json({ error: "This link has expired" }, { status: 400 });

    // The same reuse rule as the change form. Without it the forgot-password
    // flow is a way around the policy: request a link, set the old password
    // straight back.
    if (await isPasswordReused(record.userId, password)) {
      return NextResponse.json({ error: PASSWORD_REUSED_MESSAGE }, { status: 422 });
    }

    const hashed = await bcrypt.hash(password, 12);

    await db.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: record.userId },
        data: {
          password: hashed,
          mustChangePassword: false,
          passwordChangedAt: new Date(),
          loginAttempts: 0,
          lockedUntil: null,
          // A reset is how a locked-out or compromised owner takes their account
          // back, so it must evict any session an attacker already holds. The
          // owner logs in fresh afterwards and gets a token issued after this.
          sessionsRevokedAt: new Date(),
        },
      });
      await tx.passwordResetToken.update({
        where: { id: record.id },
        data: { usedAt: new Date() },
      });
      await recordPasswordInHistory(record.userId, hashed, tx);
    });

    return NextResponse.json({ success: true });
  } catch (err) {
    console.error("[verify-reset-token POST]", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
