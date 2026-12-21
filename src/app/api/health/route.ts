import { NextResponse } from "next/server";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";

export const runtime = "nodejs";

export async function GET() {
  try {
    const { db } = await getDb();
    await db.execute(sql`select 1`);
    return NextResponse.json({ ok: true, service: "twiggy-genie", time: new Date().toISOString() });
  } catch {
    return NextResponse.json({ ok: false }, { status: 503 });
  }
}
