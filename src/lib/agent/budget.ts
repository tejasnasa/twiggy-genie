import { gte } from "drizzle-orm";
import type { Database } from "@/lib/db/client";
import { agentRuns } from "@/lib/db/schema";
import { newId } from "@/lib/auth/service";
import {
  budgetCapUsd,
  priceForModel,
  priceMultiplier,
  providerForModel,
  webChatDailyCapUsd,
  type ProviderId,
} from "./config";

export type UsageNumbers = { inputTokens: number; cacheHitTokens: number; outputTokens: number };

/** Extract normalized usage (including DeepSeek cache hit tokens) from an AI SDK result. */
export function usageFromAiSdk(usage: unknown, providerMetadata?: unknown): UsageNumbers {
  const u = (usage ?? {}) as {
    inputTokens?: number;
    outputTokens?: number;
    inputTokenDetails?: { cacheReadTokens?: number; noCacheTokens?: number; cacheWriteTokens?: number };
  };
  // DeepSeek providerMetadata keys: promptCacheHitTokens / promptCacheMissTokens (camelCase) or snake_case.
  const ds = (providerMetadata as { deepseek?: Record<string, unknown> } | undefined)?.deepseek;
  const metaHit = Number(ds?.promptCacheHitTokens ?? ds?.prompt_cache_hit_tokens ?? NaN);
  const metaMiss = Number(ds?.promptCacheMissTokens ?? ds?.prompt_cache_miss_tokens ?? NaN);

  const sdkHit = Number(u.inputTokenDetails?.cacheReadTokens ?? NaN);
  const sdkInput = Number(u.inputTokens ?? NaN);
  const output = Number(u.outputTokens ?? 0) || 0;

  let input = 0;
  let hit = 0;
  if (Number.isFinite(sdkInput)) {
    input = sdkInput;
    hit = Number.isFinite(sdkHit) ? sdkHit : 0;
  }
  if (Number.isFinite(metaHit) && metaHit > 0 && hit === 0) {
    hit = metaHit;
    if (Number.isFinite(metaMiss)) input = metaHit + metaMiss;
  }
  if (input === 0 && Number.isFinite(metaMiss) && Number.isFinite(metaHit)) input = metaMiss + metaHit;
  hit = Math.min(Math.max(hit, 0), Math.max(input, hit));
  return { inputTokens: input, cacheHitTokens: hit, outputTokens: output };
}

export function estimateCostUsd(modelId: string, usage: UsageNumbers, now: Date = new Date()): number {
  const price = priceForModel(modelId);
  const miss = Math.max(0, usage.inputTokens - usage.cacheHitTokens);
  const raw =
    (miss * price.inputMiss + usage.cacheHitTokens * price.inputHit + usage.outputTokens * price.output) / 1_000_000;
  return raw * priceMultiplier(modelId, now);
}

export type LedgerSummary = {
  deepseekSpentUsd: number;
  openrouterSpentUsd: number;
  webTodayUsd: number;
  deepseekCapUsd: number;
  openrouterCapUsd: number;
  webDailyCapUsd: number;
};

export async function getLedgerSummary(db: Database, now: Date = new Date()): Promise<LedgerSummary> {
  const rows = await db
    .select({ provider: agentRuns.provider, costUsd: agentRuns.costUsd, kind: agentRuns.kind, createdAt: agentRuns.createdAt })
    .from(agentRuns);
  const startOfDay = new Date(now.getTime());
  startOfDay.setUTCHours(0, 0, 0, 0);

  let deepseekSpentUsd = 0;
  let openrouterSpentUsd = 0;
  let webTodayUsd = 0;
  for (const r of rows) {
    const cost = Number(r.costUsd) || 0;
    if (r.provider === "deepseek") deepseekSpentUsd += cost;
    else openrouterSpentUsd += cost;
    if (r.kind === "web" && r.createdAt && r.createdAt.getTime() >= startOfDay.getTime()) webTodayUsd += cost;
  }
  return {
    deepseekSpentUsd,
    openrouterSpentUsd,
    webTodayUsd,
    deepseekCapUsd: budgetCapUsd("deepseek"),
    openrouterCapUsd: budgetCapUsd("openrouter"),
    webDailyCapUsd: webChatDailyCapUsd(),
  };
}

export class BudgetExceededError extends Error {
  code: "BUDGET_EXCEEDED" | "WEB_DAILY_LIMIT";
  provider?: ProviderId;
  constructor(code: "BUDGET_EXCEEDED" | "WEB_DAILY_LIMIT", message: string, provider?: ProviderId) {
    super(message);
    this.name = "BudgetExceededError";
    this.code = code;
    this.provider = provider;
  }
}

export function checkBudgetFromSummary(summary: LedgerSummary, provider: ProviderId): { ok: boolean; spentUsd: number; capUsd: number; remainingUsd: number } {
  const spentUsd = provider === "deepseek" ? summary.deepseekSpentUsd : summary.openrouterSpentUsd;
  const capUsd = provider === "deepseek" ? summary.deepseekCapUsd : summary.openrouterCapUsd;
  return { ok: spentUsd < capUsd, spentUsd, capUsd, remainingUsd: Math.max(0, capUsd - spentUsd) };
}

export class ModelUnavailableError extends Error {
  provider: ProviderId;
  constructor(provider: ProviderId, message: string) {
    super(message);
    this.name = "ModelUnavailableError";
    this.provider = provider;
  }
}

export type RecordRunInput = {
  userId: string | null;
  conversationId?: string | null;
  intentId?: number | null;
  provider: ProviderId;
  model: string;
  kind: "web" | "eval" | "fallback" | "probe" | "judge" | "helper";
  toolCalls?: number;
  usage: UsageNumbers;
  costUsd?: number;
  latencyMs?: number;
  now?: Date;
};

export async function recordAgentRun(db: Database, input: RecordRunInput): Promise<{ id: string; costUsd: number }> {
  const now = input.now ?? new Date();
  const costUsd = input.costUsd ?? estimateCostUsd(input.model, input.usage, now);
  const id = newId("run");
  await db.insert(agentRuns).values({
    id,
    userId: input.userId,
    conversationId: input.conversationId ?? null,
    intentId: input.intentId ?? null,
    provider: input.provider,
    model: input.model,
    kind: input.kind,
    toolCalls: input.toolCalls ?? 0,
    tokensIn: Math.round(input.usage.inputTokens),
    tokensOut: Math.round(input.usage.outputTokens),
    cacheHitTokens: Math.round(input.usage.cacheHitTokens),
    cacheMissTokens: Math.round(Math.max(0, input.usage.inputTokens - input.usage.cacheHitTokens)),
    costUsd,
    latencyMs: Math.round(input.latencyMs ?? 0),
    createdAt: now,
  });
  return { id, costUsd };
}

export async function runsSince(db: Database, since: Date) {
  return db.select().from(agentRuns).where(gte(agentRuns.createdAt, since));
}

export { providerForModel };
