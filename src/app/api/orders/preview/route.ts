import { NextResponse } from "next/server";
import { getDb } from "@/lib/db/client";
import { requireApiUser } from "@/lib/auth/http";
import { previewOrder } from "@/lib/commerce/orders";
import { errorResponse, readJson } from "@/lib/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const userId = await requireApiUser(req);
    const { db } = await getDb();
    let note: string | undefined;
    try {
      const body = (await readJson(req)) as Record<string, unknown>;
      note = typeof body.note === "string" ? body.note : undefined;
    } catch {
      // Body is optional for preview.
    }
    return NextResponse.json(await previewOrder(db, userId, note));
  } catch (err) {
    return errorResponse(err);
  }
}
