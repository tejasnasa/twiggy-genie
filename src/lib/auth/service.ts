import { createHash, randomBytes, randomUUID } from "node:crypto";
import { and, eq, gt } from "drizzle-orm";
import type { Database } from "@/lib/db/client";
import { addresses, apiTokens, cityCentroids, profiles, sessions, users } from "@/lib/db/schema";
import { canonicalCity, normalizeAllergens, normalizeDiet, type Diet } from "@/lib/domain/guardrails";
import { rupeesToPaise } from "@/lib/domain/pricing";
import { AppError } from "@/lib/errors";

export const TOKEN_PREFIX = "twg_";
const DEFAULT_CITY = "Bengaluru";
const DEFAULT_BUDGET_RUPEES = 500;
const TOKEN_TTL_DAYS = 365;
const SESSION_TTL_DAYS = 30;

export function newId(prefix: string): string {
  return `${prefix}_${randomUUID().replace(/-/g, "")}`;
}

export function sha256(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

export function generateOpaqueToken(prefix = TOKEN_PREFIX): { token: string; tokenHash: string } {
  const token = `${prefix}${randomBytes(32).toString("base64url")}`;
  return { token, tokenHash: sha256(token) };
}

export function normalizeEmail(raw: unknown): string {
  return String(raw ?? "").trim().toLowerCase();
}

export type ProfileInput = {
  diet?: unknown;
  allergens?: unknown;
  city?: unknown;
  budget?: unknown;
};

export type NormalizedProfileInput = {
  diet: Diet;
  allergens: string[];
  city: string;
  budgetPaise: number;
};

/** Parse/validate the loose profile payload accepted by signup and /api/auth/token. */
export async function parseProfileInput(db: Database, input: ProfileInput): Promise<NormalizedProfileInput> {
  let diet: Diet = "nonveg";
  if (input.diet !== undefined) {
    const parsed = normalizeDiet(input.diet);
    if (!parsed) {
      throw new AppError("INVALID_DIET", "diet must be one of: veg, jain, vegetarian, nonveg", 400);
    }
    diet = parsed;
  }

  let city = DEFAULT_CITY;
  if (input.city !== undefined) {
    if (typeof input.city !== "string" || input.city.trim().length === 0) {
      throw new AppError("INVALID_CITY", "city must be a non-empty string", 400);
    }
    city = canonicalCity(input.city);
  }
  const cities = await db.select().from(cityCentroids);
  const known = cities.find((c) => c.city.toLowerCase() === city.toLowerCase());
  if (!known) {
    throw new AppError("INVALID_CITY", `Unknown city "${city}". Supported: ${cities.map((c) => c.city).join(", ")}`, 400);
  }
  city = known.city;

  let budgetPaise = rupeesToPaise(DEFAULT_BUDGET_RUPEES);
  if (input.budget !== undefined && input.budget !== null) {
    const b = Number(input.budget);
    if (!Number.isFinite(b) || b <= 0) {
      throw new AppError("INVALID_BUDGET", "budget must be a positive number (rupees)", 400);
    }
    budgetPaise = rupeesToPaise(b);
  }

  // Accept an array (contract) or a comma/semicolon-separated list for convenience.
  if (
    input.allergens !== undefined &&
    input.allergens !== null &&
    !Array.isArray(input.allergens) &&
    typeof input.allergens !== "string"
  ) {
    throw new AppError("INVALID_ALLERGENS", "allergens must be an array of strings", 400);
  }
  const allergens = normalizeAllergens(input.allergens ?? []);

  return { diet, allergens, city, budgetPaise };
}

export async function createUserWithProfile(
  db: Database,
  opts: {
    email?: string | null;
    passwordHash?: string | null;
    name?: string | null;
    isTestUser?: boolean;
    profile: NormalizedProfileInput;
  },
): Promise<{ userId: string; addressId: string }> {
  const userId = newId("usr");
  const addressId = newId("addr");
  const centroid = (await db.select().from(cityCentroids)).find((c) => c.city === opts.profile.city);
  if (!centroid) throw new AppError("INVALID_CITY", `Unknown city "${opts.profile.city}"`, 400);

  await db.transaction(async (tx) => {
    await tx.insert(users).values({
      id: userId,
      email: opts.email ?? null,
      passwordHash: opts.passwordHash ?? null,
      name: opts.name ?? null,
      isTestUser: opts.isTestUser ?? false,
    });
    await tx.insert(profiles).values({
      userId,
      diet: opts.profile.diet,
      allergens: opts.profile.allergens,
      city: opts.profile.city,
      budgetPaise: opts.profile.budgetPaise,
      defaultAddressId: addressId,
    });
    await tx.insert(addresses).values({
      id: addressId,
      userId,
      label: "Home",
      line1: "Default address",
      area: opts.profile.city,
      city: opts.profile.city,
      pincode: "",
      lat: centroid.lat,
      lng: centroid.lng,
      isDefault: true,
    });
  });
  return { userId, addressId };
}

export async function issueApiToken(db: Database, userId: string, label = "api"): Promise<string> {
  const { token, tokenHash } = generateOpaqueToken();
  const expiresAt = new Date(Date.now() + TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000);
  await db.insert(apiTokens).values({ tokenHash, userId, label, expiresAt });
  return token;
}

/** Contract endpoint: POST /api/auth/token — always creates a fresh user. */
export async function createTokenUser(db: Database, input: ProfileInput): Promise<{ token: string; userId: string }> {
  const profile = await parseProfileInput(db, input ?? {});
  const { userId } = await createUserWithProfile(db, { profile, isTestUser: true, name: "API User" });
  const token = await issueApiToken(db, userId, "test-token");
  return { token, userId };
}

export type AuthPrincipal = {
  userId: string;
  tokenHash?: string;
};

/** Resolve Authorization: Bearer <token> to a user. Returns null when invalid/expired. */
export async function resolveBearerToken(db: Database, rawToken: string | null | undefined): Promise<AuthPrincipal | null> {
  if (!rawToken) return null;
  const token = rawToken.trim();
  if (!token.startsWith(TOKEN_PREFIX)) return null;
  const tokenHash = sha256(token);
  const rows = await db
    .select({ userId: apiTokens.userId })
    .from(apiTokens)
    .where(and(eq(apiTokens.tokenHash, tokenHash), gt(apiTokens.expiresAt, new Date())))
    .limit(1);
  if (rows.length === 0) return null;
  return { userId: rows[0].userId, tokenHash };
}

export function bearerFromRequest(req: Request): string | null {
  const h = req.headers.get("authorization") ?? req.headers.get("Authorization");
  if (!h) return null;
  const m = /^Bearer\s+(.+)$/i.exec(h.trim());
  return m ? m[1].trim() : null;
}

// ---------------------------------------------------------------------------
// Cookie sessions for the web app
// ---------------------------------------------------------------------------

export const SESSION_COOKIE = "twiggy_session";

export async function createSession(db: Database, userId: string): Promise<{ rawToken: string; expiresAt: Date }> {
  const rawToken = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + SESSION_TTL_DAYS * 24 * 60 * 60 * 1000);
  await db.insert(sessions).values({ idHash: sha256(rawToken), userId, expiresAt });
  return { rawToken, expiresAt };
}

export async function resolveSession(db: Database, rawToken: string | undefined | null): Promise<AuthPrincipal | null> {
  if (!rawToken) return null;
  const rows = await db
    .select({ userId: sessions.userId })
    .from(sessions)
    .where(and(eq(sessions.idHash, sha256(rawToken)), gt(sessions.expiresAt, new Date())))
    .limit(1);
  if (rows.length === 0) return null;
  return { userId: rows[0].userId };
}

export async function deleteSession(db: Database, rawToken: string | undefined | null): Promise<void> {
  if (!rawToken) return;
  await db.delete(sessions).where(eq(sessions.idHash, sha256(rawToken)));
}
