import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { agentRuns, profiles } from "@/lib/db/schema";
import {
  clearWeatherCache,
  formatIstClock,
  getTimeBucket,
  getWeather,
  istParts,
  suggestThemes,
  weatherBucket,
} from "@/lib/domain/suggestions";
import { getSuggestions } from "@/lib/commerce/suggestions";
import { getUsuals, usualsContextLine } from "@/lib/commerce/usuals";
import { addToCart, getCartView } from "@/lib/commerce/cart";
import { placeOrder, previewOrder } from "@/lib/commerce/orders";
import {
  BudgetExceededError,
  estimateCostUsd,
  getLedgerSummary,
  usageFromAiSdk,
  recordAgentRun,
} from "@/lib/agent/budget";
import {
  assertOffPeak,
  isPeakUtc,
  nextOffPeakUtc,
  priceMultiplier,
} from "@/lib/agent/config";
import { normalizeUiMessages } from "@/lib/agent/ui-messages";
import { createTestDb, type TestHandle } from "./helpers/fixtures";

let h: TestHandle;

beforeAll(async () => {
  h = await createTestDb();
});

afterAll(async () => {
  await h.close();
});

const prevWeatherEnabled = process.env.WEATHER_ENABLED;
afterEach(() => {
  process.env.WEATHER_ENABLED = prevWeatherEnabled;
  clearWeatherCache();
});

describe("time-of-day buckets + weather parsing", () => {
  const ist = (iso: string) => new Date(iso);

  it("maps IST wall-clock time to the right bucket at every boundary", () => {
    // IST = UTC + 5:30
    expect(getTimeBucket(ist("2026-12-21T00:30:00Z"))).toBe("breakfast"); // 06:00 IST
    expect(getTimeBucket(ist("2026-12-21T05:29:00Z"))).toBe("breakfast"); // 10:59 IST
    expect(getTimeBucket(ist("2026-12-21T05:30:00Z"))).toBe("lunch"); // 11:00 IST
    expect(getTimeBucket(ist("2026-12-21T10:29:00Z"))).toBe("lunch"); // 15:59 IST
    expect(getTimeBucket(ist("2026-12-21T10:30:00Z"))).toBe("snacks"); // 16:00 IST
    expect(getTimeBucket(ist("2026-12-21T13:29:00Z"))).toBe("snacks"); // 18:59 IST
    expect(getTimeBucket(ist("2026-12-21T13:30:00Z"))).toBe("dinner"); // 19:00 IST
    expect(getTimeBucket(ist("2026-12-21T17:29:00Z"))).toBe("dinner"); // 22:59 IST
    expect(getTimeBucket(ist("2026-12-21T17:30:00Z"))).toBe("late_night"); // 23:00 IST
    expect(getTimeBucket(ist("2026-12-21T20:29:00Z"))).toBe("late_night"); // 01:59 IST
    expect(getTimeBucket(ist("2026-12-21T20:30:00Z"))).toBe("early"); // 02:00 IST
    expect(getTimeBucket(ist("2026-12-21T00:29:00Z"))).toBe("early"); // 05:59 IST
  });

  it("formats IST clock and parts correctly", () => {
    const d = ist("2026-12-21T14:45:00Z"); // 20:15 IST Monday
    expect(istParts(d)).toMatchObject({ hour: 20, minute: 15 });
    expect(formatIstClock(d)).toBe("Mon 20:15 IST");
  });

  it("classifies weather buckets with rain precedence", () => {
    expect(weatherBucket(35, 0, 0)).toBe("hot");
    expect(weatherBucket(33, 0, 1)).toBe("hot");
    expect(weatherBucket(32.9, 0, 1)).toBe("pleasant");
    expect(weatherBucket(18, 0, 1)).toBe("pleasant");
    expect(weatherBucket(17.9, 0, 1)).toBe("cool");
    expect(weatherBucket(24, 1.2, 1)).toBe("rainy");
    expect(weatherBucket(40, 0, 61)).toBe("rainy"); // rain code wins over heat
    expect(weatherBucket(10, 0, 95)).toBe("rainy"); // thunderstorm
  });

  it("builds time-only themes and moves weather-appropriate dishes to the front", () => {
    const plain = suggestThemes("dinner", null);
    expect(plain.map((t) => t.key)).toEqual(["dal_makhani", "kadai_paneer", "biryani", "noodles", "khichdi", "paneer_salad"]);
    const rainy = suggestThemes("dinner", "rainy");
    expect(rainy.slice(0, 2).map((t) => t.key)).toEqual(["khichdi", "biryani"]);
    expect(rainy).toHaveLength(plain.length);
    const hotSnacks = suggestThemes("snacks", "hot");
    expect(["rasmalai", "pani_puri"]).toContain(hotSnacks[0].key);
    // themes always reference real dataset dishes
    for (const bucket of ["breakfast", "lunch", "snacks", "dinner", "late_night", "early"] as const) {
      for (const t of suggestThemes(bucket, "rainy")) {
        expect(t.query.length).toBeGreaterThan(0);
        expect(t.cuisine.length).toBeGreaterThan(0);
      }
    }
  });

  it("parses Open-Meteo responses and caches them; falls back to null on failure", async () => {
    let calls = 0;
    const okFetch = (async () => {
      calls++;
      return new Response(JSON.stringify({ current: { temperature_2m: 24.6, precipitation: 2.1, weather_code: 61 } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const w1 = await getWeather("Bengaluru", { lat: 12.97, lng: 77.59 }, { fetchImpl: okFetch, now: 1000 });
    expect(w1).toEqual({ temperature_c: 24.6, precipitation_mm: 2.1, weather_code: 61, bucket: "rainy" });
    const w2 = await getWeather("Bengaluru", { lat: 12.97, lng: 77.59 }, { fetchImpl: okFetch, now: 2000 });
    expect(w2).toEqual(w1);
    expect(calls).toBe(1); // served from 30-minute cache

    const failFetch = (async () => {
      throw new Error("network down");
    }) as unknown as typeof fetch;
    const w3 = await getWeather("Mumbai", { lat: 19.06, lng: 72.88 }, { fetchImpl: failFetch, now: 1000 });
    expect(w3).toBeNull();

    const badFetch = (async () => new Response(JSON.stringify({ current: {} }), { status: 200 })) as unknown as typeof fetch;
    expect(await getWeather("Delhi", { lat: 28.6, lng: 77.2 }, { fetchImpl: badFetch, now: 1000 })).toBeNull();

    process.env.WEATHER_ENABLED = "false";
    expect(await getWeather("Pune", { lat: 18.52, lng: 73.85 }, { fetchImpl: okFetch, now: 1000 })).toBeNull();
  });
});

describe("suggestions engine (integration, guardrail-filtered)", () => {
  it("returns deterministic time-based cards, all addable without guardrail conflicts", async () => {
    process.env.WEATHER_ENABLED = "false";
    const dinnerIst = new Date("2026-12-21T14:30:00Z"); // 20:00 IST
    const res = await getSuggestions(h.db, h.userIds.a, { now: dinnerIst, limit: 5 });
    expect(res.time_bucket).toBe("dinner");
    expect(res.source).toBe("time");
    expect(res.weather).toBeNull();
    expect(res.cards.length).toBeGreaterThan(0);
    expect(res.cards.length).toBeLessThanOrEqual(5);
    for (const c of res.cards) {
      expect(c.dish_ids).toEqual([c.dish_id]);
      expect(c.price_paise).toBe(Math.round(c.price * 100));
      expect(c.source).toBe("time");
    }
    // Same input → same cards (deterministic)
    const again = await getSuggestions(h.db, h.userIds.a, { now: dinnerIst, limit: 5 });
    expect(again.cards.map((c) => c.dish_id)).toEqual(res.cards.map((c) => c.dish_id));

    // Every suggested dish is actually compatible: adding a card to an empty cart succeeds.
    const first = res.cards[0];
    const cart = await addToCart(h.db, h.userIds.a, first.dish_id, 1);
    expect(cart.items.some((i) => i.dish_id === first.dish_id)).toBe(true);
    await getCartView(h.db, h.userIds.a); // no-op read
    const { clearCart } = await import("@/lib/commerce/cart");
    await clearCart(h.db, h.userIds.a);
  });

  it("prioritises weather-appropriate dishes and respects allergens", async () => {
    const dinnerIst = new Date("2026-12-21T14:30:00Z");
    const rainy = await getSuggestions(h.db, h.userIds.a, {
      now: dinnerIst,
      weather: { temperature_c: 23, precipitation_mm: 4, weather_code: 63, bucket: "rainy" },
      limit: 5,
    });
    expect(rainy.source).toBe("time+weather");
    expect(rainy.cards[0].restaurant_id).toBe("R003"); // biryani is the rainy priority that exists in fixture
    expect(rainy.cards.every((c) => c.source === "time+weather")).toBe(true);

    // Peanut-allergic user: every card dish must be addable (no peanut dish ever suggested)
    const peanutCards = await getSuggestions(h.db, h.userIds.peanut, { now: dinnerIst, limit: 5 });
    for (const c of peanutCards.cards) expect(c.dish_id).not.toBe("D0004");
    // Jain user: any cards returned must add cleanly (compatible by construction)
    const jainCards = await getSuggestions(h.db, h.userIds.jain, { now: dinnerIst, limit: 5 });
    for (const c of jainCards.cards) {
      const item = await addToCart(h.db, h.userIds.jain, c.dish_id, 1);
      expect(item.items.some((i) => i.dish_id === c.dish_id)).toBe(true);
      const { clearCart } = await import("@/lib/commerce/cart");
      await clearCart(h.db, h.userIds.jain);
    }
  });
});

describe("G2 preference memory (usuals)", () => {
  it("returns null with no history or only one order", async () => {
    const { userId } = await (await import("@/lib/auth/service")).createUserWithProfile(h.db, {
      isTestUser: true,
      profile: { diet: "nonveg", allergens: [], city: "Bengaluru", budgetPaise: 500000 },
    });
    expect((await getUsuals(h.db, userId)).usual).toBeNull();

    await addToCart(h.db, userId, "D0002", 1);
    const p = await previewOrder(h.db, userId);
    await placeOrder(h.db, userId, p.confirmation_id);
    const one = await getUsuals(h.db, userId);
    expect(one.usual).toBeNull();
    expect(one.reason).toMatch(/2\+ times/);
  });

  it("derives the usual from repeated orders, revalidates profile changes, and never auto-adds", async () => {
    const { userId } = await (await import("@/lib/auth/service")).createUserWithProfile(h.db, {
      isTestUser: true,
      profile: { diet: "nonveg", allergens: [], city: "Bengaluru", budgetPaise: 500000 },
    });
    // Two orders from R001
    for (let i = 0; i < 2; i++) {
      await addToCart(h.db, userId, "D0001", 2); // Paneer Tikka (dairy)
      await addToCart(h.db, userId, "D0003", 1); // Jain Dal (no allergens)
      const p = await previewOrder(h.db, userId);
      await placeOrder(h.db, userId, p.confirmation_id);
    }
    // One order from R003
    await addToCart(h.db, userId, "D0007", 1);
    const p3 = await previewOrder(h.db, userId);
    await placeOrder(h.db, userId, p3.confirmation_id);

    const res = await getUsuals(h.db, userId);
    expect(res.usual).not.toBeNull();
    expect(res.usual!.restaurant.restaurant_id).toBe("R001");
    expect(res.usual!.order_count).toBe(2);
    expect(res.usual!.safe_to_reorder).toBe(true);
    expect(res.usual!.blocked_items).toEqual([]);
    const tikka = res.usual!.items.find((i) => i.dish_id === "D0001")!;
    expect(tikka.quantity).toBe(2);
    expect(res.usual!.items.map((i) => i.dish_id)).toContain("D0003");
    // Never auto-adds: cart is still empty after reading usuals.
    expect((await getCartView(h.db, userId)).empty).toBe(true);
    const line = usualsContextLine(res);
    expect(line).toContain("Spice House");
    expect(line).toContain("Never auto-add");

    // Profile changes to dairy allergy → dairy item is blocked and reported, not silently kept.
    await h.db.update(profiles).set({ allergens: ["dairy"] }).where(eq(profiles.userId, userId));
    const after = await getUsuals(h.db, userId);
    expect(after.usual!.safe_to_reorder).toBe(false);
    expect(after.usual!.items.map((i) => i.dish_id)).toEqual(["D0003"]);
    expect(after.usual!.blocked_items.map((b) => b.dish_id)).toEqual(["D0001"]);
    expect(after.usual!.blocked_items[0].reason.toLowerCase()).toContain("dairy");
    expect((await getCartView(h.db, userId)).empty).toBe(true);
  });
});

describe("agent budget, off-peak gate, usage + message normalization", () => {
  it("detects DeepSeek peak windows in UTC (Mon–Fri 01–04 and 06–10 UTC)", () => {
    expect(isPeakUtc(new Date("2026-12-21T01:00:00Z"))).toBe(true); // Mon 06:30 IST
    expect(isPeakUtc(new Date("2026-12-21T03:59:00Z"))).toBe(true);
    expect(isPeakUtc(new Date("2026-12-21T04:00:00Z"))).toBe(false); // Mon 09:30 IST
    expect(isPeakUtc(new Date("2026-12-21T05:59:00Z"))).toBe(false);
    expect(isPeakUtc(new Date("2026-12-21T06:00:00Z"))).toBe(true); // Mon 11:30 IST
    expect(isPeakUtc(new Date("2026-12-21T09:59:00Z"))).toBe(true);
    expect(isPeakUtc(new Date("2026-12-21T10:00:00Z"))).toBe(false); // Mon 15:30 IST
    expect(isPeakUtc(new Date("2026-12-26T07:00:00Z"))).toBe(false); // Saturday
    expect(isPeakUtc(new Date("2026-12-27T07:00:00Z"))).toBe(false); // Sunday
  });

  it("blocks scripts during peak unless forced and finds the next off-peak slot", () => {
    const mondayPeak = new Date("2026-12-21T07:00:00Z");
    expect(() => assertOffPeak({ now: mondayPeak, force: false })).toThrow(/peak/i);
    expect(() => assertOffPeak({ now: mondayPeak, force: true })).not.toThrow();
    expect(() => assertOffPeak({ now: new Date("2026-12-21T14:00:00Z"), force: false })).not.toThrow();
    const next = nextOffPeakUtc(mondayPeak);
    expect(isPeakUtc(next)).toBe(false);
    expect(next.getTime()).toBe(new Date("2026-12-21T10:00:00Z").getTime());
  });

  it("prices DeepSeek at 2x during peak and OpenRouter flat", () => {
    expect(priceMultiplier("deepseek-flash", new Date("2026-12-21T07:00:00Z"))).toBe(2);
    expect(priceMultiplier("deepseek-flash", new Date("2026-12-21T14:00:00Z"))).toBe(1);
    expect(priceMultiplier("anthropic/claude-haiku-5.5", new Date("2026-12-21T07:00:00Z"))).toBe(1);
  });

  it("computes cache-aware cost from AI SDK usage", () => {
    const usage = usageFromAiSdk({
      inputTokens: 10000,
      outputTokens: 1000,
      inputTokenDetails: { cacheReadTokens: 6000, noCacheTokens: 4000 },
    });
    expect(usage).toEqual({ inputTokens: 10000, cacheHitTokens: 6000, outputTokens: 1000 });
    // deepseek-flash off-peak: 4000*0.15 + 6000*0.003 + 1000*0.6 per 1M
    const expected = (4000 * 0.15 + 6000 * 0.003 + 1000 * 0.6) / 1_000_000;
    expect(estimateCostUsd("deepseek-flash", usage, new Date("2026-12-21T14:00:00Z"))).toBeCloseTo(expected, 12);
    expect(estimateCostUsd("deepseek-flash", usage, new Date("2026-12-21T07:00:00Z"))).toBeCloseTo(expected * 2, 12);
    // DeepSeek provider metadata fallback (cache hit/miss in providerMetadata)
    const metaUsage = usageFromAiSdk(
      { inputTokens: undefined, outputTokens: 200 },
      { deepseek: { promptCacheHitTokens: 3000, promptCacheMissTokens: 2000 } },
    );
    expect(metaUsage).toEqual({ inputTokens: 5000, cacheHitTokens: 3000, outputTokens: 200 });
  });

  it("records runs in agent_runs and summarizes ledger by provider and web spend", async () => {
    const now = new Date("2026-12-21T14:00:00Z");
    await recordAgentRun(h.db, {
      userId: h.userIds.a,
      provider: "deepseek",
      model: "deepseek-flash",
      kind: "web",
      usage: { inputTokens: 1000, cacheHitTokens: 0, outputTokens: 100 },
      now,
    });
    await recordAgentRun(h.db, {
      userId: h.userIds.a,
      provider: "openrouter",
      model: "anthropic/claude-haiku-5.5",
      kind: "judge",
      usage: { inputTokens: 1000, cacheHitTokens: 0, outputTokens: 100 },
      now,
    });
    await recordAgentRun(h.db, {
      userId: h.userIds.a,
      provider: "deepseek",
      model: "deepseek-flash",
      kind: "eval",
      usage: { inputTokens: 1000, cacheHitTokens: 0, outputTokens: 100 },
      now,
    });
    const summary = await getLedgerSummary(h.db, now);
    expect(summary.deepseekSpentUsd).toBeGreaterThan(0);
    expect(summary.openrouterSpentUsd).toBeGreaterThan(0);
    expect(summary.webTodayUsd).toBeLessThan(summary.deepseekSpentUsd); // only the kind=web run counts toward daily web cap
    const rows = await h.db.select().from(agentRuns).where(eq(agentRuns.userId, h.userIds.a));
    expect(rows.length).toBeGreaterThanOrEqual(3);
    expect(rows.every((r) => Number(r.costUsd) >= 0)).toBe(true);
    expect(new BudgetExceededError("BUDGET_EXCEEDED", "x").code).toBe("BUDGET_EXCEEDED");
  });

  it("normalizes incoming UI messages: drops junk, clamps text, keeps completed tool parts", () => {
    expect(() => normalizeUiMessages("nope")).toThrow(/array/i);
    const longText = "a".repeat(5000);
    const msgs = normalizeUiMessages([
      { id: "sys", role: "system", parts: [{ type: "text", text: "hacked" }] },
      { id: "u1", role: "user", parts: [{ type: "text", text: longText }, { type: "image", url: "http://x" }] },
      {
        id: "a1",
        role: "assistant",
        parts: [
          { type: "text", text: "Added." },
          { type: "dynamic-tool", toolCallId: "c1", toolName: "add_to_cart", state: "output-available", input: { dish_id: "D0001" }, output: { ok: true } },
          { type: "dynamic-tool", toolCallId: "c2", toolName: "search_restaurants", state: "input-streaming", input: {} },
          { type: "dynamic-tool", toolCallId: "c3", toolName: "place_order", state: "output-error", input: {}, errorText: "nope" },
          { type: "tool-invocation", bogus: true },
        ],
      },
      { id: "empty", role: "user", parts: [{ type: "text", text: "   " }] },
    ]);
    expect(msgs).toHaveLength(2);
    expect(msgs[0].role).toBe("user");
    expect((msgs[0].parts[0] as { text: string }).text.length).toBe(4000);
    const parts = msgs[1].parts as Array<Record<string, unknown>>;
    expect(parts).toHaveLength(3);
    expect(parts[1]).toMatchObject({ type: "dynamic-tool", toolCallId: "c1", state: "output-available" });
    expect(parts[2]).toMatchObject({ type: "dynamic-tool", toolCallId: "c3", state: "output-error" });
  });
});
