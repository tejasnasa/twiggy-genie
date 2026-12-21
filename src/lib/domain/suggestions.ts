/**
 * Time-of-day + weather suggestion engine (pure logic + tiny Open-Meteo client).
 * Mapping is grounded in dishes that actually exist in the Twiggy dataset.
 */

export type TimeBucket = "breakfast" | "lunch" | "snacks" | "dinner" | "late_night" | "early";
export type WeatherBucket = "hot" | "pleasant" | "cool" | "rainy";

export type IstParts = { hour: number; minute: number; weekday: number; minutesOfDay: number };

/** Convert an instant to IST wall-clock parts (IST = UTC+05:30, no DST). */
export function istParts(now: Date = new Date()): IstParts {
  const shifted = new Date(now.getTime() + 330 * 60_000);
  const hour = shifted.getUTCHours();
  const minute = shifted.getUTCMinutes();
  return { hour, minute, weekday: shifted.getUTCDay(), minutesOfDay: hour * 60 + minute };
}

/** breakfast 06–11, lunch 11–16, snacks 16–19, dinner 19–23, late-night 23–02, early 02–06 (IST). */
export function getTimeBucket(now: Date = new Date()): TimeBucket {
  const { hour } = istParts(now);
  if (hour >= 6 && hour < 11) return "breakfast";
  if (hour >= 11 && hour < 16) return "lunch";
  if (hour >= 16 && hour < 19) return "snacks";
  if (hour >= 19 && hour < 23) return "dinner";
  if (hour >= 23 || hour < 2) return "late_night";
  return "early";
}

export const BUCKET_LABEL: Record<TimeBucket, string> = {
  breakfast: "Breakfast",
  lunch: "Lunch",
  snacks: "Snacks",
  dinner: "Dinner",
  late_night: "Late-night",
  early: "Early-morning",
};

export const BUCKET_WINDOW: Record<TimeBucket, string> = {
  breakfast: "06:00–11:00 IST",
  lunch: "11:00–16:00 IST",
  snacks: "16:00–19:00 IST",
  dinner: "19:00–23:00 IST",
  late_night: "23:00–02:00 IST",
  early: "02:00–06:00 IST",
};

/** Format current IST time compactly, e.g. "Mon 20:15 IST". */
export function formatIstClock(now: Date = new Date()): string {
  const shifted = new Date(now.getTime() + 330 * 60_000);
  const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const hh = String(shifted.getUTCHours()).padStart(2, "0");
  const mm = String(shifted.getUTCMinutes()).padStart(2, "0");
  return `${days[shifted.getUTCDay()]} ${hh}:${mm} IST`;
}

export type WeatherInfo = {
  temperature_c: number;
  precipitation_mm: number;
  weather_code: number;
  bucket: WeatherBucket;
};

const RAIN_CODES = new Set<number>([
  51, 53, 55, 56, 57, // drizzle / freezing drizzle
  61, 63, 65, 66, 67, // rain / freezing rain
  71, 73, 75, 77, // snow
  80, 81, 82, // rain showers
  85, 86, // snow showers
  95, 96, 99, // thunderstorm
]);

export function weatherBucket(temperatureC: number, precipitationMm: number, weatherCode: number): WeatherBucket {
  if (precipitationMm > 0.2 || RAIN_CODES.has(weatherCode)) return "rainy";
  if (temperatureC >= 33) return "hot";
  if (temperatureC < 18) return "cool";
  return "pleasant";
}

export const WEATHER_LABEL: Record<WeatherBucket, string> = {
  hot: "hot",
  pleasant: "pleasant",
  cool: "cool",
  rainy: "rainy",
};

export type WeatherCoords = { lat: number; lng: number };

type CacheEntry = { expiresAt: number; value: WeatherInfo | null };
const weatherCache = new Map<string, CacheEntry>();
const WEATHER_TTL_MS = 30 * 60_000;
const WEATHER_FAIL_TTL_MS = 5 * 60_000;

export function clearWeatherCache(): void {
  weatherCache.clear();
}

/**
 * Open-Meteo current weather (free, no API key). 800 ms timeout, 30-minute
 * in-memory cache. Returns null on any failure — callers fall back to time-only.
 */
export async function getWeather(
  city: string,
  coords: WeatherCoords,
  opts: { now?: number; fetchImpl?: typeof fetch; timeoutMs?: number; cache?: boolean } = {},
): Promise<WeatherInfo | null> {
  if (process.env.WEATHER_ENABLED === "false") return null;
  const nowMs = opts.now ?? Date.now();
  const cacheKey = city.toLowerCase();
  if (opts.cache !== false) {
    const hit = weatherCache.get(cacheKey);
    if (hit && hit.expiresAt > nowMs) return hit.value;
  }

  const fetchImpl = opts.fetchImpl ?? fetch;
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${coords.lat}&longitude=${coords.lng}` +
    `&current=temperature_2m,precipitation,weather_code&timezone=Asia%2FKolkata`;

  let value: WeatherInfo | null = null;
  try {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(opts.timeoutMs ?? 800) });
    if (!res.ok) throw new Error(`open-meteo ${res.status}`);
    const body = (await res.json()) as {
      current?: { temperature_2m?: unknown; precipitation?: unknown; weather_code?: unknown };
    };
    const temp = Number(body?.current?.temperature_2m);
    const precip = Number(body?.current?.precipitation ?? 0);
    const code = Number(body?.current?.weather_code ?? 0);
    if (!Number.isFinite(temp) || !Number.isFinite(precip) || !Number.isFinite(code)) {
      throw new Error("open-meteo malformed response");
    }
    value = {
      temperature_c: Math.round(temp * 10) / 10,
      precipitation_mm: precip,
      weather_code: code,
      bucket: weatherBucket(temp, precip, code),
    };
  } catch {
    value = null;
  }

  weatherCache.set(cacheKey, {
    value,
    expiresAt: nowMs + (value ? WEATHER_TTL_MS : WEATHER_FAIL_TTL_MS),
  });
  return value;
}

// ---------------------------------------------------------------------------
// Theme catalogue grounded in the dataset's actual dishes
// ---------------------------------------------------------------------------

export type SuggestionTheme = {
  key: string;
  label: string;
  cuisine: string;
  /** Search keyword that must appear in the dish name. */
  query: string;
  reason: string;
};

export const THEMES: Record<string, SuggestionTheme> = {
  idli: { key: "idli", label: "Idli Sambar", cuisine: "South Indian", query: "idli", reason: "soft idlis with sambar" },
  dosa: { key: "dosa", label: "Masala Dosa", cuisine: "South Indian", query: "dosa", reason: "crisp dosa with potato masala" },
  upma: { key: "upma", label: "Rava Upma", cuisine: "South Indian", query: "upma", reason: "warm, light upma" },
  vada: { key: "vada", label: "Medu Vada", cuisine: "South Indian", query: "vada", reason: "crisp medu vada" },
  paratha: { key: "paratha", label: "Aloo Paratha", cuisine: "North Indian", query: "paratha", reason: "hot stuffed paratha" },
  chole_bhature: { key: "chole_bhature", label: "Chole Bhature", cuisine: "North Indian", query: "chole", reason: "hearty chole bhature" },
  butter_chicken: { key: "butter_chicken", label: "Butter Chicken", cuisine: "North Indian", query: "butter chicken", reason: "creamy tomato gravy" },
  dal_makhani: { key: "dal_makhani", label: "Dal Makhani", cuisine: "North Indian", query: "dal makhani", reason: "slow-cooked black dal" },
  kadai_paneer: { key: "kadai_paneer", label: "Kadai Paneer", cuisine: "North Indian", query: "kadai paneer", reason: "spiced paneer with peppers" },
  paneer_masala: { key: "paneer_masala", label: "Paneer Butter Masala", cuisine: "North Indian", query: "paneer butter masala", reason: "rich paneer curry" },
  khichdi: { key: "khichdi", label: "Millet Khichdi", cuisine: "Healthy", query: "khichdi", reason: "one-pot millet khichdi" },
  quinoa_salad: { key: "quinoa_salad", label: "Quinoa Salad", cuisine: "Healthy", query: "quinoa", reason: "light and filling bowl" },
  paneer_salad: { key: "paneer_salad", label: "Paneer Tikka Salad", cuisine: "Healthy", query: "paneer tikka salad", reason: "grilled paneer over greens" },
  grilled_bowl: { key: "grilled_bowl", label: "Grilled Chicken Bowl", cuisine: "Healthy", query: "grilled chicken", reason: "lean protein bowl" },
  sprouts: { key: "sprouts", label: "Sprouts Chaat", cuisine: "Healthy", query: "sprouts", reason: "tangy sprouts chaat" },
  veg_biryani: { key: "veg_biryani", label: "Veg Dum Biryani", cuisine: "Biryani", query: "biryani", reason: "fragrant dum biryani" },
  biryani: { key: "biryani", label: "Biryani", cuisine: "Biryani", query: "biryani", reason: "aromatic rice and spice" },
  pani_puri: { key: "pani_puri", label: "Pani Puri", cuisine: "Street Food", query: "pani puri", reason: "tangy pani puri" },
  bhel_puri: { key: "bhel_puri", label: "Bhel Puri", cuisine: "Street Food", query: "bhel", reason: "crunchy bhel puri" },
  vada_pav: { key: "vada_pav", label: "Vada Pav", cuisine: "Street Food", query: "vada pav", reason: "Mumbai-style vada pav" },
  pav_bhaji: { key: "pav_bhaji", label: "Pav Bhaji", cuisine: "Street Food", query: "pav bhaji", reason: "buttery pav bhaji" },
  kathi_roll: { key: "kathi_roll", label: "Kathi Roll", cuisine: "Street Food", query: "roll", reason: "hot kathi roll" },
  manchurian: { key: "manchurian", label: "Veg Manchurian", cuisine: "Chinese", query: "manchurian", reason: "saucy Indo-Chinese classic" },
  chilli_paneer: { key: "chilli_paneer", label: "Chilli Paneer", cuisine: "Chinese", query: "chilli paneer", reason: "spicy Indo-Chinese paneer" },
  noodles: { key: "noodles", label: "Veg Hakka Noodles", cuisine: "Chinese", query: "noodles", reason: "wok-tossed noodles" },
  fried_rice: { key: "fried_rice", label: "Fried Rice", cuisine: "Chinese", query: "fried rice", reason: "hot fried rice" },
  prawn_curry: { key: "prawn_curry", label: "Prawn Curry", cuisine: "Seafood", query: "prawn", reason: "coastal prawn curry" },
  fish_fry: { key: "fish_fry", label: "Fish Fry", cuisine: "Seafood", query: "fish fry", reason: "crisp coastal fish fry" },
  coastal_thali: { key: "coastal_thali", label: "Veg Thali (Coastal)", cuisine: "Seafood", query: "thali", reason: "coastal thali" },
  crab_masala: { key: "crab_masala", label: "Crab Masala", cuisine: "Seafood", query: "crab", reason: "spiced crab masala" },
  gulab_jamun: { key: "gulab_jamun", label: "Gulab Jamun", cuisine: "Desserts", query: "gulab jamun", reason: "warm gulab jamun" },
  rasmalai: { key: "rasmalai", label: "Rasmalai", cuisine: "Desserts", query: "rasmalai", reason: "chilled rasmalai" },
  fruit_custard: { key: "fruit_custard", label: "Fruit Custard", cuisine: "Desserts", query: "custard", reason: "cool fruit custard" },
  brownie: { key: "brownie", label: "Chocolate Brownie", cuisine: "Desserts", query: "brownie", reason: "gooey chocolate brownie" },
};

/** Base ordering per time bucket (6 themes each, grounded in dataset dishes). */
const BASE_ORDER: Record<TimeBucket, string[]> = {
  breakfast: ["idli", "dosa", "upma", "paratha", "khichdi", "vada"],
  lunch: ["biryani", "butter_chicken", "paneer_masala", "coastal_thali", "quinoa_salad", "chole_bhature"],
  snacks: ["pani_puri", "pav_bhaji", "vada_pav", "chilli_paneer", "manchurian", "rasmalai"],
  dinner: ["dal_makhani", "kadai_paneer", "biryani", "noodles", "khichdi", "paneer_salad"],
  late_night: ["kathi_roll", "noodles", "fried_rice", "khichdi", "brownie", "paneer_salad"],
  early: ["idli", "upma", "khichdi", "dosa", "fruit_custard", "paratha"],
};

/** Weather tweaks: keys listed here move to the front (in this order) when present in the bucket list. */
const WEATHER_PRIORITY: Record<WeatherBucket, string[]> = {
  rainy: [
    "dosa", "paratha", "upma", "idli", "khichdi", "biryani", "dal_makhani", "butter_chicken", "noodles",
    "manchurian", "pav_bhaji", "chilli_paneer", "kathi_roll", "fried_rice", "prawn_curry", "rasmalai", "gulab_jamun",
  ],
  hot: [
    "idli", "upma", "fruit_custard", "rasmalai", "quinoa_salad", "paneer_salad", "pani_puri", "bhel_puri",
    "sprouts", "khichdi", "dosa",
  ],
  cool: [
    "paratha", "biryani", "butter_chicken", "dal_makhani", "noodles", "paneer_masala", "kadai_paneer", "chole_bhature",
    "prawn_curry", "crab_masala", "fish_fry", "chilli_paneer", "manchurian", "pav_bhaji", "gulab_jamun", "brownie",
  ],
  pleasant: [],
};

/** Ordered suggestion themes for a bucket, tweaked by weather (weather never overrides diet/allergens/open/budget). */
export function suggestThemes(bucket: TimeBucket, weather: WeatherBucket | null): SuggestionTheme[] {
  const base = BASE_ORDER[bucket].map((k) => THEMES[k]).filter(Boolean);
  if (!weather) return base;
  const priority = WEATHER_PRIORITY[weather];
  if (priority.length === 0) return base;
  const front: SuggestionTheme[] = [];
  for (const key of priority) {
    const t = base.find((b) => b.key === key);
    if (t && !front.includes(t)) front.push(t);
  }
  const rest = base.filter((t) => !front.includes(t));
  return [...front, ...rest];
}

/** Agent context hint (compact, no untrusted text). */
export function suggestionHint(bucket: TimeBucket, weather: WeatherInfo | null): string {
  const themes = suggestThemes(bucket, weather?.bucket ?? null).slice(0, 3);
  const labels = themes.map((t) => t.label).join(", ");
  const weatherPart = weather
    ? `Weather: ${weather.bucket} (${weather.temperature_c}°C${weather.precipitation_mm > 0 ? `, ${weather.precipitation_mm}mm rain` : ""}). `
    : "";
  return `${BUCKET_LABEL[bucket]} (${BUCKET_WINDOW[bucket]}). ${weatherPart}Ideas if asked: ${labels}.`;
}
