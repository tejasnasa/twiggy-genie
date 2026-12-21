import { NextResponse } from "next/server";
import { getDb } from "@/lib/db/client";
import { requireApiUser } from "@/lib/auth/http";
import { getMenu } from "@/lib/commerce/catalog";
import { errorResponse } from "@/lib/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireApiUser(req);
    const { id } = await params;
    const { db } = await getDb();
    return NextResponse.json(await getMenu(db, userId, id));
  } catch (err) {
    return errorResponse(err);
  }
}
