import { NextResponse } from "next/server";
import { getDb } from "@/lib/db/client";
import { requireApiUser } from "@/lib/auth/http";
import { removeFromCart, updateCartItem } from "@/lib/commerce/cart";
import { AppError, errorResponse, readJson } from "@/lib/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PATCH(req: Request, { params }: { params: Promise<{ dishId: string }> }) {
  try {
    const userId = await requireApiUser(req);
    const { dishId } = await params;
    const body = (await readJson(req)) as Record<string, unknown>;
    if (body.quantity === undefined) throw new AppError("QUANTITY_REQUIRED", "quantity is required", 400);
    const { db } = await getDb();
    return NextResponse.json(await updateCartItem(db, userId, dishId, body.quantity));
  } catch (err) {
    return errorResponse(err);
  }
}

export async function DELETE(req: Request, { params }: { params: Promise<{ dishId: string }> }) {
  try {
    const userId = await requireApiUser(req);
    const { dishId } = await params;
    const { db } = await getDb();
    return NextResponse.json(await removeFromCart(db, userId, dishId));
  } catch (err) {
    return errorResponse(err);
  }
}
