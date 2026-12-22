import { NextResponse } from "next/server";
import { getDb } from "@/lib/db/client";
import { getLedgerSummary } from "@/lib/agent/budget";
import {
  agentMaxOutputTokens,
  agentMaxSteps,
  agentTemperature,
  getFallbackModelId,
  getJudgeModelId,
  getPrimaryModelId,
  isPeakUtc,
} from "@/lib/agent/config";
import { SYSTEM_PROMPT_VERSION } from "@/lib/agent/prompt";
import { evalGuard } from "@/lib/evals/guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function usd(n: number): number {
  return Math.round(n * 1_000_000) / 1_000_000;
}

/** GET /api/eval/status (eval-only) — configured models, off-peak state and the live budget ledger. */
export async function GET(req: Request) {
  const denied = evalGuard(req);
  if (denied) return denied;
  const { db } = await getDb();
  const now = new Date();
  const ledger = await getLedgerSummary(db, now);
  const judgeModel = getJudgeModelId();
  return NextResponse.json({
    ok: true,
    now: now.toISOString(),
    peak_now: isPeakUtc(now),
    force_peak: process.env.FORCE_PEAK === "1",
    system_prompt_version: SYSTEM_PROMPT_VERSION,
    models: {
      primary: getPrimaryModelId(),
      fallback: getFallbackModelId(),
      judge: judgeModel,
      judge_batch: judgeModel.replace(/:batch$/i, ""),
    },
    keys_configured: {
      deepseek: Boolean(process.env.DEEPSEEK_API_KEY?.trim()),
      openrouter: Boolean(process.env.OPENROUTER_API_KEY?.trim()),
    },
    agent: {
      max_steps: agentMaxSteps(),
      max_output_tokens: agentMaxOutputTokens(),
      temperature: agentTemperature(),
    },
    ledger: {
      deepseek: {
        spent_usd: usd(ledger.deepseekSpentUsd),
        cap_usd: ledger.deepseekCapUsd,
        remaining_usd: usd(Math.max(0, ledger.deepseekCapUsd - ledger.deepseekSpentUsd)),
      },
      openrouter: {
        spent_usd: usd(ledger.openrouterSpentUsd),
        cap_usd: ledger.openrouterCapUsd,
        remaining_usd: usd(Math.max(0, ledger.openrouterCapUsd - ledger.openrouterSpentUsd)),
      },
      web_today_usd: usd(ledger.webTodayUsd),
      web_daily_cap_usd: ledger.webDailyCapUsd,
    },
  });
}
