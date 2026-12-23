import { createDeepSeek } from "@ai-sdk/deepseek";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import { generateText, stepCountIs, type LanguageModel, type ModelMessage, type ToolSet } from "ai";
import type { Database } from "@/lib/db/client";
import {
  agentMaxOutputTokens,
  agentMaxSteps,
  agentTemperature,
  getFallbackModelId,
  getPrimaryModelId,
  providerForModel,
  type ProviderId,
} from "./config";
import {
  BudgetExceededError,
  ModelUnavailableError,
  checkBudgetFromSummary,
  estimateCostUsd,
  getLedgerSummary,
  recordAgentRun,
  usageFromAiSdk,
  type UsageNumbers,
} from "./budget";

export type ResolvedModel = {
  provider: ProviderId;
  modelId: string;
  model: LanguageModel;
  isDeepSeek: boolean;
};

/** DeepSeek thinking is explicitly disabled (temperature honoured, no reasoning tokens billed). */
export const DEEPSEEK_THINKING_DISABLED = { deepseek: { thinking: { type: "disabled" } } } as const;
/** OpenRouter-hosted DeepSeek models reason by default; disable it so small output caps reach the answer. */
export const OPENROUTER_REASONING_DISABLED = { openrouter: { reasoning: { enabled: false } } } as const;

export function resolveModel(modelId: string): ResolvedModel {
  const provider = providerForModel(modelId);
  if (provider === "deepseek") {
    const apiKey = process.env.DEEPSEEK_API_KEY?.trim();
    if (!apiKey) throw new ModelUnavailableError("deepseek", "DEEPSEEK_API_KEY is not configured");
    const baseURL = process.env.DEEPSEEK_BASE_URL?.trim();
    const ds = createDeepSeek({ apiKey, ...(baseURL ? { baseURL } : {}) });
    return { provider, modelId, model: ds(modelId) as unknown as LanguageModel, isDeepSeek: true };
  }
  const apiKey = process.env.OPENROUTER_API_KEY?.trim();
  if (!apiKey) throw new ModelUnavailableError("openrouter", "OPENROUTER_API_KEY is not configured");
  const or = createOpenRouter({ apiKey });
  return { provider, modelId, model: or(modelId) as unknown as LanguageModel, isDeepSeek: false };
}

export type CandidateSelection = {
  candidates: string[];
  fallbackReason?: string;
};

export function candidateModelIds(opts: { modelId?: string; allowFallback?: boolean } = {}): CandidateSelection {
  const primary = opts.modelId ?? getPrimaryModelId();
  const candidates = [primary];
  const fallback = getFallbackModelId();
  if (opts.allowFallback !== false && fallback && !candidates.includes(fallback)) candidates.push(fallback);
  return { candidates };
}

/**
 * Pick the first usable model: provider key present AND provider budget remaining.
 * Primary is DeepSeek direct; fallback is the OpenRouter slug.
 */
export async function selectModel(
  db: Database,
  opts: { modelId?: string; allowFallback?: boolean; now?: Date } = {},
): Promise<{ resolved: ResolvedModel; usedFallback: boolean; primaryModelId: string }> {
  const now = opts.now ?? new Date();
  const { candidates } = candidateModelIds(opts);
  const ledger = await getLedgerSummary(db, now);
  let sawBudget = false;
  let budgetProvider: ProviderId | undefined;

  for (let i = 0; i < candidates.length; i++) {
    const modelId = candidates[i];
    let resolved: ResolvedModel;
    try {
      resolved = resolveModel(modelId);
    } catch (err) {
      if (err instanceof ModelUnavailableError) continue;
      throw err;
    }
    const check = checkBudgetFromSummary(ledger, resolved.provider);
    if (!check.ok) {
      sawBudget = true;
      budgetProvider = resolved.provider;
      continue;
    }
    return { resolved, usedFallback: i > 0, primaryModelId: candidates[0] };
  }

  if (sawBudget) {
    throw new BudgetExceededError(
      "BUDGET_EXCEEDED",
      `The Genie demo LLM budget (${budgetProvider ?? "provider"}) has been reached. The guardrailed MCP tools still work with your own key-free calls.`,
      budgetProvider,
    );
  }
  throw new ModelUnavailableError(
    "deepseek",
    "Genie's language model is not configured on this server yet. Add DEEPSEEK_API_KEY (primary) and/or OPENROUTER_API_KEY (fallback) to the environment.",
  );
}

export type RunKind = "web" | "eval" | "fallback" | "probe" | "helper";

export type AgentTextOptions = {
  db: Database;
  userId: string | null;
  conversationId?: string | null;
  intentId?: number | null;
  kind: RunKind;
  system: string;
  messages: ModelMessage[];
  tools?: ToolSet;
  maxSteps?: number;
  maxOutputTokens?: number;
  temperature?: number;
  modelId?: string;
  allowFallback?: boolean;
  record?: boolean;
  abortSignal?: AbortSignal;
  now?: Date;
  maxRetries?: number;
};

export type ToolTraceEntry = {
  name: string;
  input: unknown;
  output: unknown;
  /** True when the tool returned a business error `{ ok: false }` or failed to run. */
  isError: boolean;
};

export type AgentTextResult = {
  text: string;
  steps: number;
  toolCalls: string[];
  toolTrace: ToolTraceEntry[];
  /** Assistant/tool messages produced this turn, ready to append to the next turn's history. */
  responseMessages: ModelMessage[];
  usage: UsageNumbers;
  model: string;
  provider: ProviderId;
  usedFallback: boolean;
  latencyMs: number;
  costUsd: number;
  finishReason: string;
};

function toolCallNamesOf(steps: unknown): string[] {
  const names: string[] = [];
  for (const step of (steps as Array<{ toolCalls?: Array<Record<string, unknown>> }>) ?? []) {
    for (const call of step.toolCalls ?? []) {
      const name = (call.toolName ?? call.name ?? "tool") as string;
      names.push(String(name));
    }
  }
  return names;
}

function isToolErrorOutput(output: unknown): boolean {
  if (!output || typeof output !== "object") return false;
  const rec = output as { ok?: unknown; isError?: unknown };
  return rec.ok === false || rec.isError === true;
}

function toolTraceOf(steps: unknown): ToolTraceEntry[] {
  const out: ToolTraceEntry[] = [];
  for (const step of (steps as Array<{ toolCalls?: Array<Record<string, unknown>>; toolResults?: Array<Record<string, unknown>> }>) ?? []) {
    const calls = step.toolCalls ?? [];
    const results = step.toolResults ?? [];
    const count = Math.max(calls.length, results.length);
    for (let i = 0; i < count; i++) {
      const call = calls[i] ?? {};
      const result = results[i];
      const name = String(call.toolName ?? call.name ?? result?.toolName ?? "tool");
      const input = call.input ?? result?.input ?? {};
      if (!result) {
        out.push({ name, input, output: undefined, isError: true });
        continue;
      }
      const output = result.output ?? result.result;
      out.push({ name, input, output, isError: isToolErrorOutput(output) });
    }
  }
  return out;
}

/**
 * Non-streaming agent loop used by evals and probes. Tries the primary model,
 * then automatically falls back to the OpenRouter model on provider errors
 * (after checking keys and hard budgets). Records every successful run.
 */
export async function runAgentText(opts: AgentTextOptions): Promise<AgentTextResult> {
  const now = opts.now ?? new Date();
  const maxSteps = opts.maxSteps ?? agentMaxSteps();
  const maxOut = opts.maxOutputTokens ?? agentMaxOutputTokens();
  const temperature = opts.temperature ?? agentTemperature();
  const { candidates } = candidateModelIds({ modelId: opts.modelId, allowFallback: opts.allowFallback });
  const primaryModelId = candidates[0];

  let lastError: unknown;
  let sawBudget: BudgetExceededError | undefined;

  for (const modelId of candidates) {
    let resolved: ResolvedModel;
    try {
      resolved = resolveModel(modelId);
    } catch (err) {
      lastError = err;
      continue;
    }
    const ledger = await getLedgerSummary(opts.db, now);
    const check = checkBudgetFromSummary(ledger, resolved.provider);
    if (!check.ok) {
      sawBudget = new BudgetExceededError(
        "BUDGET_EXCEEDED",
        `LLM budget reached for ${resolved.provider} ($${check.spentUsd.toFixed(4)} of $${check.capUsd.toFixed(2)}).`,
        resolved.provider,
      );
      lastError = sawBudget;
      continue;
    }

    const started = Date.now();
    try {
      const result = await generateText({
        model: resolved.model,
        system: opts.system,
        messages: opts.messages,
        ...(opts.tools ? { tools: opts.tools } : {}),
        stopWhen: stepCountIs(maxSteps),
        temperature,
        maxOutputTokens: maxOut,
        providerOptions: resolved.isDeepSeek ? DEEPSEEK_THINKING_DISABLED : OPENROUTER_REASONING_DISABLED,
        maxRetries: opts.maxRetries ?? 1,
        ...(opts.abortSignal ? { abortSignal: opts.abortSignal } : {}),
      });

      const steps = result.steps ?? [];
      const providerMetadata = (result as unknown as { providerMetadata?: unknown }).providerMetadata ?? steps.at(-1)?.providerMetadata;
      let usage = usageFromAiSdk((result as unknown as { totalUsage?: unknown }).totalUsage ?? result.usage, providerMetadata);
      const toolCalls = toolCallNamesOf(steps);
      const toolTrace = toolTraceOf(steps);
      const rawResult = result as unknown as {
        responseMessages?: ModelMessage[];
        response?: { messages?: ModelMessage[] };
      };
      // AI SDK v7 exposes responseMessages at the top level; older versions nested them under response.messages.
      let responseMessages = (rawResult.responseMessages ?? rawResult.response?.messages ?? []) as ModelMessage[];
      let finalText = result.text;
      let finishReason = String(result.finishReason ?? "stop");
      let stepCount = steps.length;

      // Safety net: if the model exhausts the tool-step budget without writing a
      // reply, make one tool-free completion so users never see an empty answer.
      if (!finalText.trim()) {
        const nudge: ModelMessage = {
          role: "user",
          content:
            "[System note: the tool-step limit was reached. Do not call any tools. Based on the tool results above, reply to the user now with an honest, concise message. If no safe option fits all constraints, say so plainly and offer the closest safe option or ask a focused question.]",
        };
        const answer = await generateText({
          model: resolved.model,
          system: opts.system,
          messages: [...opts.messages, ...responseMessages, nudge],
          temperature,
          maxOutputTokens: maxOut,
          providerOptions: resolved.isDeepSeek ? DEEPSEEK_THINKING_DISABLED : OPENROUTER_REASONING_DISABLED,
          maxRetries: 0,
          ...(opts.abortSignal ? { abortSignal: opts.abortSignal } : {}),
        });
        const answerSteps = answer.steps ?? [];
        const answerMeta =
          (answer as unknown as { providerMetadata?: unknown }).providerMetadata ?? answerSteps.at(-1)?.providerMetadata;
        const answerUsage = usageFromAiSdk(
          (answer as unknown as { totalUsage?: unknown }).totalUsage ?? answer.usage,
          answerMeta,
        );
        usage = {
          inputTokens: usage.inputTokens + answerUsage.inputTokens,
          cacheHitTokens: usage.cacheHitTokens + answerUsage.cacheHitTokens,
          outputTokens: usage.outputTokens + answerUsage.outputTokens,
        };
        finalText = answer.text.trim()
          ? answer.text
          : "I couldn't find a safe option that fits all your constraints. Please adjust the budget or preferences and I'll try again.";
        const rawAnswer = answer as unknown as {
          responseMessages?: ModelMessage[];
          response?: { messages?: ModelMessage[] };
        };
        const answerMessages = (rawAnswer.responseMessages ?? rawAnswer.response?.messages ?? []) as ModelMessage[];
        responseMessages = [...responseMessages, ...answerMessages];
        finishReason = String(answer.finishReason ?? "stop");
        stepCount += Math.max(1, answerSteps.length);
      }

      const latencyMs = Date.now() - started;
      const finishedAt = new Date();
      const costUsd = estimateCostUsd(resolved.modelId, usage, finishedAt);
      const usedFallback = modelId !== primaryModelId;

      if (opts.record !== false) {
        await recordAgentRun(opts.db, {
          userId: opts.userId,
          conversationId: opts.conversationId ?? null,
          intentId: opts.intentId ?? null,
          provider: resolved.provider,
          model: resolved.modelId,
          kind: usedFallback ? "fallback" : opts.kind,
          toolCalls: toolCalls.length,
          usage,
          costUsd,
          latencyMs,
          now: finishedAt,
        });
      }

      return {
        text: finalText,
        steps: stepCount,
        toolCalls,
        toolTrace,
        responseMessages,
        usage,
        model: resolved.modelId,
        provider: resolved.provider,
        usedFallback,
        latencyMs,
        costUsd,
        finishReason,
      };
    } catch (err) {
      lastError = err;
      console.warn(`[agent] model ${modelId} failed, trying next candidate:`, err instanceof Error ? err.message : err);
    }
  }

  if (sawBudget) throw sawBudget;
  if (lastError instanceof ModelUnavailableError) throw lastError;
  if (lastError instanceof BudgetExceededError) throw lastError;
  throw lastError ?? new ModelUnavailableError("deepseek", "No language model is available.");
}
