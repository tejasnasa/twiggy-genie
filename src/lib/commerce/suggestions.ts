import type { Database } from "@/lib/db/client";
import {
  BUCKET_LABEL,
  BUCKET_WINDOW,
  WEATHER_LABEL,
  getTimeBucket,
  getWeather,
  suggestThemes,
  type TimeBucket,
  type WeatherInfo,
} from "@/lib/domain/suggestions";
import { priceCart } from "@/lib/domain/pricing";
import { loadUserContext } from "./context";
import { searchRestaurants } from "./catalog";
import { cityLocation } from "./context";

export type SuggestionCard = {
  title: string;
  reason: string;
  restaurant_id: string;
  restaurant_name: string;
  dish_id: string;
  dish_ids: string[];
  price_paise: number;
  price: number;
  veg_type: string;
  eta_minutes: number;
  cuisine: string;
  source: "time" | "time+weather";
};

export type SuggestionsResult = {
  city: string;
  time_bucket: TimeBucket;
  time_window: string;
  weather: WeatherInfo | null;
  source: "time" | "time+weather";
  cards: SuggestionCard[];
  note: string;
};

/**
 * Time-of-day + weather suggestions grounded in the dataset and always filtered
 * through the same code-enforced diet/allergen/availability/budget lens as
 * search_restaurants. Never adds to cart or orders; cards are for display and
 * can be added via the normal add_to_cart flow.
 */
export async function getSuggestions(
  db: Database,
  userId: string,
  opts: { now?: Date; weather?: WeatherInfo | null; limit?: number } = {},
): Promise<SuggestionsResult> {
  const ctx = await loadUserContext(db, userId);
  const now = opts.now ?? new Date();
  const bucket = getTimeBucket(now);
  const limit = Math.min(Math.max(Math.trunc(opts.limit ?? 5), 1), 6);

  let weather: WeatherInfo | null;
  if (opts.weather !== undefined) {
    weather = opts.weather;
  } else {
    const coords = (await cityLocation(db, ctx.city)) ?? ctx.location;
    weather = await getWeather(ctx.city, coords);
  }

  const themes = suggestThemes(bucket, weather?.bucket ?? null);
  const cards: SuggestionCard[] = [];
  const usedRestaurants = new Set<string>();
  const usedDishes = new Set<string>();

  const weatherPart = weather ? `${capitalize(WEATHER_LABEL[weather.bucket])} ${weather.temperature_c}°C` : null;

  for (const pass of [0, 1]) {
    for (const theme of themes) {
      if (cards.length >= limit) break;
      if (pass === 0 && cards.length >= 3) break;
      const res = await searchRestaurants(db, userId, {
        query: theme.query,
        cuisine: theme.cuisine,
        limit: 3,
      });
      const candidates = res.results.filter((r) => r.orderable);
      for (const rest of candidates) {
        if (usedRestaurants.has(rest.restaurant_id)) continue;
        // Pick the cheapest compatible matched dish that fits the user's budget (incl. 5% tax).
        const dish = [...rest.matched_dishes]
          .filter((d) => Math.round(d.price_paise * 1.05) <= ctx.profile.budgetPaise)
          .sort((a, b) => a.price_paise - b.price_paise)[0];
        if (!dish || usedDishes.has(dish.dish_id)) continue;
        // Sanity check via the single pricing source (single dish + delivery, no assumptions in UI).
        const priced = priceCart({ items: [{ pricePaise: dish.price_paise, quantity: 1 }], deliveryFeePaise: rest.delivery_fee_paise });
        if (priced.totalPaise > ctx.profile.budgetPaise) continue;

        const reasonBits = [theme.reason, `${BUCKET_LABEL[bucket].toLowerCase()} (${BUCKET_WINDOW[bucket]})`];
        if (weatherPart) reasonBits.push(weatherPart.toLowerCase());
        cards.push({
          title: theme.label,
          reason: reasonBits.join(" · "),
          restaurant_id: rest.restaurant_id,
          restaurant_name: rest.name,
          dish_id: dish.dish_id,
          dish_ids: [dish.dish_id],
          price_paise: dish.price_paise,
          price: dish.price,
          veg_type: dish.veg_type,
          eta_minutes: dish.eta_minutes,
          cuisine: rest.cuisine,
          source: weather ? "time+weather" : "time",
        });
        usedRestaurants.add(rest.restaurant_id);
        usedDishes.add(dish.dish_id);
        break;
      }
    }
  }

  return {
    city: ctx.city,
    time_bucket: bucket,
    time_window: BUCKET_WINDOW[bucket],
    weather,
    source: weather ? "time+weather" : "time",
    cards,
    note:
      "Suggestions are already filtered for your diet, allergens, open restaurants and budget. They are never added or ordered automatically — add a dish with the normal add_to_cart flow and confirm via preview_order.",
  };
}

function capitalize(s: string): string {
  return s.length > 0 ? s[0].toUpperCase() + s.slice(1) : s;
}
