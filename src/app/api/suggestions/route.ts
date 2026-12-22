import { NextResponse } from "next/server";
import { getDb } from "@/lib/db/client";
import { requireApiUser } from "@/lib/auth/http";
import { getSuggestions } from "@/lib/commerce/suggestions";
import { errorResponse } from "@/lib/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const userId = await requireApiUser(req);
    const { db } = await getDb();
    const raw = Number(new URL(req.url).searchParams.get("limit") ?? 5);
    const limit = Number.isFinite(raw) ? Math.min(Math.max(Math.trunc(raw), 1), 6) : 5;
    return NextResponse.json(await getSuggestions(db, userId, { limit }));
  } catch (err) {
    return errorResponse(err);
  }
}
