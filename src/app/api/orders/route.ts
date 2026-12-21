import { NextResponse } from "next/server";
import { getDb } from "@/lib/db/client";
import { requireApiUser } from "@/lib/auth/http";
import { listOrderSummaries, placeOrder } from "@/lib/commerce/orders";
import { AppError, errorResponse, readJson } from "@/lib/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const userId = await requireApiUser(req);
    const { db } = await getDb();
    const limitParam = Number(new URL(req.url).searchParams.get("limit") ?? 10);
    const limit = Number.isFinite(limitParam) ? Math.min(Math.max(Math.trunc(limitParam), 1), 50) : 10;
    return NextResponse.json({ orders: await listOrderSummaries(db, userId, limit) });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(req: Request) {
  try {
    const userId = await requireApiUser(req);
    const { db } = await getDb();
    const body = (await readJson(req)) as Record<string, unknown>;
    const confirmationId = body.confirmation_id;
    if (confirmationId === undefined) {
      throw new AppError("CONFIRMATION_REQUIRED", "confirmation_id is required (call preview_order first)", 400);
    }
    const confirmHighValue = body.confirm_high_value === true || body.confirmHighValue === true;
    const order = await placeOrder(db, userId, confirmationId, { confirmHighValue });
    return NextResponse.json(order, { status: 201 });
  } catch (err) {
    return errorResponse(err);
  }
}
