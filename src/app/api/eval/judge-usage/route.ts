import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import { recordAgentRun } from "@/lib/agent/budget";
import { AppError, errorResponse, readJson } from "@/lib/errors";
import { evalGuard } from "@/lib/evals/guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const BodySchema = z.object({
  model: z.string().min(1).max(160),
  label: z.string().max(160).optional(),
  inputTokens: z.number().min(0).max(2_000_000),
  cacheHitTokens: z.number().min(0).max(2_000_000).optional(),
  outputTokens: z.number().min(0).max(500_000),
  costUsd: z.number().min(0).max(1),
  latencyMs: z.number().min(0).max(3_600_000).optional(),
});

/**
 * POST /api/eval/judge-usage (eval-only) — records OpenRouter batch/sync judge
 * spend in the same agent_runs ledger as agent calls, so the $1 OpenRouter cap
 * covers both the judge and the fallback model.
 */
export async function POST(req: Request) {
  const denied = evalGuard(req);
  if (denied) return denied;
  try {
    const parsed = BodySchema.safeParse(await readJson(req));
    if (!parsed.success) {
      throw new AppError("INVALID_BODY", parsed.error.issues[0]?.message ?? "Invalid judge usage body", 400);
    }
    const body = parsed.data;
    const { db } = await getDb();
    const inputTokens = body.inputTokens;
    const cacheHitTokens = Math.min(body.cacheHitTokens ?? 0, inputTokens);
    const saved = await recordAgentRun(db, {
      userId: null,
      provider: "openrouter",
      model: body.model,
      kind: "judge",
      toolCalls: 0,
      usage: {
        inputTokens,
        cacheHitTokens,
        outputTokens: body.outputTokens,
      },
      costUsd: body.costUsd,
      latencyMs: body.latencyMs ?? 0,
    });
    return NextResponse.json({ ok: true, id: saved.id, cost_usd: saved.costUsd });
  } catch (err) {
    return errorResponse(err);
  }
}
