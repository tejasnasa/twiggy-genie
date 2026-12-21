import { NextResponse } from "next/server";
import { getDb } from "@/lib/db/client";
import { requireApiUser } from "@/lib/auth/http";
import { addGroupItem } from "@/lib/commerce/groups";
import { AppError, errorResponse, readJson } from "@/lib/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ code: string }> }) {
  try {
    const userId = await requireApiUser(req);
    const { code } = await params;
    const { db } = await getDb();
    const body = (await readJson(req)) as Record<string, unknown>;
    const dishId = typeof body.dish_id === "string" ? body.dish_id : "";
    if (!dishId) throw new AppError("DISH_ID_REQUIRED", "dish_id is required", 400);
    return NextResponse.json(await addGroupItem(db, code, userId, dishId, body.quantity ?? 1));
  } catch (err) {
    return errorResponse(err);
  }
}
