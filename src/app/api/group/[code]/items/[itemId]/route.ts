import { NextResponse } from "next/server";
import { getDb } from "@/lib/db/client";
import { requireApiUser } from "@/lib/auth/http";
import { removeGroupItem, updateGroupItem } from "@/lib/commerce/groups";
import { AppError, errorResponse, readJson } from "@/lib/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PATCH(req: Request, { params }: { params: Promise<{ code: string; itemId: string }> }) {
  try {
    const userId = await requireApiUser(req);
    const { code, itemId } = await params;
    const { db } = await getDb();
    const body = (await readJson(req)) as Record<string, unknown>;
    if (typeof body.quantity !== "number") {
      throw new AppError("INVALID_QUANTITY", "quantity must be a number (0 removes the item)", 400);
    }
    return NextResponse.json(await updateGroupItem(db, code, userId, itemId, body.quantity));
  } catch (err) {
    return errorResponse(err);
  }
}

export async function DELETE(req: Request, { params }: { params: Promise<{ code: string; itemId: string }> }) {
  try {
    const userId = await requireApiUser(req);
    const { code, itemId } = await params;
    const { db } = await getDb();
    return NextResponse.json(await removeGroupItem(db, code, userId, itemId));
  } catch (err) {
    return errorResponse(err);
  }
}
