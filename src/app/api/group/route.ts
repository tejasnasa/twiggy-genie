import { NextResponse } from "next/server";
import { getDb } from "@/lib/db/client";
import { requireApiUser } from "@/lib/auth/http";
import { createGroup, listGroupsForUser } from "@/lib/commerce/groups";
import { errorResponse, readJson } from "@/lib/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const userId = await requireApiUser(req);
    const { db } = await getDb();
    return NextResponse.json({ groups: await listGroupsForUser(db, userId, 10) });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(req: Request) {
  try {
    const userId = await requireApiUser(req);
    const { db } = await getDb();
    const body = (await readJson(req)) as Record<string, unknown>;
    const view = await createGroup(db, userId, {
      restaurantId: typeof body.restaurant_id === "string" ? body.restaurant_id : null,
      displayName: typeof body.display_name === "string" ? body.display_name : undefined,
    });
    return NextResponse.json({ ...view, share_path: `/group/${view.share_code}` }, { status: 201 });
  } catch (err) {
    return errorResponse(err);
  }
}
