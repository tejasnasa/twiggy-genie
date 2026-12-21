import { NextResponse } from "next/server";
import { getDb } from "@/lib/db/client";
import { requireApiUser } from "@/lib/auth/http";
import { getGroup } from "@/lib/commerce/groups";
import { errorResponse } from "@/lib/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Lightweight polled updates for the group page (client polls every ~2.5s). */
export async function GET(req: Request, { params }: { params: Promise<{ code: string }> }) {
  try {
    const userId = await requireApiUser(req);
    const { code } = await params;
    const { db } = await getDb();
    const group = await getGroup(db, code, userId);
    return NextResponse.json(group, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return errorResponse(err);
  }
}
