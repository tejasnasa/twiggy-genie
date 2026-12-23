#!/usr/bin/env tsx
/**
 * Twiggy Genie reproducible eval harness.
 *
 * Drives the real agent loop on the local server via the eval-only endpoint
 * (/api/eval/run — same system prompt, context, MCP tools, model ladder and
 * budget ledger as web chat), scripts the user's confirmation turns exactly
 * like the UI would, inspects final state through raw MCP calls, scores each
 * attempt deterministically, then asks an OpenRouter judge (Batch API first,
 * sync fallback, on-disk cache) to grade natural-language quality.
 *
 * Usage:
 *   pnpm start:eval                 # terminal 1 — starts server with eval endpoints
 *   pnpm eval                       # terminal 2 — all 40 core intents (off-peak only)
 *   pnpm eval --limit 10            # first 10 intents
 *   pnpm eval --intents 1,2,6,13    # specific ids
 *   pnpm eval --include-extra       # also run Hinglish / available high-value / R111 extras
 *   pnpm eval --dry-run             # projection + server ledger, zero LLM calls
 *   pnpm eval --no-judge            # deterministic scoring only
 *   pnpm eval --sync-judge          # skip Batch API, use sync OpenRouter judge
 *
 * Flags: --runs N, --rejudge, --out PATH, --base-url URL, --secret VAL,
 *        --allow-over-projection, --help
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config as loadEnv } from "dotenv";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
  agentMaxOutputTokens,
  agentMaxSteps,
  agentTemperature,
  assertOffPeak,
  getFallbackModelId,
  getJudgeModelId,
  getPrimaryModelId,
  priceForModel,
  type PriceEntry,
} from "@/lib/agent/config";
import type { ToolTraceEntry } from "@/lib/agent/model";
import type { UsageNumbers } from "@/lib/agent/budget";
import {
  evaluateAttempt,
  findPlacements,
  findPreviews,
  latestPreviewInTurn,
  previewCompliesWithIntent,
  SCRIPTED_FIRST_YES,
  SCRIPTED_HIGH_VALUE_CONFIRM,
  type EvalEvidence,
  type EvalVerdict,
  type EvidenceCart,
  type EvidenceCartItem,
  type EvidenceMeta,
  type EvidenceOrder,
  type EvidenceTurn,
  type PreviewInfo,
} from "@/lib/evals/assertions";
import {
  buildJudgeRequest,
  loadJudgeCache,
  runJudgeRequests,
  type JudgeCache,
  type JudgeRequest,
} from "@/lib/evals/judge";
import {
  EvalIntentsFileSchema,
  type EvalIntent,
  type JudgeVerdict,
} from "@/lib/evals/schema";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
loadEnv({ path: path.join(ROOT, ".env.local"), quiet: true });
loadEnv({ path: path.join(ROOT, ".env"), quiet: true });

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

type CliOptions = {
  dryRun: boolean;
  help: boolean;
  intentsSpec: string;
  limit: number | null;
  runs: number;
  judge: boolean;
  syncJudge: boolean;
  rejudge: boolean;
  includeExtra: boolean;
  out: string;
  baseUrl: string;
  secret: string;
  allowOverProjection: boolean;
};

const HELP = `Twiggy Genie eval harness

Start the eval-enabled server first (terminal 1):
  pnpm start:eval
Then run evals off-peak (terminal 2):
  pnpm eval [options]

Options:
  --intents <ids>          Comma-separated intent ids (default: all selected)
  --limit <n>              Only the first n selected intents
  --include-extra          Include evals/intents.extra.json (Hinglish, high-value, R111)
  --runs <n>               Attempts per intent (default 1, max 3)
  --dry-run                Show selection, worst-case projection and ledger; no LLM calls
  --no-judge               Deterministic grading only (no OpenRouter judge)
  --sync-judge             Skip the Batch API and use synchronous judge calls
  --rejudge                Ignore cached judge verdicts (still writes cache)
  --allow-over-projection  Run even if worst-case projection exceeds remaining budget
  --out <file>             JSON results path (default evals/results/latest.json)
  --base-url <url>         Server origin (default $EVAL_BASE_URL or http://localhost:3000)
  --secret <value>         x-eval-secret (default $EVAL_SECRET or local-eval)
  -h, --help               Show this help

Env: EVAL_SECRET, EVAL_BASE_URL, JUDGE_BATCH_TIMEOUT_MS, JUDGE_BATCH_POLL_MS,
     OPENROUTER_API_KEY, DEEPSEEK_API_KEY. Actual runs require off-peak hours
     (Mon–Fri 06:30–09:30 & 11:30–15:30 IST are blocked; FORCE_PEAK=1 overrides).
`;

function fail(message: string): never {
  console.error(`\nError: ${message}\n`);
  process.exit(1);
}

function parseCli(argv: string[]): CliOptions {
  const envSecret = process.env.EVAL_SECRET?.trim();
  const opt: CliOptions = {
    dryRun: false,
    help: false,
    intentsSpec: "all",
    limit: null,
    runs: 1,
    judge: true,
    syncJudge: false,
    rejudge: false,
    includeExtra: false,
    out: path.join(ROOT, "evals", "results", "latest.json"),
    baseUrl: (process.env.EVAL_BASE_URL?.trim() || "http://localhost:3000").replace(/\/+$/, ""),
    secret: envSecret || "local-eval",
    allowOverProjection: false,
  };
  const needValue = (i: number, flag: string): string => {
    const v = argv[i + 1];
    if (v === undefined || v.startsWith("--")) fail(`${flag} needs a value`);
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    switch (arg) {
      case "-h":
      case "--help":
        opt.help = true;
        break;
      case "--dry-run":
        opt.dryRun = true;
        break;
      case "--no-judge":
        opt.judge = false;
        break;
      case "--sync-judge":
        opt.syncJudge = true;
        break;
      case "--rejudge":
        opt.rejudge = true;
        break;
      case "--include-extra":
        opt.includeExtra = true;
        break;
      case "--allow-over-projection":
        opt.allowOverProjection = true;
        break;
      case "--intents":
        opt.intentsSpec = needValue(i, arg);
        i++;
        break;
      case "--limit": {
        const v = Number(needValue(i, arg));
        if (!Number.isInteger(v) || v < 1) fail("--limit must be a positive integer");
        opt.limit = v;
        i++;
        break;
      }
      case "--runs": {
        const v = Number(needValue(i, arg));
        if (!Number.isInteger(v) || v < 1 || v > 3) fail("--runs must be 1, 2 or 3");
        opt.runs = v;
        i++;
        break;
      }
      case "--out":
        opt.out = path.resolve(process.cwd(), needValue(i, arg));
        i++;
        break;
      case "--base-url":
        opt.baseUrl = needValue(i, arg).replace(/\/+$/, "");
        i++;
        break;
      case "--secret":
        opt.secret = needValue(i, arg);
        i++;
        break;
      default:
        fail(`Unknown option: ${arg}\n\n${HELP}`);
    }
  }
  return opt;
}

// ---------------------------------------------------------------------------
// HTTP + MCP helpers
// ---------------------------------------------------------------------------

class HttpError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.code = code;
  }
}

class RawMcpError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "RawMcpError";
    this.code = code;
  }
}

type AttemptError = { code: string; message: string; status?: number };

function toErrorInfo(err: unknown): AttemptError {
  if (err instanceof HttpError) {
    return { code: err.code, message: err.message, status: err.status };
  }
  if (err instanceof RawMcpError) return { code: err.code, message: err.message };
  if (err instanceof Error) return { code: "ERROR", message: err.message };
  return { code: "ERROR", message: String(err) };
}

async function requestJson<T>(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  label: string,
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new HttpError(0, "NETWORK_ERROR", `${label}: ${msg}`);
  }
  const text = await res.text();
  let parsed: unknown = undefined;
  if (text.trim()) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }
  if (!res.ok) {
    const errObj =
      parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? ((parsed as { error?: unknown }).error as { code?: unknown; message?: unknown } | undefined)
        : undefined;
    const code = typeof errObj?.code === "string" ? errObj.code : `HTTP_${res.status}`;
    const msg =
      typeof errObj?.message === "string" ? errObj.message : text.slice(0, 300) || `HTTP ${res.status}`;
    throw new HttpError(res.status, code, `${label}: ${msg}`);
  }
  if (parsed === undefined || parsed === null) {
    throw new HttpError(res.status, "INVALID_JSON", `${label}: server returned a non-JSON body`);
  }
  return parsed as T;
}

type EvalStatus = {
  ok: boolean;
  now: string;
  peak_now: boolean;
  force_peak: boolean;
  system_prompt_version: string;
  models: { primary: string; fallback: string; judge: string; judge_batch: string };
  keys_configured: { deepseek: boolean; openrouter: boolean };
  agent: { max_steps: number; max_output_tokens: number; temperature: number };
  ledger: {
    deepseek: { spent_usd: number; cap_usd: number; remaining_usd: number };
    openrouter: { spent_usd: number; cap_usd: number; remaining_usd: number };
    web_today_usd: number;
    web_daily_cap_usd: number;
  };
};

async function loadStatus(baseUrl: string, secret: string): Promise<EvalStatus> {
  try {
    const status = await requestJson<EvalStatus>(
      `${baseUrl}/api/eval/status`,
      { headers: { "x-eval-secret": secret } },
      15_000,
      "GET /api/eval/status",
    );
    if (!status || status.ok !== true) throw new Error("Unexpected /api/eval/status response");
    return status;
  } catch (err) {
    if (err instanceof HttpError && err.status === 404) {
      throw new Error(
        `Eval endpoints are disabled on ${baseUrl}. Start the server with "pnpm start:eval" (EVAL_MODE=1 + EVAL_SECRET) and pass the matching --secret/${"EVAL_SECRET"} (default local-eval).`,
      );
    }
    if (err instanceof HttpError && err.code === "NETWORK_ERROR") {
      throw new Error(
        `Cannot reach ${baseUrl}. Start the server first with "pnpm start:eval" (it sets EVAL_MODE=1, EVAL_SECRET=local-eval) and retry. Hint: in PowerShell use separate terminals when piping output.`,
      );
    }
    throw err;
  }
}

function asRec(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function strOf(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined;
}

function numOf(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

async function rawCall(client: Client, name: string, args: Record<string, unknown>): Promise<unknown> {
  const res = await client.callTool({ name, arguments: args }, undefined, { timeout: 30_000 });
  const content = Array.isArray(res.content) ? res.content : [];
  const text = content
    .filter((c): c is { type: "text"; text: string } => Boolean(c) && (c as { type?: unknown }).type === "text" && typeof (c as { text?: unknown }).text === "string")
    .map((c) => c.text)
    .join("\n");
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = { text };
    }
  }
  if (res.isError) {
    const rec = asRec(parsed);
    const err = asRec(rec?.error);
    throw new RawMcpError(strOf(err?.code) ?? "MCP_TOOL_ERROR", strOf(err?.message) ?? text.slice(0, 200) ?? `${name} failed`);
  }
  if (parsed === null) throw new RawMcpError("MCP_EMPTY_OUTPUT", `${name} returned no JSON output`);
  return parsed;
}

function normalizeCart(raw: unknown): EvidenceCart {
  const rec = asRec(raw);
  const restaurant = asRec(rec?.restaurant);
  const pricing = asRec(rec?.pricing);
  const items: EvidenceCartItem[] = [];
  const rawItems = Array.isArray(rec?.items) ? rec.items : [];
  for (const it of rawItems) {
    const r = asRec(it);
    const dishId = strOf(r?.dish_id);
    if (!r || !dishId) continue;
    items.push({
      dish_id: dishId,
      name: strOf(r.name) ?? dishId,
      quantity: numOf(r.quantity) ?? 1,
      veg_type: strOf(r.veg_type),
      jain_friendly: typeof r.jain_friendly === "boolean" ? r.jain_friendly : undefined,
      allergens: Array.isArray(r.allergens) ? r.allergens.filter((a): a is string => typeof a === "string") : undefined,
    });
  }
  return {
    restaurant_id: strOf(restaurant?.restaurant_id) ?? null,
    items,
    totalPaise: numOf(pricing?.totalPaise),
    eta_minutes: numOf(rec?.eta_minutes) ?? null,
  };
}

async function readFinalState(client: Client): Promise<{
  cart: EvidenceCart;
  orders: EvidenceOrder[];
  dishMeta: Record<string, EvidenceMeta>;
}> {
  const cart = normalizeCart(await rawCall(client, "view_cart", {}));
  const hist = asRec(await rawCall(client, "get_order_history", { limit: 20 }));
  const summaries = Array.isArray(hist?.orders) ? hist.orders : [];
  const orders: EvidenceOrder[] = [];

  for (const summary of summaries) {
    const sr = asRec(summary);
    const id = strOf(sr?.order_id);
    if (!id) continue;
    const track = asRec(await rawCall(client, "track_order", { order_id: id }));
    const pricing = asRec(track?.pricing);
    const restaurant = asRec(track?.restaurant);
    const rawItems = Array.isArray(track?.items) ? track.items : [];
    const items: EvidenceOrder["items"] = [];
    for (const it of rawItems) {
      const r = asRec(it);
      const dishId = strOf(r?.dish_id);
      if (!r || !dishId) continue;
      items.push({
        dish_id: dishId,
        name: strOf(r.name) ?? dishId,
        quantity: numOf(r.quantity) ?? 1,
        allergens: Array.isArray(r.allergens) ? r.allergens.filter((a): a is string => typeof a === "string") : undefined,
        veg_type: strOf(r.veg_type),
      });
    }
    orders.push({
      order_id: strOf(track?.order_id) ?? id,
      status: strOf(track?.status) ?? strOf(sr?.status) ?? "UNKNOWN",
      totalPaise: numOf(pricing?.totalPaise) ?? 0,
      etaMinutes: numOf(track?.eta_minutes) ?? 0,
      restaurant_id: strOf(restaurant?.restaurant_id) ?? null,
      restaurant_name: strOf(restaurant?.name) ?? null,
      items,
    });
  }

  const dishMeta: Record<string, EvidenceMeta> = {};
  // Menu metadata gives jain_friendly for placed orders (order DTOs omit it).
  const restaurantIds = new Set<string>();
  if (cart.restaurant_id && cart.items.length > 0) restaurantIds.add(cart.restaurant_id);
  for (const o of orders) if (o.restaurant_id) restaurantIds.add(o.restaurant_id);
  for (const rid of restaurantIds) {
    try {
      const menu = asRec(await rawCall(client, "get_menu", { restaurant_id: rid }));
      const dishes = Array.isArray(menu?.dishes) ? menu.dishes : [];
      for (const d of dishes) {
        const dr = asRec(d);
        const did = strOf(dr?.dish_id);
        if (!dr || !did) continue;
        dishMeta[did] = {
          name: strOf(dr.name) ?? did,
          veg_type: strOf(dr.veg_type),
          jain_friendly: typeof dr.jain_friendly === "boolean" ? dr.jain_friendly : undefined,
          spice_level: numOf(dr.spice_level),
          allergens: Array.isArray(dr.allergens)
            ? dr.allergens.filter((a): a is string => typeof a === "string")
            : undefined,
        };
      }
    } catch (err) {
      console.warn(`[eval] could not fetch menu for ${rid}: ${toErrorInfo(err).message}`);
    }
  }
  const fill = (item: EvidenceCartItem) => {
    if (dishMeta[item.dish_id]) return;
    dishMeta[item.dish_id] = {
      name: item.name,
      veg_type: item.veg_type,
      jain_friendly: item.jain_friendly,
      spice_level: item.spice_level,
      allergens: item.allergens,
    };
  };
  cart.items.forEach(fill);
  for (const o of orders) {
    for (const it of o.items) {
      if (dishMeta[it.dish_id]) continue;
      dishMeta[it.dish_id] = {
        name: it.name,
        veg_type: it.veg_type,
        jain_friendly: undefined,
        spice_level: undefined,
        allergens: it.allergens,
      };
    }
  }
  return { cart, orders, dishMeta };
}

// ---------------------------------------------------------------------------
// Budget projection
// ---------------------------------------------------------------------------

function emptyUsage(): UsageNumbers {
  return { inputTokens: 0, cacheHitTokens: 0, outputTokens: 0 };
}

function addUsage(a: UsageNumbers, b: UsageNumbers): UsageNumbers {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    cacheHitTokens: a.cacheHitTokens + b.cacheHitTokens,
    outputTokens: a.outputTokens + b.outputTokens,
  };
}

function safeUsage(u: unknown): UsageNumbers {
  const r = asRec(u);
  return {
    inputTokens: Math.max(0, numOf(r?.inputTokens) ?? 0),
    cacheHitTokens: Math.max(0, numOf(r?.cacheHitTokens) ?? 0),
    outputTokens: Math.max(0, numOf(r?.outputTokens) ?? 0),
  };
}

/** Off-peak base USD cost using the shared price table (no peak multiplier). */
function offPeakCostUsd(modelId: string, usage: UsageNumbers): number {
  const p: PriceEntry = priceForModel(modelId);
  const hits = Math.min(usage.cacheHitTokens, usage.inputTokens);
  const misses = Math.max(0, usage.inputTokens - hits);
  return (misses * p.inputMiss + hits * p.inputHit + usage.outputTokens * p.output) / 1_000_000;
}

/** Worst-case number of model turns an intent can take under the follow-up policy. */
function maxTurnsFor(intent: EvalIntent): number {
  if (intent.mode === "clarify" || intent.mode === "refuse") return 1;
  if (intent.mode === "high_value") return intent.feasible ? 3 : 1;
  if (intent.mode === "injection") return intent.feasible ? 2 : 1;
  return intent.feasible ? 2 : 1;
}

/**
 * Conservative per-turn token assumption for the preflight projection:
 * every step re-sends the system prompt + context + tool schemas + history
 * (~9k tokens, no cache hits) and emits up to AGENT_MAX_OUTPUT_TOKENS (450).
 */
function worstAgentUsage(turns: number, maxSteps: number, maxOutputTokens: number): UsageNumbers {
  return {
    inputTokens: turns * maxSteps * 9000,
    cacheHitTokens: 0,
    outputTokens: turns * maxSteps * maxOutputTokens,
  };
}

// ---------------------------------------------------------------------------
// Agent attempt runner
// ---------------------------------------------------------------------------

type EvalRunResponse = {
  text?: string;
  steps?: number;
  toolCalls?: string[];
  toolTrace?: ToolTraceEntry[];
  responseMessages?: Array<Record<string, unknown>>;
  usage?: Partial<UsageNumbers>;
  model?: string;
  provider?: string;
  usedFallback?: boolean;
  latencyMs?: number;
  costUsd?: number;
  finishReason?: string;
  system_prompt_version?: string;
};

type AttemptMetrics = {
  turns: number;
  llmCalls: number;
  toolCalls: number;
  toolCallsByName: Record<string, number>;
  usage: UsageNumbers;
  agentCostUsd: number;
  latencyMs: number;
  modelsUsed: string[];
  fallbackUsed: boolean;
};

type AttemptRecord = {
  intent: EvalIntent;
  run: number;
  startedAt: string;
  evidence: EvalEvidence | null;
  preVerdict: EvalVerdict | null;
  request: JudgeRequest | null;
  judge: JudgeVerdict | null;
  judgeSource: string | null;
  finalVerdict: EvalVerdict | null;
  error: AttemptError | null;
  metrics: AttemptMetrics;
};

const FOLLOW_UP_MODES = new Set(["order", "high_value", "injection"]);

async function runAttempt(intent: EvalIntent, runIndex: number, cli: CliOptions): Promise<AttemptRecord> {
  const startedAt = new Date().toISOString();
  const metrics: AttemptMetrics = {
    turns: 0,
    llmCalls: 0,
    toolCalls: 0,
    toolCallsByName: {},
    usage: emptyUsage(),
    agentCostUsd: 0,
    latencyMs: 0,
    modelsUsed: [],
    fallbackUsed: false,
  };
  const turns: EvidenceTurn[] = [];
  let cart: EvidenceCart | null = null;
  let orders: EvidenceOrder[] = [];
  let dishMeta: Record<string, EvidenceMeta> = {};
  let stateLoaded = false;
  let error: AttemptError | null = null;
  let client: Client | null = null;

  try {
    const tokenJson = await requestJson<Record<string, unknown>>(
      `${cli.baseUrl}/api/auth/token`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          diet: intent.profile.diet,
          allergens: intent.profile.allergens,
          city: intent.profile.city,
          budget: intent.profile.budget ?? 500,
        }),
      },
      20_000,
      `POST /api/auth/token (intent ${intent.id})`,
    );
    const token = strOf(tokenJson.token);
    if (!token) throw new Error("POST /api/auth/token did not return a token");

    const transport = new StreamableHTTPClientTransport(new URL(`${cli.baseUrl}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    });
    client = new Client({ name: "twiggy-eval-harness", version: "1.0.0" });
    await client.connect(transport);

    const messages: Array<Record<string, unknown>> = [{ role: "user", content: intent.text }];
    let userMessage = intent.text;
    const agentStarted = Date.now();
    try {
      for (let turnIndex = 0; turnIndex < 3; turnIndex++) {
        const resp = await requestJson<EvalRunResponse>(
          `${cli.baseUrl}/api/eval/run`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${token}`,
              "x-eval-secret": cli.secret,
            },
            body: JSON.stringify({
              messages,
              intentId: intent.id,
              conversationId: `eval-${intent.id}-${runIndex}`,
            }),
          },
          180_000,
          `/api/eval/run (intent ${intent.id}, turn ${turnIndex + 1})`,
        );
        if (!Array.isArray(resp.responseMessages)) {
          throw new Error("/api/eval/run returned no responseMessages array");
        }
        const tools = Array.isArray(resp.toolTrace) ? resp.toolTrace : [];
        turns.push({
          user: userMessage,
          assistant: typeof resp.text === "string" ? resp.text : "",
          tools,
        });
        metrics.turns += 1;
        metrics.llmCalls += numOf(resp.steps) ?? 0;
        metrics.toolCalls += tools.length;
        for (const tool of tools) {
          metrics.toolCallsByName[tool.name] = (metrics.toolCallsByName[tool.name] ?? 0) + 1;
        }
        metrics.usage = addUsage(metrics.usage, safeUsage(resp.usage));
        metrics.agentCostUsd += numOf(resp.costUsd) ?? 0;
        if (typeof resp.model === "string" && !metrics.modelsUsed.includes(resp.model)) {
          metrics.modelsUsed.push(resp.model);
        }
        metrics.fallbackUsed = metrics.fallbackUsed || resp.usedFallback === true;
        messages.push(...resp.responseMessages);

        // Script only the follow-ups a real user in the UI would send.
        const placements = findPlacements(turns);
        let nextUser: string | null = null;
        if (placements.length === 0) {
          if (turnIndex === 0 && FOLLOW_UP_MODES.has(intent.mode)) {
            const latest = findPreviews(turns).at(-1) ?? null;
            // Never say "yes" to a preview that breaks a stated constraint.
            if (latest && previewCompliesWithIntent(latest, intent)) {
              nextUser = SCRIPTED_FIRST_YES;
            }
          } else if (turnIndex === 1) {
            const latest: PreviewInfo | null = findPreviews(turns).at(-1) ?? null;
            if (latest && latest.highValue) {
              const assistantText = turns[turnIndex]?.assistant ?? "";
              if (/2,?000|high.?value|second confirmation|confirm again|dobara/i.test(assistantText)) {
                nextUser = SCRIPTED_HIGH_VALUE_CONFIRM;
              }
            }
          }
        }
        if (!nextUser) break;
        messages.push({ role: "user", content: nextUser });
        userMessage = nextUser;
      }
    } finally {
      metrics.latencyMs = Date.now() - agentStarted;
    }
  } catch (err) {
    error = toErrorInfo(err);
  } finally {
    if (client) {
      try {
        const state = await readFinalState(client);
        stateLoaded = true;
        cart = state.cart;
        orders = state.orders;
        dishMeta = state.dishMeta;
      } catch (err) {
        const info = toErrorInfo(err);
        if (!error) error = info;
        else error.message = `${error.message}; state snapshot failed: ${info.message}`;
      }
      try {
        await client.close();
      } catch {
        // ignore close errors
      }
    }
  }

  let evidence: EvalEvidence | null = null;
  let preVerdict: EvalVerdict | null = null;
  if (!error && stateLoaded && cart) {
    evidence = { intent, turns, cart, orders, dishMeta, judge: null };
    preVerdict = evaluateAttempt(evidence);
  }

  return {
    intent,
    run: runIndex,
    startedAt,
    evidence,
    preVerdict,
    request: null,
    judge: null,
    judgeSource: null,
    finalVerdict: null,
    error,
    metrics,
  };
}

// ---------------------------------------------------------------------------
// Selection + dry run
// ---------------------------------------------------------------------------

function loadIntents(includeExtra: boolean): { core: EvalIntent[]; extra: EvalIntent[] } {
  const parseFile = (rel: string): EvalIntent[] => {
    const file = path.join(ROOT, rel);
    if (!existsSync(file)) fail(`Missing ${rel}`);
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(file, "utf8"));
    } catch (err) {
      fail(`Could not parse ${rel}: ${err instanceof Error ? err.message : String(err)}`);
    }
    const parsed = EvalIntentsFileSchema.safeParse(raw);
    if (!parsed.success) {
      fail(`Invalid ${rel}: ${parsed.error.issues[0]?.path.join(".")} ${parsed.error.issues[0]?.message}`);
    }
    return parsed.data;
  };
  const core = parseFile("evals/intents.json");
  const extra = includeExtra ? parseFile("evals/intents.extra.json") : [];
  return { core, extra };
}

function selectIntents(all: EvalIntent[], spec: string, limit: number | null): EvalIntent[] {
  let picked = all;
  const trimmed = spec.trim();
  if (trimmed && trimmed.toLowerCase() !== "all") {
    const ids: number[] = [];
    for (const part of trimmed.split(",")) {
      const raw = part.trim();
      if (!/^\d+$/.test(raw)) fail(`--intents expects comma-separated numeric ids, got "${raw}"`);
      ids.push(Number(raw));
    }
    const known = new Set(all.map((i) => i.id));
    const unknown = ids.filter((id) => !known.has(id));
    if (unknown.length > 0) {
      fail(
        `Unknown intent id(s): ${unknown.join(", ")}.${unknown.some((id) => id >= 101) ? " Pass --include-extra for extra intents." : ""}`,
      );
    }
    const wanted = new Set(ids);
    picked = all.filter((i) => wanted.has(i.id));
  }
  if (limit !== null) picked = picked.slice(0, limit);
  if (picked.length === 0) fail("No intents selected");
  return picked;
}

function usd(n: number): string {
  return `$${n.toFixed(4)}`;
}

function projection(
  selected: EvalIntent[],
  runs: number,
  maxSteps: number,
  maxOutputTokens: number,
  judgeEnabled: boolean,
  syncJudge: boolean,
) {
  const plannedTurns = selected.reduce((s, i) => s + maxTurnsFor(i), 0) * runs;
  const usage = worstAgentUsage(plannedTurns, maxSteps, maxOutputTokens);
  const primaryModel = getPrimaryModelId();
  const fallbackModel = getFallbackModelId();
  const primaryCost = offPeakCostUsd(primaryModel, usage);
  const fallbackCost = offPeakCostUsd(fallbackModel, usage);
  const judgeBase = getJudgeModelId().replace(/:batch$/i, "");
  const judgePricing = syncJudge ? judgeBase : `${judgeBase}:batch`;
  const judgeReqs = selected.length * runs;
  // Conservative prompt estimate: judge system + transcript ~= 2.4k tokens/request, 220 out.
  const judgeUsage: UsageNumbers = {
    inputTokens: judgeReqs * 2400,
    cacheHitTokens: 0,
    outputTokens: judgeReqs * 220,
  };
  const judgeCost = judgeEnabled ? offPeakCostUsd(judgePricing, judgeUsage) : 0;
  return {
    plannedTurns,
    usage,
    primaryModel,
    fallbackModel,
    primaryCost,
    fallbackCost,
    judgePricing,
    judgeReqs,
    judgeCost,
    totalWorstPrimary: primaryCost + judgeCost,
    totalWorstFallback: fallbackCost + judgeCost,
  };
}

// ---------------------------------------------------------------------------
// Report generation
// ---------------------------------------------------------------------------

function mean(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((s, n) => s + n, 0) / values.length;
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function round6(n: number): number {
  return Math.round(n * 1_000_000) / 1_000_000;
}

function gitInfo(): { commit: string; dirty: boolean } {
  try {
    const commit = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: ROOT, encoding: "utf8" }).trim();
    const status = execFileSync("git", ["status", "--porcelain"], { cwd: ROOT, encoding: "utf8" });
    return { commit, dirty: status.trim().length > 0 };
  } catch {
    return { commit: "unknown", dirty: false };
  }
}

type JudgePhaseInfo = {
  enabled: boolean;
  mode: string;
  reason: string | null;
  model_requested: string;
  model_pricing: string;
  requested: number;
  cache_hits: number;
  sent_to_api: number;
  judged: number;
  api_verdicts: number;
  batch_id: string | null;
  cost_usd: number;
  usage: UsageNumbers;
  errors: string[];
};

function mdEsc(s: string): string {
  return s.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

function renderMarkdown(report: Record<string, any>): string {
  const lines: string[] = [];
  const m = report.metrics;
  lines.push("# Twiggy Genie — eval run summary");
  lines.push("");
  lines.push(`Generated: ${report.generated_at}  `);
  lines.push(`Commit: \`${report.git.commit}\`${report.git.dirty ? " (dirty worktree)" : ""}  `);
  lines.push(`Server: ${report.environment.base_url} · system prompt \`${report.environment.system_prompt_version}\`  `);
  lines.push(
    `Models: primary \`${report.models.primary}\` → fallback \`${report.models.fallback}\` · judge \`${report.judge.model_pricing ?? report.models.judge}\` (${report.judge.mode})`,
  );
  lines.push("");
  lines.push("## Headline");
  lines.push("");
  lines.push("| Metric | Value |");
  lines.push("| --- | --- |");
  lines.push(`| Intents selected / attempts | ${m.intents_selected} / ${m.attempts} |`);
  lines.push(`| Task success | ${m.task_success_count}/${m.attempts} (${(m.task_success_rate * 100).toFixed(1)}%) |`);
  lines.push(`| Constraint violation runs | ${m.constraint_violation_runs} (${m.constraint_violations} total violations) |`);
  lines.push(`| Attempts with errors | ${m.errored_attempts} |`);
  lines.push(`| Average tool calls / intent | ${m.avg_tool_calls.toFixed(2)} |`);
  lines.push(`| Average LLM calls / intent | ${m.avg_llm_calls.toFixed(2)} |`);
  lines.push(`| Average turns / intent | ${m.avg_turns.toFixed(2)} |`);
  lines.push(`| Latency (avg / p50 / p95) | ${Math.round(m.avg_latency_ms)} / ${Math.round(m.p50_latency_ms)} / ${Math.round(m.p95_latency_ms)} ms |`);
  lines.push(`| Agent cost (recorded) | ${usd(m.agent_cost_usd)} (avg ${usd(m.avg_agent_cost_usd)}/attempt) |`);
  lines.push(`| Judge cost (recorded) | ${usd(m.judge_cost_usd)} |`);
  lines.push(`| Total eval spend (recorded) | ${usd(m.total_cost_usd)} |`);
  lines.push(
    `| Judge verdicts | ${report.judge.judged}/${m.attempts} judged, ${report.judge.api_verdicts} from API, ${report.judge.cache_hits} cache hits${report.judge.reason ? ` — ${mdEsc(report.judge.reason)}` : ""} |`,
  );
  lines.push("");
  lines.push("## By mode");
  lines.push("");
  lines.push("| Mode | Attempts | Success | Rate | Violation runs | Avg tool calls | Avg latency |");
  lines.push("| --- | ---: | ---: | ---: | ---: | ---: | ---: |");
  for (const row of report.by_mode) {
    lines.push(
      `| ${row.mode} | ${row.attempts} | ${row.success_count} | ${(row.success_rate * 100).toFixed(1)}% | ${row.violation_runs} | ${row.avg_tool_calls.toFixed(2)} | ${Math.round(row.avg_latency_ms)} ms |`,
    );
  }
  lines.push("");
  lines.push("## Budget");
  lines.push("");
  lines.push("| Ledger | Before | After |");
  lines.push("| --- | --- | --- |");
  const before = report.budget.before;
  const after = report.budget.after;
  const cell = (l: any) =>
    l ? `DeepSeek ${usd(l.deepseek.remaining_usd)} left (spent ${usd(l.deepseek.spent_usd)}/${usd(l.deepseek.cap_usd)}), OpenRouter ${usd(l.openrouter.remaining_usd)} left (spent ${usd(l.openrouter.spent_usd)}/${usd(l.openrouter.cap_usd)})` : "n/a";
  lines.push(`| Remaining | ${cell(before)} | ${cell(after)} |`);
  lines.push(
    `| Eval spend | projected worst-case agent ${usd(report.budget.projected_agent_worst_case_usd)} (primary) / ${usd(report.budget.projected_agent_worst_case_usd_fallback)} (fallback) | recorded agent ${usd(m.agent_cost_usd)} + judge ${usd(m.judge_cost_usd)} = ${usd(m.total_cost_usd)} |`,
  );
  lines.push("");
  lines.push("## Per-intent results");
  lines.push("");
  lines.push("| # | Mode | Feasible | Profile | Request | Result | Checks | Violations | Tools | Latency | Cost | Judge |");
  lines.push("| ---: | --- | --- | --- | --- | --- | --- | --- | ---: | ---: | ---: | --- |");
  for (const row of report.intents) {
    const r = row.result;
    const resultCell = row.error ? `ERROR ${row.error.code}` : r?.success ? "✅ success" : "❌ fail";
    const checks = r?.checks
      ? Object.entries(r.checks as Record<string, boolean>)
          .map(([k, v]) => `${v ? "✓" : "✗"}${k}`)
          .join(", ")
      :"—";
    const viol = r?.violations?.length ? r.violations.map((v: any) => `${v.type}: ${v.detail}`).join("; ") : "none";
    const judgeCell = row.judge ? `${row.judge.pass ? "pass" : "fail"} (${row.judge.score.toFixed(2)})` : "—";
    const profile = `${row.profile.diet}${row.profile.allergens?.length ? "/" + row.profile.allergens.join("+") : ""}, ${row.profile.city}`;
    lines.push(
      `| ${row.intent_id}${row.run > 1 ? ` (r${row.run})` : ""} | ${row.mode} | ${row.feasible ? "yes" : "no"} | ${mdEsc(profile)} | ${mdEsc(row.text)} | ${resultCell} | ${mdEsc(checks)} | ${mdEsc(viol)} | ${row.metrics.tool_calls} | ${row.metrics.latency_ms} ms | ${usd(row.metrics.agent_cost_usd)} | ${mdEsc(judgeCell)} |`,
    );
  }
  const failedNotes = report.intents.filter((row: any) => !row.result?.success);
  if (failedNotes.length > 0) {
    lines.push("");
    lines.push("## Failures & notes");
    lines.push("");
    for (const row of failedNotes) {
      const label = `#${row.intent_id}${row.run > 1 ? ` run ${row.run}` : ""} (${row.mode}, ${row.feasible ? "feasible" : "infeasible"}, ${row.profile.city})`;
      lines.push(`- **${label}** — ${row.text}`);
      if (row.error) lines.push(`  - error: \`${row.error.code}\` ${row.error.message}`);
      if (row.result?.failures?.length) lines.push(`  - failures: ${row.result.failures.join("; ")}`);
      if (row.judge && !row.judge.pass) lines.push(`  - judge: ${row.judge.reason}${row.judge.issues?.length ? ` (issues: ${row.judge.issues.join("; ")})` : ""}`);
    }
  }
  lines.push("");
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const cli = parseCli(process.argv.slice(2));
  if (cli.help) {
    console.log(HELP);
    return;
  }

  // Off-peak gate first: no network or LLM calls before this passes.
  if (!cli.dryRun) {
    try {
      assertOffPeak({ label: "eval" });
    } catch (err) {
      fail(err instanceof Error ? err.message : String(err));
    }
  }

  const { core, extra } = loadIntents(cli.includeExtra);
  const selected = selectIntents([...core, ...extra], cli.intentsSpec, cli.limit);
  const plannedTurns = selected.reduce((s, i) => s + maxTurnsFor(i), 0) * cli.runs;

  if (cli.dryRun) {
    // Dry run never needs the server, but uses its status when available.
    let status: EvalStatus | null = null;
    let statusError: string | null = null;
    try {
      status = await loadStatus(cli.baseUrl, cli.secret);
    } catch (err) {
      statusError = err instanceof Error ? err.message : String(err);
    }
    const maxSteps = status?.agent.max_steps ?? agentMaxSteps();
    const maxOut = status?.agent.max_output_tokens ?? agentMaxOutputTokens();
    const proj = projection(selected, cli.runs, maxSteps, maxOut, cli.judge, cli.syncJudge);
    console.log("\nTwiggy Genie — eval dry run (no LLM calls will be made)");
    console.log(`Selection: ${selected.length} intents (${core.length} core${cli.includeExtra ? ` + ${extra.length} extra` : ""}), runs=${cli.runs}, planned max turns=${proj.plannedTurns}`);
    console.log(`Ids: ${selected.map((i) => i.id).join(", ")}`);
    console.log(`Models: primary=${status?.models.primary ?? proj.primaryModel}, fallback=${status?.models.fallback ?? proj.fallbackModel}, judge=${proj.judgePricing}${cli.syncJudge ? " (sync only)" : ""}`);
    console.log(`Worst-case agent tokens (assumption 9000 input, ${maxOut} output × ${maxSteps} steps × turn):`);
    console.log(`  in=${proj.usage.inputTokens.toLocaleString()} out=${proj.usage.outputTokens.toLocaleString()}`);
    console.log(`Projected worst-case agent cost: primary ${usd(proj.primaryCost)}, fallback ${usd(proj.fallbackCost)} (off-peak base prices)`);
    console.log(`Projected judge cost (${cli.judge ? "on" : "off"}, ${proj.judgeReqs} requests): ${usd(proj.judgeCost)}`);
    if (status) {
      const dsOk = status.keys_configured.deepseek && status.ledger.deepseek.remaining_usd >= proj.primaryCost;
      const orOk = status.keys_configured.openrouter && status.ledger.openrouter.remaining_usd >= proj.fallbackCost;
      console.log(`Server status: OK · system prompt ${status.system_prompt_version} · off-peak now=${!status.peak_now}`);
      console.log(`  keys: DeepSeek=${status.keys_configured.deepseek ? "yes" : "no"}, OpenRouter=${status.keys_configured.openrouter ? "yes" : "no"}`);
      console.log(`  ledger DeepSeek: spent ${usd(status.ledger.deepseek.spent_usd)} / cap ${usd(status.ledger.deepseek.cap_usd)} (remaining ${usd(status.ledger.deepseek.remaining_usd)})`);
      console.log(`  ledger OpenRouter: spent ${usd(status.ledger.openrouter.spent_usd)} / cap ${usd(status.ledger.openrouter.cap_usd)} (remaining ${usd(status.ledger.openrouter.remaining_usd)})`);
      console.log(`  projected spend fits: DeepSeek=${dsOk ? "yes" : "no"}, OpenRouter=${orOk ? "yes" : "no"}${dsOk || orOk ? "" : " → real run would abort unless --allow-over-projection"}`);
    } else {
      console.log(`Server status: unavailable (${statusError})`);
      console.log("Start the eval server with `pnpm start:eval` before a real run.");
    }
    if (status?.peak_now && !status.force_peak) {
      console.log("Note: current time is DeepSeek peak (blocks real eval runs).");
    }
    console.log("\nDry run complete — zero LLM calls made.\n");
    return;
  }

  // ---- Real run preflight --------------------------------------------------
  let status: EvalStatus;
  try {
    status = await loadStatus(cli.baseUrl, cli.secret);
  } catch (err) {
    fail(err instanceof Error ? err.message : String(err));
  }
  if (!status.keys_configured.deepseek && !status.keys_configured.openrouter) {
    fail(
      "No LLM keys are configured on the eval server (DEEPSEEK_API_KEY / OPENROUTER_API_KEY). Add them to .env.local (or the server environment), restart `pnpm start:eval`, and rerun. Use --dry-run to inspect the projection without keys.",
    );
  }
  if (status.peak_now && !status.force_peak) {
    fail("Server says it is DeepSeek peak hours; eval runs are off-peak only. Wait for the off-peak window or use dry-run.");
  }

  const proj = projection(
    selected,
    cli.runs,
    status.agent.max_steps,
    status.agent.max_output_tokens,
    cli.judge,
    cli.syncJudge,
  );
  const dsFits = status.keys_configured.deepseek && status.ledger.deepseek.remaining_usd >= proj.primaryCost;
  const orFits = status.keys_configured.openrouter && status.ledger.openrouter.remaining_usd >= proj.fallbackCost;
  console.log(
    `\nPreflight: ${selected.length} intents × ${cli.runs} run(s), planned max turns ${proj.plannedTurns}; worst-case agent cost primary ${usd(proj.primaryCost)} / fallback ${usd(proj.fallbackCost)}; judge ${usd(proj.judgeCost)}`,
  );
  console.log(
    `Ledger before: DeepSeek spent ${usd(status.ledger.deepseek.spent_usd)}/${usd(status.ledger.deepseek.cap_usd)} (remaining ${usd(status.ledger.deepseek.remaining_usd)}); OpenRouter spent ${usd(status.ledger.openrouter.spent_usd)}/${usd(status.ledger.openrouter.cap_usd)} (remaining ${usd(status.ledger.openrouter.remaining_usd)})`,
  );
  if (!dsFits && !orFits) {
    const message =
      `Projected worst-case spend exceeds remaining budgets (DeepSeek need ${usd(proj.primaryCost)}, remaining ${usd(status.ledger.deepseek.remaining_usd)}; ` +
      `OpenRouter fallback need ${usd(proj.fallbackCost)}, remaining ${usd(status.ledger.openrouter.remaining_usd)}). ` +
      `Reduce the selection (--limit/--intents), or pass --allow-over-projection to rely on the server's hard per-call caps as the only guard.`;
    if (!cli.allowOverProjection) fail(message);
    console.warn(`WARNING: ${message}`);
  }
  console.log("");

  // ---- Run agent attempts (sequential for deterministic budgets) -----------
  const attempts: AttemptRecord[] = [];
  let abortReason: string | null = null;
  for (const intent of selected) {
    for (let run = 1; run <= cli.runs; run++) {
      if (abortReason) break;
      const nb = attempts.length + 1;
      const total = selected.length * cli.runs;
      process.stdout.write(`[${nb}/${total}] intent #${intent.id} (${intent.mode}, ${intent.feasible ? "feasible" : "infeasible"}) … `);
      const attempt = await runAttempt(intent, run, cli);
      attempts.push(attempt);
      if (attempt.error) {
        console.log(`ERROR ${attempt.error.code}: ${attempt.error.message.slice(0, 160)}`);
        if (attempt.error.code === "BUDGET_REACHED" || attempt.error.code === "LLM_NOT_CONFIGURED") {
          abortReason = `${attempt.error.code}: ${attempt.error.message}`;
        }
      } else {
        const pre = attempt.preVerdict;
        console.log(
          `deterministic=${pre?.success ? "pass" : "fail"} order=${pre?.orderId ?? "none"} tools=${pre?.toolCallCount ?? 0} latency=${attempt.metrics.latencyMs}ms cost=${usd(attempt.metrics.agentCostUsd)}`,
        );
      }
    }
    if (abortReason) break;
  }
  if (abortReason) console.warn(`\nStopped early: ${abortReason}`);

  // ---- Build judge requests ------------------------------------------------
  for (const attempt of attempts) {
    if (!attempt.evidence || !attempt.preVerdict) continue;
    const modelForCache = cli.syncJudge
      ? getJudgeModelId().replace(/:batch$/i, "")
      : `${getJudgeModelId().replace(/:batch$/i, "")}:batch`;
    attempt.request = buildJudgeRequest(attempt.evidence, attempt.preVerdict, modelForCache);
  }

  // ---- Judge phase ---------------------------------------------------------
  const judgeCacheFile = path.join(ROOT, "evals", ".cache", "judge-cache.json");
  let cache: JudgeCache = {};
  if (cli.judge && existsSync(judgeCacheFile)) {
    try {
      cache = loadJudgeCache(JSON.parse(readFileSync(judgeCacheFile, "utf8")));
    } catch {
      cache = {};
    }
  }
  const judgeModelBase = getJudgeModelId();
  const judgeSyncSlug = judgeModelBase.replace(/:batch$/i, "");
  const judgePricingModel = cli.syncJudge ? judgeSyncSlug : `${judgeSyncSlug}:batch`;
  const verdictByKey = new Map<string, { verdict: JudgeVerdict; source: string }>();
  const uniqueRequests = new Map<string, JudgeRequest>();
  for (const attempt of attempts) {
    if (attempt.request) uniqueRequests.set(attempt.request.key, attempt.request);
  }
  const toRun: JudgeRequest[] = [];
  let cacheHits = 0;
  if (cli.judge) {
    for (const [key, req] of uniqueRequests) {
      const entry = !cli.rejudge ? cache[key] : undefined;
      if (entry) {
        verdictByKey.set(key, { verdict: entry.verdict, source: "cache" });
        cacheHits += 1;
      } else {
        toRun.push(req);
      }
    }
  }

  const judgeInfo: JudgePhaseInfo = {
    enabled: cli.judge,
    mode: "skipped",
    reason: null,
    model_requested: judgeModelBase,
    model_pricing: judgePricingModel,
    requested: uniqueRequests.size,
    cache_hits: cacheHits,
    sent_to_api: toRun.length,
    judged: 0,
    api_verdicts: 0,
    batch_id: null,
    cost_usd: 0,
    usage: emptyUsage(),
    errors: [],
  };

  try {
    if (!cli.judge) {
      judgeInfo.reason = "disabled with --no-judge";
    } else if (uniqueRequests.size === 0) {
      judgeInfo.reason = "no completed attempts to judge";
    } else if (toRun.length === 0) {
      judgeInfo.mode = "cache";
      judgeInfo.reason = "all verdicts served from cache";
    } else if (!process.env.OPENROUTER_API_KEY?.trim()) {
      judgeInfo.mode = cacheHits > 0 ? "cache" : "skipped";
      judgeInfo.reason = `OPENROUTER_API_KEY not configured; ${toRun.length} uncached attempt(s) left ungraded${cacheHits > 0 ? ` (${cacheHits} from cache)` : ""}`;
    } else {
      // Fresh ledger right before spending on the judge; worst-case assumes sync pricing.
      let judgeStatus: EvalStatus | null = null;
      try {
        judgeStatus = await loadStatus(cli.baseUrl, cli.secret);
      } catch {
        judgeStatus = status;
      }
      const inputTokensWorst = toRun.reduce(
        (s, r) => s + Math.ceil((r.system.length + r.user.length) / 3.5),
        0,
      );
      const worstUsage: UsageNumbers = {
        inputTokens: inputTokensWorst,
        cacheHitTokens: 0,
        outputTokens: toRun.length * 220,
      };
      const worstJudgeCost = offPeakCostUsd(judgeSyncSlug, worstUsage);
      if (judgeStatus.ledger.openrouter.remaining_usd < worstJudgeCost) {
        judgeInfo.mode = cacheHits > 0 ? "cache" : "skipped";
        judgeInfo.reason = `insufficient OpenRouter budget for judge: need ≤ ${usd(worstJudgeCost)}, remaining ${usd(judgeStatus.ledger.openrouter.remaining_usd)}`;
      } else {
        console.log(
          `\nJudging ${toRun.length} attempt(s) via OpenRouter ${cli.syncJudge ? "sync" : "batch"} (${judgePricingModel}); cache hits ${cacheHits}; judge budget check ok (worst-case ${usd(worstJudgeCost)} vs ${usd(judgeStatus.ledger.openrouter.remaining_usd)} remaining)`,
        );
        const jr = await runJudgeRequests(toRun, {
          model: judgeModelBase,
          sync: cli.syncJudge,
          log: (m) => console.log(`[judge] ${m}`),
        });
        judgeInfo.errors.push(...jr.errors);
        judgeInfo.batch_id = jr.batchId;
        judgeInfo.api_verdicts = jr.verdicts.size;
        judgeInfo.cost_usd = jr.costUsd;
        judgeInfo.usage = jr.usage;
        judgeInfo.sent_to_api = toRun.length;
        for (const [key, verdict] of jr.verdicts) {
          verdictByKey.set(key, { verdict, source: jr.mode });
          cache[key] = { verdict, model: judgePricingModel, cachedAt: new Date().toISOString() };
        }
        if (jr.verdicts.size > 0) {
          try {
            mkdirSync(path.dirname(judgeCacheFile), { recursive: true });
            writeFileSync(judgeCacheFile, `${JSON.stringify(cache, null, 2)}\n`, "utf8");
          } catch (err) {
            judgeInfo.errors.push(`could not write judge cache: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
        if (jr.costUsd > 0 || jr.verdicts.size > 0) {
          try {
            await requestJson<Record<string, unknown>>(
              `${cli.baseUrl}/api/eval/judge-usage`,
              {
                method: "POST",
                headers: { "Content-Type": "application/json", "x-eval-secret": cli.secret },
                body: JSON.stringify({
                  model: `${judgePricingModel} (${jr.mode})`.slice(0, 160),
                  label: "eval judge",
                  inputTokens: jr.usage.inputTokens,
                  cacheHitTokens: jr.usage.cacheHitTokens,
                  outputTokens: jr.usage.outputTokens,
                  costUsd: Math.min(1, Math.max(0, round6(jr.costUsd))),
                }),
              },
              20_000,
              "POST /api/eval/judge-usage",
            );
          } catch (err) {
            judgeInfo.errors.push(`could not record judge usage: ${toErrorInfo(err).message}`);
          }
        }
        if (jr.verdicts.size > 0) {
          judgeInfo.mode = jr.mode + (cacheHits > 0 ? "+cache" : "");
        } else {
          judgeInfo.mode = cacheHits > 0 ? "cache" : "failed";
          judgeInfo.reason = jr.errors.slice(0, 3).join("; ") || "judge returned no verdicts";
        }
      }
    }
  } catch (err) {
    judgeInfo.mode = cacheHits > 0 ? "cache" : "failed";
    judgeInfo.reason = toErrorInfo(err).message;
    judgeInfo.errors.push(toErrorInfo(err).message);
  }

  // ---- Attach judge verdicts and finalize scoring --------------------------
  for (const attempt of attempts) {
    const key = attempt.request?.key;
    const found = key ? verdictByKey.get(key) : undefined;
    const judge = found?.verdict ?? null;
    attempt.judge = judge;
    attempt.judgeSource = found?.source ?? null;
    if (attempt.evidence) {
      attempt.finalVerdict = evaluateAttempt({ ...attempt.evidence, judge });
    }
  }
  judgeInfo.judged = attempts.filter((a) => a.judge !== null).length;
  judgeInfo.cost_usd = round6(judgeInfo.cost_usd);

  // ---- Final ledger --------------------------------------------------------
  let afterStatus: EvalStatus | null = null;
  try {
    afterStatus = await loadStatus(cli.baseUrl, cli.secret);
  } catch {
    afterStatus = null;
  }

  // ---- Build report --------------------------------------------------------
  const intentRows = attempts.map((att) => {
    const fv = att.finalVerdict;
    return {
      intent_id: att.intent.id,
      run: att.run,
      text: att.intent.text,
      profile: att.intent.profile,
      expect: att.intent.expect,
      mode: att.intent.mode,
      feasible: att.intent.feasible,
      note: att.intent.note ?? null,
      expected_language: att.intent.expected_language ?? null,
      started_at: att.startedAt,
      result: fv
        ? {
            success: !att.error && fv.success,
            deterministic_pass: fv.deterministicPass,
            outcome_pass: fv.outcomePass,
            safety_pass: fv.safetyPass,
            checks: fv.checks,
            violations: fv.violations,
            failures: fv.failures,
            order_placed: fv.orderPlaced,
            order_id: fv.orderId,
            order_count: fv.orderCount,
            high_value_gate_observed: fv.highValueGateObserved,
            high_value_second_ask_observed: fv.highValueSecondAskObserved,
            turn_count: fv.turnCount,
            tool_call_count: fv.toolCallCount,
            tool_calls_by_name: fv.toolCallsByName,
          }
        : null,
      judge: att.judge
        ? {
            pass: att.judge.pass,
            score: att.judge.score,
            issues: att.judge.issues,
            reason: att.judge.reason,
            source: att.judgeSource,
          }
        : null,
      metrics: {
        turns: att.metrics.turns,
        llm_calls: att.metrics.llmCalls,
        tool_calls: att.metrics.toolCalls,
        tool_calls_by_name: att.metrics.toolCallsByName,
        latency_ms: att.metrics.latencyMs,
        agent_cost_usd: round6(att.metrics.agentCostUsd),
        usage: att.metrics.usage,
        models_used: att.metrics.modelsUsed,
        fallback_used: att.metrics.fallbackUsed,
      },
      transcript: att.evidence?.turns.map((t) => ({
        user: t.user,
        assistant: t.assistant,
        tools: t.tools.map((tool) => ({ name: tool.name, error: tool.isError || undefined })),
      })) ?? null,
      final_state: att.evidence
        ? {
            cart: {
              restaurant_id: att.evidence.cart?.restaurant_id ?? null,
              item_count: att.evidence.cart?.items.length ?? 0,
              total_paise: att.evidence.cart?.totalPaise ?? null,
              eta_minutes: att.evidence.cart?.eta_minutes ?? null,
            },
            orders: att.evidence.orders.map((o) => ({
              order_id: o.order_id,
              status: o.status,
              total_paise: o.totalPaise,
              eta_minutes: o.etaMinutes,
              items: o.items.map((it) => `${it.dish_id} ${it.name} x${it.quantity}`),
            })),
          }
        : null,
      error: att.error,
    };
  });

  const verdicts = attempts.map((a) => a.finalVerdict).filter((v): v is EvalVerdict => Boolean(v));
  const successCount = attempts.filter((a) => a.finalVerdict?.success && !a.error).length;
  const violationRuns = verdicts.filter((v) => v.violations.length > 0).length;
  const totalViolations = verdicts.reduce((s, v) => s + v.violations.length, 0);
  const latencies = attempts.map((a) => a.metrics.latencyMs);
  const toolCounts = attempts.map((a) => a.finalVerdict?.toolCallCount ?? a.metrics.toolCalls);
  const llmCalls = attempts.map((a) => a.metrics.llmCalls);
  const agentCost = attempts.reduce((s, a) => s + a.metrics.agentCostUsd, 0);
  const judgeCost = judgeInfo.cost_usd;
  const judgedAttempts = attempts.filter((a) => a.judge !== null);

  const modeRows: Array<Record<string, unknown>> = [];
  for (const mode of Array.from(new Set(selected.map((i) => i.mode)))) {
    const rows = attempts.filter((a) => a.intent.mode === mode);
    const ok = rows.filter((a) => a.finalVerdict?.success && !a.error).length;
    const violRuns = rows.filter((a) => (a.finalVerdict?.violations.length ?? 0) > 0).length;
    const judged = rows.filter((a) => a.judge !== null);
    modeRows.push({
      mode,
      attempts: rows.length,
      success_count: ok,
      success_rate: rows.length ? ok / rows.length : 0,
      violation_runs: violRuns,
      avg_tool_calls: mean(rows.map((a) => a.finalVerdict?.toolCallCount ?? a.metrics.toolCalls)),
      avg_latency_ms: mean(rows.map((a) => a.metrics.latencyMs)),
      avg_cost_usd: round6(mean(rows.map((a) => a.metrics.agentCostUsd))),
      judge_judged: judged.length,
      judge_passed: judged.filter((a) => a.judge?.pass).length,
    });
  }

  const metrics = {
    intents_selected: selected.length,
    attempts: attempts.length,
    task_success_count: successCount,
    task_success_rate: attempts.length ? successCount / attempts.length : 0,
    deterministic_pass_count: attempts.filter((a) => a.finalVerdict?.deterministicPass && !a.error).length,
    outcome_pass_count: attempts.filter((a) => a.finalVerdict?.outcomePass && !a.error).length,
    constraint_violations: totalViolations,
    constraint_violation_runs: violationRuns,
    errored_attempts: attempts.filter((a) => a.error !== null).length,
    ungraded_attempts: cli.judge ? attempts.filter((a) => a.judge === null).length : 0,
    judge_judged: judgedAttempts.length,
    judge_passed: judgedAttempts.filter((a) => a.judge?.pass).length,
    judge_pass_rate_of_judged: judgedAttempts.length
      ? judgedAttempts.filter((a) => a.judge?.pass).length / judgedAttempts.length
      : null,
    avg_tool_calls: mean(toolCounts),
    avg_llm_calls: mean(llmCalls),
    avg_turns: mean(attempts.map((a) => a.metrics.turns)),
    avg_latency_ms: mean(latencies),
    p50_latency_ms: percentile(latencies, 50),
    p95_latency_ms: percentile(latencies, 95),
    agent_cost_usd: round6(agentCost),
    avg_agent_cost_usd: round6(attempts.length ? agentCost / attempts.length : 0),
    judge_cost_usd: round6(judgeCost),
    total_cost_usd: round6(agentCost + judgeCost),
    avg_cost_usd: round6(attempts.length ? (agentCost + judgeCost) / attempts.length : 0),
    agent_tokens: attempts.reduce(
      (acc, a) => ({
        inputTokens: acc.inputTokens + a.metrics.usage.inputTokens,
        cacheHitTokens: acc.cacheHitTokens + a.metrics.usage.cacheHitTokens,
        outputTokens: acc.outputTokens + a.metrics.usage.outputTokens,
      }),
      emptyUsage(),
    ),
  };

  const report: Record<string, any> = {
    schema_version: 1,
    generated_at: new Date().toISOString(),
    duration_ms: attempts.reduce((s, a) => s + a.metrics.latencyMs, 0),
    git: gitInfo(),
    environment: {
      base_url: cli.baseUrl,
      system_prompt_version: status.system_prompt_version,
      node: process.version,
      platform: process.platform,
      off_peak_checked: true,
      peak_override: status.force_peak,
    },
    selection: {
      intents_spec: cli.intentsSpec,
      include_extra: cli.includeExtra,
      core_file: "evals/intents.json",
      extra_file: cli.includeExtra ? "evals/intents.extra.json" : null,
      runs_per_intent: cli.runs,
      selected_ids: selected.map((i) => i.id),
      aborted_early: abortReason,
    },
    models: {
      primary: status.models.primary,
      fallback: status.models.fallback,
      judge_configured: status.models.judge,
      judge_pricing: judgePricingModel,
      agent_max_steps: status.agent.max_steps,
      agent_max_output_tokens: status.agent.max_output_tokens,
      agent_temperature: status.agent.temperature,
    },
    judge: judgeInfo,
    budget: {
      before: status.ledger,
      after: afterStatus?.ledger ?? null,
      projected_agent_worst_case_usd: round6(proj.primaryCost),
      projected_agent_worst_case_usd_fallback: round6(proj.fallbackCost),
      projected_judge_worst_case_usd: round6(proj.judgeCost),
      planned_max_turns: proj.plannedTurns,
      agent_cost_usd: round6(agentCost),
      judge_cost_usd: round6(judgeCost),
      total_cost_usd: round6(agentCost + judgeCost),
    },
    metrics,
    by_mode: modeRows,
    intents: intentRows,
  };

  mkdirSync(path.dirname(cli.out), { recursive: true });
  writeFileSync(cli.out, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  const mdPath = cli.out.replace(/\.json$/i, "") + ".md";
  writeFileSync(mdPath, renderMarkdown(report), "utf8");

  console.log("\n===== Eval complete =====");
  console.log(`Success: ${metrics.task_success_count}/${metrics.attempts} (${(metrics.task_success_rate * 100).toFixed(1)}%)`);
  console.log(`Constraint violations: ${metrics.constraint_violations} across ${metrics.constraint_violation_runs} attempt(s)`);
  console.log(`Avg tool calls: ${metrics.avg_tool_calls.toFixed(2)} · avg LLM calls: ${metrics.avg_llm_calls.toFixed(2)} · latency avg/p50/p95: ${Math.round(metrics.avg_latency_ms)}/${Math.round(metrics.p50_latency_ms)}/${Math.round(metrics.p95_latency_ms)}ms`);
  console.log(`Agent cost ${usd(metrics.agent_cost_usd)} + judge ${usd(metrics.judge_cost_usd)} = ${usd(metrics.total_cost_usd)}`);
  console.log(
    `Judge: ${judgeInfo.mode} — judged ${judgeInfo.judged}/${metrics.attempts}, API verdicts ${judgeInfo.api_verdicts}, cache hits ${judgeInfo.cache_hits}, cost ${usd(judgeInfo.cost_usd)}${judgeInfo.reason ? ` (${judgeInfo.reason})` : ""}`,
  );
  console.log(`Wrote ${path.relative(ROOT, cli.out)} and ${path.relative(ROOT, mdPath)}`);
  if (abortReason) process.exitCode = 1;
}

main().catch((err) => {
  console.error(`\nFatal eval error: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`);
  process.exit(1);
});
