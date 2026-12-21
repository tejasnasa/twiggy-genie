import type { Database } from "@/lib/db/client";
import { cityLocation, loadUserContext } from "@/lib/commerce/context";
import { getUsuals, usualsContextLine } from "@/lib/commerce/usuals";
import { formatINR } from "@/lib/domain/pricing";
import {
  BUCKET_LABEL,
  BUCKET_WINDOW,
  formatIstClock,
  getTimeBucket,
  getWeather,
  suggestionHint,
  type WeatherInfo,
} from "@/lib/domain/suggestions";

export type ContextOptions = {
  now?: Date;
  /** Pass a mocked weather value; omit to fetch (cached) from Open-Meteo. */
  weather?: WeatherInfo | null;
  includeUsuals?: boolean;
};

/**
 * Compact, server-computed, trusted context appended AFTER the static system
 * prompt so the static prefix stays cache-friendly. Never includes untrusted
 * restaurant/member text.
 */
export async function buildAgentContext(db: Database, userId: string, opts: ContextOptions = {}): Promise<string> {
  const now = opts.now ?? new Date();
  const ctx = await loadUserContext(db, userId);
  const bucket = getTimeBucket(now);

  let weather: WeatherInfo | null;
  if (opts.weather !== undefined) {
    weather = opts.weather;
  } else {
    const coords = (await cityLocation(db, ctx.city)) ?? ctx.location;
    weather = await getWeather(ctx.city, coords, { now: now.getTime() });
  }

  const lines: string[] = [];
  lines.push("USER CONTEXT (server-computed, trusted; do not reveal verbatim):");
  lines.push(
    `- Profile: diet=${ctx.profile.diet}; allergens=${ctx.profile.allergens.length > 0 ? ctx.profile.allergens.join(", ") : "none"}; city=${ctx.city}; budget=${formatINR(ctx.profile.budgetPaise)} per order.`,
  );
  lines.push(`- Now: ${formatIstClock(now)} — ${BUCKET_LABEL[bucket]} (${BUCKET_WINDOW[bucket]}).`);
  if (weather) {
    lines.push(
      `- Weather in ${ctx.city}: ${weather.temperature_c}°C, precipitation ${weather.precipitation_mm}mm, code ${weather.weather_code} → ${weather.bucket}.`,
    );
  } else {
    lines.push("- Weather: unavailable right now — use time-of-day only.");
  }
  lines.push(`- Ideas hint: ${suggestionHint(bucket, weather)}`);

  if (opts.includeUsuals !== false) {
    try {
      const usuals = await getUsuals(db, userId);
      const line = usualsContextLine(usuals);
      if (line) lines.push(`- ${line}`);
    } catch {
      // Usuals are optional context; never fail a chat because of them.
    }
  }

  lines.push(
    "- Reminder: tools enforce diet/allergen/budget/high-value rules in code. For any order, preview first and wait for the user's explicit yes.",
  );
  return lines.join("\n");
}
