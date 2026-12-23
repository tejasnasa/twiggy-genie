import { NextResponse } from "next/server";
import { convertToModelMessages, stepCountIs, streamText, type ToolSet } from "ai";
import { normalizeUiMessages } from "@/lib/agent/ui-messages";
import { getDb } from "@/lib/db/client";
import { requireWebSession } from "@/lib/auth/session";
import { issueApiToken, newId } from "@/lib/auth/service";
import { AppError, errorResponse, readJson } from "@/lib/errors";
import { rateLimit } from "@/lib/rate-limit";
import { SYSTEM_PROMPT, SYSTEM_PROMPT_VERSION, lastUserText, replyLanguageHint } from "@/lib/agent/prompt";
import { buildAgentContext } from "@/lib/agent/context";
import { buildAgentTools, connectMcp } from "@/lib/agent/mcp";
import {
  DEEPSEEK_THINKING_DISABLED,
  OPENROUTER_REASONING_DISABLED,
  selectModel,
} from "@/lib/agent/model";
import {
  BudgetExceededError,
  ModelUnavailableError,
  estimateCostUsd,
  getLedgerSummary,
  recordAgentRun,
  usageFromAiSdk,
} from "@/lib/agent/budget";
import { agentMaxOutputTokens, agentMaxSteps, agentTemperature } from "@/lib/agent/config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

function friendlyStreamError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  if (/budget|quota|insufficient|credit|402/i.test(msg)) {
    return "Genie's demo budget is temporarily exhausted, so I can't answer right now. The ordering tools still work.";
  }
  if (/rate.?limit|429|too many/i.test(msg)) {
    return "Genie is a little busy right now. Please try again in a few seconds.";
  }
  return "Genie hit a temporary snag while replying. Please try again.";
}

export async function POST(req: Request) {
  try {
    const session = await requireWebSession();
    const rl = rateLimit(`chat:${session.userId}`, 30, 60_000);
    if (!rl.ok) {
      throw new AppError("RATE_LIMITED", `Too many messages — please wait ${rl.retryAfterSeconds}s and try again.`, 429);
    }

    const body = (await readJson(req)) as Record<string, unknown>;
    if (!body || typeof body !== "object") throw new AppError("INVALID_BODY", "Request body must be an object", 400);
    const messages = normalizeUiMessages(body.messages);
    if (messages.length === 0) throw new AppError("MESSAGES_REQUIRED", "messages[] with at least one user message is required", 400);
    if (messages[messages.length - 1].role !== "user") {
      throw new AppError("LAST_MESSAGE_NOT_USER", "The last message must be from the user", 400);
    }
    const conversationId =
      typeof body.conversationId === "string" && /^[A-Za-z0-9_-]{6,80}$/.test(body.conversationId)
        ? body.conversationId
        : newId("conv");
    const language = body.language === "hinglish" ? "hinglish" : "english";

    const { db } = await getDb();

    // Throttle live web chat separately from total provider budgets.
    const ledger = await getLedgerSummary(db);
    if (ledger.webTodayUsd >= ledger.webDailyCapUsd) {
      throw new AppError(
        "DAILY_BUDGET_REACHED",
        "Genie's daily live-chat budget for the demo is used up. Please try again tomorrow (UTC). The MCP server at /mcp is still unrestricted.",
        429,
      );
    }

    let selected: Awaited<ReturnType<typeof selectModel>>;
    try {
      selected = await selectModel(db, { allowFallback: true });
    } catch (err) {
      if (err instanceof BudgetExceededError) {
        throw new AppError("BUDGET_REACHED", `${err.message}`, 429);
      }
      if (err instanceof ModelUnavailableError) {
        throw new AppError("LLM_NOT_CONFIGURED", err.message, 503);
      }
      throw err;
    }

    // Genie uses literally the same MCP tools: an ephemeral bearer token for this
    // user and a real /mcp client session scoped to this request.
    const origin = new URL(req.url).origin;
    const mcpToken = await issueApiToken(db, session.userId, "chat-ephemeral");
    const mcp = await connectMcp(`${origin}/mcp`, mcpToken);

    try {
      const tools = (await buildAgentTools(mcp)) as ToolSet;
      const contextBlock = await buildAgentContext(db, session.userId);
      const modelMessages = await convertToModelMessages(messages, { tools });
      const startedAt = Date.now();

      const result = streamText({
        model: selected.resolved.model,
        system: `${SYSTEM_PROMPT}\n\n${contextBlock}\n\n${replyLanguageHint({ userText: lastUserText(messages), explicit: language })}`,
        messages: modelMessages,
        tools,
        stopWhen: stepCountIs(agentMaxSteps()),
        temperature: agentTemperature(),
        maxOutputTokens: agentMaxOutputTokens(),
        maxRetries: 1,
        providerOptions: selected.resolved.isDeepSeek ? DEEPSEEK_THINKING_DISABLED : OPENROUTER_REASONING_DISABLED,
        onEnd: async (event) => {
          try {
            const steps = event.steps ?? [];
            const toolCalls = steps.flatMap((s) => (s.toolCalls ?? []).map((c) => (c as { toolName?: string }).toolName ?? "tool"));
            const providerMetadata =
              (event as unknown as { providerMetadata?: unknown }).providerMetadata ?? steps.at(-1)?.providerMetadata;
            const usage = usageFromAiSdk(event.totalUsage, providerMetadata);
            const finishedAt = new Date();
            await recordAgentRun(db, {
              userId: session.userId,
              conversationId,
              provider: selected.resolved.provider,
              model: selected.resolved.modelId,
              kind: selected.usedFallback ? "fallback" : "web",
              toolCalls: toolCalls.length,
              usage,
              costUsd: estimateCostUsd(selected.resolved.modelId, usage, finishedAt),
              latencyMs: Date.now() - startedAt,
              now: finishedAt,
            });
          } catch (err) {
            console.error("[chat] failed to record agent run", err);
          } finally {
            await mcp.close();
          }
        },
      });

      return result.toUIMessageStreamResponse({
        headers: {
          "x-conversation-id": conversationId,
          "x-genie-model": selected.resolved.modelId,
          "x-genie-prompt-version": SYSTEM_PROMPT_VERSION,
          "x-genie-fallback": selected.usedFallback ? "1" : "0",
          "Cache-Control": "no-cache, no-transform",
        },
        onError: (error) => {
          console.error("[chat] stream error", error);
          return friendlyStreamError(error);
        },
      });
    } catch (err) {
      await mcp.close();
      throw err;
    }
  } catch (err) {
    if (err instanceof NextResponse) return err;
    return errorResponse(err);
  }
}

/** Small read-only status endpoint for the UI ("powered by" disclosure, budget state). */
export async function GET() {
  try {
    await requireWebSession();
    const { db } = await getDb();
    const ledger = await getLedgerSummary(db);
    const hasDeepSeek = Boolean(process.env.DEEPSEEK_API_KEY?.trim());
    const hasOpenRouter = Boolean(process.env.OPENROUTER_API_KEY?.trim());
    return NextResponse.json({
      configured: hasDeepSeek || hasOpenRouter,
      primary: hasDeepSeek ? "deepseek" : hasOpenRouter ? "openrouter" : null,
      model: hasDeepSeek ? "DeepSeek" : hasOpenRouter ? "OpenRouter" : null,
      budget: {
        webDailyRemainingUsd: Math.max(0, ledger.webDailyCapUsd - ledger.webTodayUsd),
        webDailyCapUsd: ledger.webDailyCapUsd,
        dailyLimitReached: ledger.webTodayUsd >= ledger.webDailyCapUsd,
      },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
