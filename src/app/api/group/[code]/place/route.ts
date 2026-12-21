import { NextResponse } from "next/server";
import { getDb } from "@/lib/db/client";
import { requireApiUser } from "@/lib/auth/http";
import { placeGroupOrder } from "@/lib/commerce/groups";
import { errorResponse, readJson } from "@/lib/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ code: string }> }) {
  try {
    const userId = await requireApiUser(req);
    const { code } = await params;
    const { db } = await getDb();
    const body = (await readJson(req)) as Record<string, unknown>;
    const order = await placeGroupOrder(db, code, userId, body.confirmation_id, {
      confirmHighValue: body.confirm_high_value === true,
    });
    return NextResponse.json(order, { status: 201 });
  } catch (err) {
    return errorResponse(err);
  }
}
