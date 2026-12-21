import { cookies } from "next/headers";
import { eq } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { addresses, profiles, users } from "@/lib/db/schema";
import { AppError } from "@/lib/errors";
import { SESSION_COOKIE, resolveSession, type AuthPrincipal } from "./service";

/** Read the current web session from cookies. Returns null when logged out. */
export async function getWebSession(): Promise<AuthPrincipal | null> {
  const store = await cookies();
  const raw = store.get(SESSION_COOKIE)?.value;
  if (!raw) return null;
  const { db } = await getDb();
  return resolveSession(db, raw);
}

export async function requireWebSession(): Promise<AuthPrincipal> {
  const s = await getWebSession();
  if (!s) throw new AppError("UNAUTHENTICATED", "Please log in to continue", 401);
  return s;
}

/** Full user context (user + profile + default address) for the web UI. */
export async function getUserContext(userId: string) {
  const { db } = await getDb();
  const [user] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  if (!user) return null;
  const [profile] = await db.select().from(profiles).where(eq(profiles.userId, userId)).limit(1);
  if (!profile) return null;
  let address = null;
  if (profile.defaultAddressId) {
    const [a] = await db.select().from(addresses).where(eq(addresses.id, profile.defaultAddressId)).limit(1);
    address = a ?? null;
  }
  if (!address) {
    const [a] = await db.select().from(addresses).where(eq(addresses.userId, userId)).limit(1);
    address = a ?? null;
  }
  return {
    user: { id: user.id, email: user.email, name: user.name, isTestUser: user.isTestUser },
    profile: {
      diet: profile.diet,
      allergens: profile.allergens,
      city: profile.city,
      budgetPaise: profile.budgetPaise,
    },
    address,
  };
}
