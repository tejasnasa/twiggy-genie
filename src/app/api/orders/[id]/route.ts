import { NextResponse } from "next/server";
import { getDb } from "@/lib/db/client";
import { requireApiUser } from "@/lib/auth/http";
import { trackOrder } from "@/lib/commerce/orders";
import { errorResponse } from "@/lib/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireApiUser(req);
    const { id } = await params;
    const { db } = await getDb();
    return NextResponse.json(await trackOrder(db, userId, id));
  } catch (err) {
    return errorResponse(err);
  }
}
