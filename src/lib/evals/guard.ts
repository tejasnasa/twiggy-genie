import { NextResponse } from "next/server";

/**
 * Eval-only endpoints exist so `pnpm eval` can drive the real agent loop
 * through the running server (same DB, ledger, MCP and system prompt) without
 * fighting PGlite's single-process lock. They are hard-disabled unless BOTH
 * EVAL_MODE=1 and the matching EVAL_SECRET header are present, so a production
 * deployment without those env vars returns 404 for every eval route.
 */
export function evalGuard(req: Request): NextResponse | null {
  const secret = process.env.EVAL_SECRET?.trim();
  if (process.env.EVAL_MODE !== "1" || !secret) {
    return NextResponse.json({ error: { code: "NOT_FOUND", message: "Not found" } }, { status: 404 });
  }
  const provided = req.headers.get("x-eval-secret") ?? "";
  if (provided !== secret) {
    return NextResponse.json({ error: { code: "NOT_FOUND", message: "Not found" } }, { status: 404 });
  }
  return null;
}
