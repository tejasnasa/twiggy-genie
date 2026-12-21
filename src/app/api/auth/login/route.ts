import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { eq } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { profiles, users } from "@/lib/db/schema";
import { SESSION_COOKIE, createSession, normalizeEmail } from "@/lib/auth/service";
import { AppError, errorResponse, readJson } from "@/lib/errors";

export const runtime = "nodejs";

export async function POST(req: Request) {
  try {
    const body = (await readJson(req)) as Record<string, unknown>;
    const email = normalizeEmail(body.email);
    const password = String(body.password ?? "");
    if (!email || !password) {
      throw new AppError("INVALID_CREDENTIALS", "Email and password are required", 401);
    }
    const { db } = await getDb();
    const [user] = await db.select().from(users).where(eq(users.email, email)).limit(1);
    if (!user?.passwordHash) {
      throw new AppError("INVALID_CREDENTIALS", "Incorrect email or password", 401);
    }
    const ok = await bcrypt.compare(password, user.passwordHash);
    if (!ok) throw new AppError("INVALID_CREDENTIALS", "Incorrect email or password", 401);

    const { rawToken, expiresAt } = await createSession(db, user.id);
    const [profile] = await db.select().from(profiles).where(eq(profiles.userId, user.id)).limit(1);
    const res = NextResponse.json({
      user: { id: user.id, email: user.email, name: user.name },
      profile: profile
        ? { diet: profile.diet, allergens: profile.allergens, city: profile.city, budgetPaise: profile.budgetPaise }
        : null,
    });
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
