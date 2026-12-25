export type ProviderId = "deepseek" | "openrouter";
export type PriceEntry = { inputMiss: number; inputHit: number; output: number };

/** USD per 1M tokens, DeepSeek off-peak rates (peak = 2x, see priceMultiplier). */
export const DEFAULT_PRICE_TABLE: Record<string, PriceEntry> = {
  "deepseek-flash": { inputMiss: 0.15, inputHit: 0.003, output: 0.6 },
  "deepseek-v4-flash": { inputMiss: 0.15, inputHit: 0.003, output: 0.6 },
  "deepseek-v4-pro": { inputMiss: 0.6, inputHit: 0.012, output: 2.4 },
  "deepseek/deepseek-v4.1-flash": { inputMiss: 0.13, inputHit: 0.02, output: 0.59 },
  "anthropic/claude-haiku-5.5": { inputMiss: 0.1, inputHit: 0.1, output: 0.5 },
  "anthropic/claude-haiku-5.5:batch": { inputMiss: 0.05, inputHit: 0.05, output: 0.25 },
  default: { inputMiss: 0.5, inputHit: 0.1, output: 1.5 },
};

export function numEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

export function getPrimaryModelId(): string {
  return process.env.DEEPSEEK_MODEL?.trim() || "deepseek-flash";
}

export function getFallbackModelId(): string {
  return process.env.FALLBACK_MODEL?.trim() || "deepseek/deepseek-v4.1-flash";
}

export function getJudgeModelId(): string {
  return process.env.JUDGE_MODEL?.trim() || "anthropic/claude-haiku-5.5";
}

/** Direct DeepSeek model ids have no "/" (e.g. deepseek-flash); OpenRouter slugs contain "/". */
export function providerForModel(modelId: string): ProviderId {
  return modelId.includes("/") ? "openrouter" : "deepseek";
}

export function priceTable(): Record<string, PriceEntry> {
  const base: Record<string, PriceEntry> = { ...DEFAULT_PRICE_TABLE };
  const raw = process.env.PRICE_TABLE_JSON;
  if (raw && raw.trim()) {
    try {
      const overrides = JSON.parse(raw) as Record<string, Partial<PriceEntry>>;
      for (const [k, v] of Object.entries(overrides)) {
        if (v && typeof v === "object") {
          const def = base[k] ?? base.default;
          base[k] = {
            inputMiss: Number.isFinite(v.inputMiss) ? Number(v.inputMiss) : def.inputMiss,
            inputHit: Number.isFinite(v.inputHit) ? Number(v.inputHit) : def.inputHit,
            output: Number.isFinite(v.output) ? Number(v.output) : def.output,
          };
        }
      }
    } catch {
      // ignore malformed override JSON; keep defaults
    }
  }
  return base;
}

export function priceForModel(modelId: string): PriceEntry {
  const table = priceTable();
  return table[modelId] ?? table.default;
}

export function budgetCapUsd(provider: ProviderId): number {
  return provider === "deepseek" ? numEnv("DEEPSEEK_BUDGET_USD", 4.5) : numEnv("OPENROUTER_BUDGET_USD", 0.85);
}

export function webChatDailyCapUsd(): number {
  // Keep the public demo usable for several conversations per day: even if an
  // older deployment pins a tiny value, never go below $0.25/day. The global
  // provider budgets in budgetCapUsd() remain the hard ceiling.
  return Math.max(0.25, numEnv("WEB_CHAT_DAILY_USD", 0.5));
}

export function agentMaxSteps(): number {
  return Math.max(1, Math.trunc(numEnv("AGENT_MAX_STEPS", 8)));
}

export function agentMaxOutputTokens(): number {
  return Math.max(64, Math.trunc(numEnv("AGENT_MAX_OUTPUT_TOKENS", 450)));
}

export function agentTemperature(): number {
  return numEnv("AGENT_TEMPERATURE", 0.1);
}

// ---------------------------------------------------------------------------
// Off-peak gate: DeepSeek peak = Mon–Fri 01:00–04:00 and 06:00–10:00 UTC
// (= 06:30–09:30 and 11:30–15:30 IST). Everything else is off-peak (half price).
// ---------------------------------------------------------------------------

export function isPeakUtc(now: Date = new Date()): boolean {
  const day = now.getUTCDay(); // 0 Sun .. 6 Sat
  if (day === 0 || day === 6) return false;
  const minutes = now.getUTCHours() * 60 + now.getUTCMinutes();
  return (minutes >= 60 && minutes < 240) || (minutes >= 360 && minutes < 600);
}

/** Describe a UTC instant in IST (for user-facing messages). */
export function formatIst(now: Date = new Date()): string {
  const shifted = new Date(now.getTime() + 330 * 60_000);
  const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const hh = String(shifted.getUTCHours()).padStart(2, "0");
  const mm = String(shifted.getUTCMinutes()).padStart(2, "0");
  return `${days[shifted.getUTCDay()]} ${hh}:${mm} IST`;
}

/** DeepSeek costs double during peak hours; OpenRouter prices are flat. */
export function priceMultiplier(modelId: string, now: Date = new Date()): number {
  if (providerForModel(modelId) === "openrouter") return 1;
  return isPeakUtc(now) ? 2 : 1;
}

export function nextOffPeakUtc(now: Date = new Date()): Date {
  const d = new Date(now.getTime());
  d.setUTCSeconds(0, 0);
  for (let i = 0; i < 60 * 24 * 4; i++) {
    const minute = d.getUTCMinutes();
    if (minute % 5 === 0 && !isPeakUtc(d)) return new Date(d.getTime());
    d.setUTCMinutes(d.getUTCMinutes() + 1);
  }
  return new Date(now.getTime() + 60_000);
}

export class OffPeakError extends Error {
  code = "PEAK_HOURS";
  nowIso: string;
  nextOffPeakIso: string;
  constructor(now: Date) {
    super(
      `Refusing to call DeepSeek during peak hours (${formatIst(now)}). Peak is Mon–Fri 06:30–09:30 and 11:30–15:30 IST. ` +
        `Wait until ${formatIst(nextOffPeakUtc(now))} or set FORCE_PEAK=1 to override.`,
    );
    this.name = "OffPeakError";
    this.nowIso = now.toISOString();
    this.nextOffPeakIso = nextOffPeakUtc(now).toISOString();
  }
}

/** Gate for eval/dev/probe scripts: refuse to spend DeepSeek money during peak hours. */
export function assertOffPeak(opts: { now?: Date; force?: boolean; label?: string } = {}): void {
  const now = opts.now ?? new Date();
  const force = opts.force ?? process.env.FORCE_PEAK === "1";
  if (force || !isPeakUtc(now)) return;
  throw new OffPeakError(now);
}
