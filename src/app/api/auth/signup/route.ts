import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { getDb } from "@/lib/db/client";
import {
  SESSION_COOKIE,
  createSession,
  createUserWithProfile,
  normalizeEmail,
  parseProfileInput,
} from "@/lib/auth/service";
import { AppError, errorResponse, readJson } from "@/lib/errors";
import { users } from "@/lib/db/schema";
import { eq } from "drizzle-orm";

export const runtime = "nodejs";

export async function POST(req: Request) {
  try {
    const body = (await readJson(req)) as Record<string, unknown>;
    const email = normalizeEmail(body.email);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new AppError("INVALID_EMAIL", "Enter a valid email address", 400);
    }
    const password = String(body.password ?? "");
    if (password.length < 8) {
      throw new AppError("WEAK_PASSWORD", "Password must be at least 8 characters", 400);
    }
    const name = typeof body.name === "string" && body.name.trim() ? body.name.trim().slice(0, 80) : null;
    const { db } = await getDb();
    const existing = await db.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1);
    if (existing.length > 0) {
      throw new AppError("EMAIL_TAKEN", "An account with this email already exists", 409);
    }
    const profileInput = await parseProfileInput(db, {
      diet: body.diet,
      allergens: body.allergens,
      city: body.city,
      budget: body.budget,
    });
    const passwordHash = await bcrypt.hash(password, 10);
    const { userId } = await createUserWithProfile(db, {
      email,
      passwordHash,
      name,
      profile: profileInput,
    });
    const { rawToken, expiresAt } = await createSession(db, userId);
    const res = NextResponse.json(
      {
        user: { id: userId, email, name },
        profile: profileInput,
      },
      { status: 201 },
    );
    res.cookies.set(SESSION_COOKIE, rawToken, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      expires: expiresAt,
    });
    return res;
  } catch (err) {
    return errorResponse(err);
  }
}
