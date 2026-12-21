import { NextResponse } from "next/server";
import { getDb } from "@/lib/db/client";
import { requireApiUser } from "@/lib/auth/http";
import { joinGroup } from "@/lib/commerce/groups";
import { errorResponse, readJson } from "@/lib/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ code: string }> }) {
  try {
    const userId = await requireApiUser(req);
    const { code } = await params;
    const { db } = await getDb();
    const body = (await readJson(req).catch(() => ({}))) as Record<string, unknown>;
    const view = await joinGroup(db, code, userId, {
      displayName: typeof body.display_name === "string" ? body.display_name : undefined,
    });
    return NextResponse.json(view);
  } catch (err) {
    return errorResponse(err);
  }
}
