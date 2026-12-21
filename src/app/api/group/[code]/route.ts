import { NextResponse } from "next/server";
import { getDb } from "@/lib/db/client";
import { requireApiUser } from "@/lib/auth/http";
import { getGroup, setGroupRestaurant } from "@/lib/commerce/groups";
import { AppError, errorResponse, readJson } from "@/lib/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request, { params }: { params: Promise<{ code: string }> }) {
  try {
    const userId = await requireApiUser(req);
    const { code } = await params;
    const { db } = await getDb();
    return NextResponse.json(await getGroup(db, code, userId));
  } catch (err) {
    return errorResponse(err);
  }
}

export async function PATCH(req: Request, { params }: { params: Promise<{ code: string }> }) {
  try {
    const userId = await requireApiUser(req);
    const { code } = await params;
    const { db } = await getDb();
    const body = (await readJson(req)) as Record<string, unknown>;
    if (typeof body.restaurant_id !== "string" || body.restaurant_id.trim() === "") {
      throw new AppError("RESTAURANT_ID_REQUIRED", "restaurant_id is required", 400);
    }
    return NextResponse.json(await setGroupRestaurant(db, code, userId, body.restaurant_id.trim()));
  } catch (err) {
    return errorResponse(err);
  }
}
