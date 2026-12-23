import "./env";
import { generateText, jsonSchema, stepCountIs, tool } from "ai";
import { openDb } from "../src/lib/db/client";
import {
  DEEPSEEK_THINKING_DISABLED,
  OPENROUTER_REASONING_DISABLED,
  resolveModel,
} from "../src/lib/agent/model";
import {
  estimateCostUsd,
  getLedgerSummary,
  recordAgentRun,
  usageFromAiSdk,
} from "../src/lib/agent/budget";
import {
  assertOffPeak,
  formatIst,
  getFallbackModelId,
  getPrimaryModelId,
} from "../src/lib/agent/config";

/**
 * Day-21 style provider probe: verifies in ONE tiny request each that
 *  - DeepSeek `deepseek-flash` accepts thinking: { type: "disabled" }
 *  - temperature is honoured, tool calling works with thinking disabled
 *  - no reasoning tokens are billed
 *  - fallback OpenRouter model responds (if key present)
 * Refuses to run during DeepSeek peak hours unless FORCE_PEAK=1.
 */
async function main() {
  const now = new Date();
  console.log(`Provider probe at ${now.toISOString()} (${formatIst(now)})`);
  try {
    assertOffPeak({ now });
    console.log("  off-peak gate: OK");
  } catch (err) {
    console.error(`  off-peak gate: ${err instanceof Error ? err.message : err}`);
    process.exit(2);
  }

  const handle = await openDb();
  const { db } = handle;
  const ledger = await getLedgerSummary(db);
  console.log(
    `  ledger: deepseek=$${ledger.deepseekSpentUsd.toFixed(4)}/$${ledger.deepseekCapUsd} openrouter=$${ledger.openrouterSpentUsd.toFixed(4)}/$${ledger.openrouterCapUsd}`,
  );

  let failures = 0;

  // ── Primary: DeepSeek direct ──────────────────────────────────────────────
  const primaryId = getPrimaryModelId();
  if (!process.env.DEEPSEEK_API_KEY?.trim()) {
    console.log(`  [skip] primary ${primaryId}: DEEPSEEK_API_KEY not set`);
  } else {
    const resolved = resolveModel(primaryId);
    const pingTool = tool({
      description: "Ping the server with a number and get it echoed back. Use this when asked to ping.",
      inputSchema: jsonSchema({
        type: "object",
        properties: { value: { type: "number", description: "Number to echo" } },
        required: ["value"],
        additionalProperties: false,
      }),
      execute: async (input: unknown) => ({ pong: (input as { value?: number }).value ?? null }),
    });
    const started = Date.now();
    try {
      const result = await generateText({
        model: resolved.model,
        system: "You are a minimal probe. Always call the ping tool when asked to ping. Answer in one short sentence.",
        prompt: "Ping with value 42, then say PROBE_OK.",
        tools: { ping: pingTool },
        stopWhen: stepCountIs(3),
        temperature: 0.1,
        maxOutputTokens: 128,
        maxRetries: 0,
        ...(resolved.isDeepSeek ? { providerOptions: DEEPSEEK_THINKING_DISABLED } : {}),
      });
      const latencyMs = Date.now() - started;
      const steps = result.steps ?? [];
      const providerMetadata = (result as unknown as { providerMetadata?: unknown }).providerMetadata ?? steps.at(-1)?.providerMetadata;
      const usage = usageFromAiSdk((result as unknown as { totalUsage?: unknown }).totalUsage ?? result.usage, providerMetadata);
      const costUsd = estimateCostUsd(primaryId, usage, new Date());
      const toolNames = steps.flatMap((s) => (s.toolCalls ?? []).map((c) => (c as { toolName?: string }).toolName ?? "tool"));
      const reasoningTokens =
        Number((result as unknown as { totalUsage?: { outputTokenDetails?: { reasoningTokens?: number } } }).totalUsage?.outputTokenDetails?.reasoningTokens ?? 0) || 0;

      await recordAgentRun(db, {
        userId: null,
        provider: resolved.provider,
        model: primaryId,
        kind: "probe",
        toolCalls: toolNames.length,
        usage,
        costUsd,
        latencyMs,
      });

      const text = result.text.trim();
      const checks = {
        textReturned: text.length > 0,
        toolCalled: toolNames.includes("ping"),
        toolResultSeen: JSON.stringify(result.steps ?? []).includes('"pong":42') || JSON.stringify(result.steps ?? []).includes('"pong": 42'),
        noReasoningTokens: reasoningTokens === 0,
        fastEnough: latencyMs < 15000,
      };
      console.log(`  primary ${primaryId}: ${JSON.stringify(checks)}`);
      console.log(
        `    latency=${latencyMs}ms steps=${steps.length} toolCalls=[${toolNames.join(", ")}] usage=${JSON.stringify(usage)} reasoningTokens=${reasoningTokens} cost=$${costUsd.toFixed(6)}`,
      );
      console.log(`    text: ${text.slice(0, 160)}`);
      console.log(`    providerMetadata keys: ${Object.keys((providerMetadata as Record<string, unknown>) ?? {}).join(", ") || "(none)"}`);
      const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([k]) => k);
      if (failed.length > 0) {
        failures++;
        console.error(`    FAILED checks: ${failed.join(", ")}`);
        console.error("    If noReasoningTokens failed, thinking is not disabled: try providerOptions reasoningEffort:'low' or inspect raw providerMetadata.");
      } else {
        console.log("    PASS: thinking disabled, temperature accepted, tool calling works.");
      }
    } catch (err) {
      failures++;
      console.error(`  primary ${primaryId}: FAILED — ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // ── Fallback: OpenRouter ──────────────────────────────────────────────────
  const fallbackId = getFallbackModelId();
  if (!process.env.OPENROUTER_API_KEY?.trim()) {
    console.log(`  [skip] fallback ${fallbackId}: OPENROUTER_API_KEY not set`);
  } else {
    try {
      const resolved = resolveModel(fallbackId);
      const started = Date.now();
      const result = await generateText({
        model: resolved.model,
        prompt: "Reply with exactly: FALLBACK_OK",
        temperature: 0,
        maxOutputTokens: 16,
        maxRetries: 0,
        providerOptions: OPENROUTER_REASONING_DISABLED,
      });
      const latencyMs = Date.now() - started;
      const usage = usageFromAiSdk((result as unknown as { totalUsage?: unknown }).totalUsage ?? result.usage, (result as unknown as { providerMetadata?: unknown }).providerMetadata);
      const costUsd = estimateCostUsd(fallbackId, usage, new Date());
      await recordAgentRun(db, {
        userId: null,
        provider: resolved.provider,
        model: fallbackId,
        kind: "probe",
        toolCalls: 0,
        usage,
        costUsd,
        latencyMs,
      });
      const text = result.text.trim();
      console.log(`  fallback ${fallbackId}: latency=${latencyMs}ms usage=${JSON.stringify(usage)} cost=$${costUsd.toFixed(6)} text="${text.slice(0, 80)}"`);
      if (!/FALLBACK_OK/i.test(text)) {
        failures++;
        console.error("    FAILED: fallback model did not reply FALLBACK_OK");
      } else {
        console.log("    PASS: fallback model responds.");
      }
    } catch (err) {
      failures++;
      console.error(`  fallback ${fallbackId}: FAILED — ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const after = await getLedgerSummary(db);
  console.log(
    `  ledger after: deepseek=$${after.deepseekSpentUsd.toFixed(4)} openrouter=$${after.openrouterSpentUsd.toFixed(4)}`,
  );
  await handle.close();
  process.exit(failures > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
