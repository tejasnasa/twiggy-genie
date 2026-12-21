import { NextResponse } from "next/server";
import { getDb } from "@/lib/db/client";
import { requireApiUser } from "@/lib/auth/http";
import { searchRestaurants } from "@/lib/commerce/catalog";
import { errorResponse } from "@/lib/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const userId = await requireApiUser(req);
    const { db } = await getDb();
    const sp = new URL(req.url).searchParams;
    const num = (k: string) => {
      const v = sp.get(k);
      if (v === null || v.trim() === "") return undefined;
      const n = Number(v);
      return Number.isFinite(n) ? n : undefined;
    };
    const bool = (k: string) => {
      const v = sp.get(k);
      return v === "true" || v === "1";
    };
    const sortRaw = sp.get("sort");
    const sort = sortRaw === "eta" || sortRaw === "price" || sortRaw === "rating" ? sortRaw : undefined;

    const result = await searchRestaurants(db, userId, {
      query: sp.get("q") ?? sp.get("query") ?? undefined,
      cuisine: sp.get("cuisine") ?? undefined,
      max_price: num("max_price"),
      min_rating: num("min_rating"),
      max_eta_minutes: num("max_eta_minutes"),
      veg_only: bool("veg_only"),
      jain_only: bool("jain_only"),
      city: sp.get("city") ?? undefined,
      sort,
      limit: num("limit") ?? 10,
      include_closed: bool("include_closed"),
    });
    return NextResponse.json(result);
  } catch (err) {
    return errorResponse(err);
  }
}
