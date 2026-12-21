import { NextResponse } from "next/server";
import { getWebSession, getUserContext } from "@/lib/auth/session";
import { AppError, errorResponse } from "@/lib/errors";

export const runtime = "nodejs";

export async function GET() {
  try {
    const session = await getWebSession();
    if (!session) throw new AppError("UNAUTHENTICATED", "Not logged in", 401);
    const ctx = await getUserContext(session.userId);
    if (!ctx) throw new AppError("UNAUTHENTICATED", "Not logged in", 401);
    return NextResponse.json(ctx);
  } catch (err) {
    return errorResponse(err);
  }
}
