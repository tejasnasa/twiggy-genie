import { NextResponse } from "next/server";
import { getDb } from "@/lib/db/client";
import { requireApiUser } from "@/lib/auth/http";
import { clearCart, getCartView } from "@/lib/commerce/cart";
import { errorResponse } from "@/lib/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const userId = await requireApiUser(req);
    const { db } = await getDb();
    return NextResponse.json(await getCartView(db, userId));
  } catch (err) {
    return errorResponse(err);
  }
}

export async function DELETE(req: Request) {
  try {
    const userId = await requireApiUser(req);
    const { db } = await getDb();
    return NextResponse.json(await clearCart(db, userId));
  } catch (err) {
    return errorResponse(err);
  }
}
