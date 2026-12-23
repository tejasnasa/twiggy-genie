import { NextResponse } from "next/server";
import type { ModelMessage, ToolSet } from "ai";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import { requireApiUser } from "@/lib/auth/http";
import { issueApiToken } from "@/lib/auth/service";
import { AppError, errorResponse, readJson } from "@/lib/errors";
import { buildAgentContext } from "@/lib/agent/context";
import { buildAgentTools, connectMcp } from "@/lib/agent/mcp";
import { SYSTEM_PROMPT, SYSTEM_PROMPT_VERSION, lastUserText, replyLanguageHint } from "@/lib/agent/prompt";
import { BudgetExceededError, ModelUnavailableError } from "@/lib/agent/budget";
import { runAgentText } from "@/lib/agent/model";
import { evalGuard } from "@/lib/evals/guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

const BodySchema = z.object({
  messages: z.array(z.record(z.string(), z.unknown())).min(1).max(80),
  intentId: z.number().int().min(1).max(100_000).nullable().optional(),
  conversationId: z.string().max(80).nullable().optional(),
  maxSteps: z.number().int().min(1).max(12).optional(),
});

/**
 * POST /api/eval/run (eval-only; 404 unless EVAL_MODE=1 + x-eval-secret)
 * Runs one non-streaming turn of the real Genie agent loop: same system prompt,
 * same server-built context, same MCP tools and same provider budget ledger as
 * the web chat. Bearer-authenticated as the eval user; returns tool traces and
 * response messages so the harness can script confirmation follow-ups.
 */
export async function POST(req: Request) {
  const denied = evalGuard(req);
  if (denied) return denied;
  try {
    const userId = await requireApiUser(req);
    const rawBody = await readJson(req);
    const parsed = BodySchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new AppError("INVALID_BODY", parsed.error.issues[0]?.message ?? "Invalid eval request body", 400);
    }
    const body = parsed.data;
    const { db } = await getDb();
    const origin = new URL(req.url).origin;
    const mcpToken = await issueApiToken(db, userId, "eval-ephemeral");
    const mcp = await connectMcp(`${origin}/mcp`, mcpToken);
    try {
      const tools = (await buildAgentTools(mcp)) as ToolSet;
      const contextBlock = await buildAgentContext(db, userId);
      const languageNote = replyLanguageHint({ userText: lastUserText(body.messages) });
      const result = await runAgentText({
        db,
        userId,
        conversationId: body.conversationId ?? `eval-${body.intentId ?? "x"}`,
        intentId: body.intentId ?? null,
        kind: "eval",
        system: `${SYSTEM_PROMPT}\n\n${contextBlock}\n\n${languageNote}`,
        messages: body.messages as unknown as ModelMessage[],
        tools,
        ...(body.maxSteps ? { maxSteps: body.maxSteps } : {}),
      });
      return NextResponse.json({
        system_prompt_version: SYSTEM_PROMPT_VERSION,
        ...result,
      });
    } finally {
      await mcp.close();
    }
  } catch (err) {
    if (err instanceof BudgetExceededError) {
      return NextResponse.json({ error: { code: "BUDGET_REACHED", message: err.message } }, { status: 429 });
    }
    if (err instanceof ModelUnavailableError) {
      return NextResponse.json({ error: { code: "LLM_NOT_CONFIGURED", message: err.message } }, { status: 503 });
    }
    return errorResponse(err);
  }
}
