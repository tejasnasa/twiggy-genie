import { NextResponse } from "next/server";
import { getDb } from "@/lib/db/client";
import { requireApiUser } from "@/lib/auth/http";
import { cancelOrder } from "@/lib/commerce/orders";
import { AppError, errorResponse, readJson } from "@/lib/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireApiUser(req);
    const { id } = await params;
    const { db } = await getDb();
    const body = (await readJson(req)) as Record<string, unknown>;
    if (body.confirm_cancel !== true) {
      throw new AppError("CANCEL_CONFIRMATION_REQUIRED", "confirm_cancel=true is required to cancel an order", 400);
    }
    const reason = typeof body.reason === "string" ? body.reason : undefined;
    return NextResponse.json(await cancelOrder(db, userId, id, reason));
  } catch (err) {
    return errorResponse(err);
  }
}
