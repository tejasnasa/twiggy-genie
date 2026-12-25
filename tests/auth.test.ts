import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, type DbHandle } from "@/lib/db/client";
import { cityCentroids, users } from "@/lib/db/schema";
import { createTokenUser, resolveBearerToken, sha256 } from "@/lib/auth/service";
import { AppError } from "@/lib/errors";
import { eq } from "drizzle-orm";

let handle: DbHandle;

beforeAll(async () => {
  handle = await openDb({ driver: "pglite", dataDir: "memory://" });
  await handle.migrate();
  await handle.db.insert(cityCentroids).values([
    { city: "Bengaluru", lat: 12.968, lng: 77.587 },
    { city: "Mumbai", lat: 19.059, lng: 72.878 },
  ]);
});

afterAll(async () => {
  await handle.close();
});

describe("token contract logic", () => {
  it("creates a fresh user + usable bearer token for the same profile every call", async () => {
    const a = await createTokenUser(handle.db, { diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 });
    const b = await createTokenUser(handle.db, { diet: "vegetarian", allergens: ["peanuts"], city: "Bengaluru", budget: 500 });
    expect(a.token).not.toBe(b.token);
    expect(a.userId).not.toBe(b.userId);
    expect(a.token.startsWith("twg_")).toBe(true);

    const pa = await resolveBearerToken(handle.db, a.token);
    expect(pa?.userId).toBe(a.userId);
    expect(pa?.userId).not.toBe(b.userId);

    // Token is stored hashed, never raw.
    const stored = await handle.db.select().from(users).where(eq(users.id, a.userId));
    expect(stored.length).toBe(1);
    expect(JSON.stringify(stored)).not.toContain(a.token);
    expect(sha256(a.token)).toMatch(/^[a-f0-9]{64}$/);
  });

  it("rejects invalid tokens and wrong prefixes", async () => {
    expect(await resolveBearerToken(handle.db, "twg_not-a-real-token")).toBeNull();
    expect(await resolveBearerToken(handle.db, "garbage")).toBeNull();
    expect(await resolveBearerToken(handle.db, null)).toBeNull();
  });

  it("normalizes diet aliases and rejects unknown diets/cities/budgets", async () => {
    await expect(createTokenUser(handle.db, { diet: "keto" })).rejects.toMatchObject({ code: "INVALID_DIET" });
    await expect(createTokenUser(handle.db, { diet: "veg", city: "Atlantis" })).rejects.toMatchObject({ code: "INVALID_CITY" });
    await expect(createTokenUser(handle.db, { diet: "veg", budget: -5 })).rejects.toMatchObject({ code: "INVALID_BUDGET" });
    const ok = await createTokenUser(handle.db, { diet: "jain", allergens: ["milk", "groundnut"] });
    expect(ok.token.startsWith("twg_")).toBe(true);
    expect(ok).toBeTruthy();
    await expect(createTokenUser(handle.db, { diet: 123 })).rejects.toBeInstanceOf(AppError);
  });

  it("accepts city aliases and a comma-separated allergens string", async () => {
    const aliased = await createTokenUser(handle.db, { diet: "veg", city: "bangalore", allergens: "peanut, milk" });
    expect(aliased.token.startsWith("twg_")).toBe(true);
    const resolved = await resolveBearerToken(handle.db, aliased.token);
    expect(resolved?.userId).toBe(aliased.userId);
  });
});
