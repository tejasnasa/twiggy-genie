import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { getDb } from "@/lib/db/client";
import { SESSION_COOKIE, deleteSession } from "@/lib/auth/service";
import { errorResponse } from "@/lib/errors";

export const runtime = "nodejs";

export async function POST() {
  try {
    const store = await cookies();
    const raw = store.get(SESSION_COOKIE)?.value;
    const { db } = await getDb();
    await deleteSession(db, raw);
    const res = NextResponse.json({ ok: true });
    res.cookies.set(SESSION_COOKIE, "", { httpOnly: true, sameSite: "lax", path: "/", maxAge: 0 });
    return res;
  } catch (err) {
    return errorResponse(err);
  }
}
