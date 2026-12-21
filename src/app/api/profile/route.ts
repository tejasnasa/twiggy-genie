import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { addresses, cityCentroids, profiles } from "@/lib/db/schema";
import { requireWebSession, getUserContext } from "@/lib/auth/session";
import { parseProfileInput } from "@/lib/auth/service";
import { errorResponse, readJson } from "@/lib/errors";

export const runtime = "nodejs";

export async function GET() {
  try {
    const session = await requireWebSession();
    const ctx = await getUserContext(session.userId);
    return NextResponse.json(ctx);
  } catch (err) {
    return errorResponse(err);
  }
}

export async function PATCH(req: Request) {
  try {
    const session = await requireWebSession();
    const body = (await readJson(req)) as Record<string, unknown>;
    const { db } = await getDb();
    const [current] = await db.select().from(profiles).where(eq(profiles.userId, session.userId)).limit(1);
    if (!current) throw new Error("profile missing");
    const parsed = await parseProfileInput(db, {
      diet: body.diet !== undefined ? body.diet : current.diet,
      allergens: body.allergens !== undefined ? body.allergens : current.allergens,
      city: body.city !== undefined ? body.city : current.city,
      budget: body.budget !== undefined ? body.budget : current.budgetPaise / 100,
    });
    await db
      .update(profiles)
      .set({
        diet: parsed.diet,
        allergens: parsed.allergens,
        city: parsed.city,
        budgetPaise: parsed.budgetPaise,
        updatedAt: new Date(),
      })
      .where(eq(profiles.userId, session.userId));

    // Keep the default address aligned with the city centroid when city changes.
    if (current.defaultAddressId) {
      const centroid = (await db.select().from(cityCentroids)).find((c) => c.city === parsed.city);
      if (centroid) {
        await db
          .update(addresses)
          .set({ city: parsed.city, area: parsed.city, lat: centroid.lat, lng: centroid.lng })
          .where(eq(addresses.id, current.defaultAddressId));
      }
    }
    const ctx = await getUserContext(session.userId);
    return NextResponse.json(ctx);
  } catch (err) {
    return errorResponse(err);
  }
}
