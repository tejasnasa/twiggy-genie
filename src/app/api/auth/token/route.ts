import { NextResponse } from "next/server";
import { getDb } from "@/lib/db/client";
import { createTokenUser } from "@/lib/auth/service";
import { errorResponse, readJson } from "@/lib/errors";

export const runtime = "nodejs";

/**
 * POST /api/auth/token
 * Body: { diet, allergens, city, budget }
 * Creates a FRESH user on every call and returns { token } usable as MCP bearer token.
 */
export async function POST(req: Request) {
  try {
    const body = (await readJson(req)) as Record<string, unknown>;
    const { db } = await getDb();
    const { token } = await createTokenUser(db, {
      diet: body?.diet,
      allergens: body?.allergens,
      city: body?.city,
      budget: body?.budget,
    });
    return NextResponse.json({ token }, { status: 200 });
  } catch (err) {
    return errorResponse(err);
  }
}
