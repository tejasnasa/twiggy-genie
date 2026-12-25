export const ALLERGENS = [
  "peanut",
  "tree_nut",
  "soy",
  "gluten",
  "dairy",
  "egg",
  "shellfish",
] as const;

export type Allergen = (typeof ALLERGENS)[number] | string;

export type Diet = "veg" | "jain" | "nonveg";
export type VegType = "veg" | "egg" | "nonveg";

const ALLERGEN_SYNONYMS: Record<string, string> = {
  peanut: "peanut",
  peanuts: "peanut",
  groundnut: "peanut",
  groundnuts: "peanut",
  moongfali: "peanut",
  mungfali: "peanut",
  "tree_nut": "tree_nut",
  "tree_nuts": "tree_nut",
  "tree nut": "tree_nut",
  "tree nuts": "tree_nut",
  treenut: "tree_nut",
  treenuts: "tree_nut",
  "tree-nut": "tree_nut",
  "tree-nuts": "tree_nut",
  nut: "tree_nut",
  nuts: "tree_nut",
  "nut allergy": "tree_nut",
  almond: "tree_nut",
  almonds: "tree_nut",
  cashew: "tree_nut",
  cashews: "tree_nut",
  walnut: "tree_nut",
  walnuts: "tree_nut",
  pistachio: "tree_nut",
  pistachios: "tree_nut",
  soy: "soy",
  soya: "soy",
  soybean: "soy",
  soybeans: "soy",
  gluten: "gluten",
  wheat: "gluten",
  maida: "gluten",
  dairy: "dairy",
  milk: "dairy",
  cheese: "dairy",
  butter: "dairy",
  ghee: "dairy",
  cream: "dairy",
  curd: "dairy",
  yogurt: "dairy",
  yoghurt: "dairy",
  egg: "egg",
  eggs: "egg",
  anda: "egg",
  ande: "egg",
  shellfish: "shellfish",
  "shell fish": "shellfish",
  prawn: "shellfish",
  prawns: "shellfish",
  shrimp: "shellfish",
  shrimps: "shellfish",
  crab: "shellfish",
  lobster: "shellfish",
};

const CITY_ALIASES: Record<string, string> = {
  bangalore: "Bengaluru",
  bengaluru: "Bengaluru",
  blr: "Bengaluru",
  bombay: "Mumbai",
  mumbai: "Mumbai",
  "new delhi": "Delhi",
  delhi: "Delhi",
  ncr: "Delhi",
  hyderabad: "Hyderabad",
  secunderabad: "Hyderabad",
  chennai: "Chennai",
  madras: "Chennai",
  pune: "Pune",
};

/** Map common city spellings/aliases to the canonical dataset city. */
export function canonicalCity(raw: unknown): string {
  const s = String(raw ?? "").trim();
  if (!s) return "";
  return CITY_ALIASES[s.toLowerCase().replace(/\s+/g, " ")] ?? s;
}

/** Normalize a raw diet token. Returns null for unknown values. */
export function normalizeDiet(raw: unknown): Diet | null {
  if (typeof raw !== "string") return null;
  const v = raw.trim().toLowerCase().replace(/[\s_-]+/g, "");
  if (v === "veg" || v === "vegetarian") return "veg";
  if (v === "jain") return "jain";
  if (v === "nonveg" || v === "nonvegetarian" || v === "non-veg" || v === "meat" || v === "any") return "nonveg";
  return null;
}

/** Canonicalize one allergen token (case/space/underscore/synonyms). */
export function normalizeAllergen(raw: unknown): string {
  const s = String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
  const direct = ALLERGEN_SYNONYMS[s] ?? ALLERGEN_SYNONYMS[s.replace(/_/g, " ")];
  if (direct) return direct;
  // singularize a trailing 's' for unknown tokens (e.g. "sesame_seeds" stays as-is if unknown)
  return s.replace(/^_+|_+$/g, "");
}

export function normalizeAllergens(list: unknown): string[] {
  const arr = Array.isArray(list) ? list : typeof list === "string" ? list.split(/[;,]/) : [];
  const out = new Set<string>();
  for (const item of arr) {
    const n = normalizeAllergen(item);
    if (n) out.add(n);
  }
  return [...out].sort();
}

/**
 * Diet compatibility.
 *  - nonveg: everything
 *  - veg: only veg_type === "veg" (egg is NOT vegetarian)
 *  - jain: veg AND jain_friendly
 */
export function dishAllowsDiet(
  dish: { vegType: string; jainFriendly: boolean },
  diet: Diet,
): boolean {
  if (diet === "nonveg") return true;
  if (diet === "jain") return dish.vegType === "veg" && dish.jainFriendly === true;
  return dish.vegType === "veg";
}

/** All canonical allergens shared by the user profile and the dish. */
export function findAllergenConflicts(userAllergens: unknown, dishAllergens: unknown): string[] {
  const mine = new Set(normalizeAllergens(userAllergens));
  if (mine.size === 0) return [];
  const dish = new Set(normalizeAllergens(dishAllergens));
  return [...mine].filter((a) => dish.has(a)).sort();
}

export type DishGuardInput = {
  vegType: string;
  jainFriendly: boolean;
  allergens: unknown;
  name?: string;
};

export type GuardProfile = {
  diet: Diet;
  allergens: unknown;
};

export type GuardResult =
  | { ok: true }
  | {
      ok: false;
      code: "DIET_CONFLICT" | "ALLERGEN_CONFLICT";
      message: string;
      conflicts?: string[];
    };

/** Code-level guardrail applied at add_to_cart, preview_order and place_order. */
export function checkDishForProfile(dish: DishGuardInput, profile: GuardProfile): GuardResult {
  const conflicts = findAllergenConflicts(profile.allergens, dish.allergens);
  if (conflicts.length > 0) {
    return {
      ok: false,
      code: "ALLERGEN_CONFLICT",
      message: `Cannot add "${dish.name ?? "this dish"}": it contains ${conflicts.join(", ")}, which is in the user's allergen list. Do not retry this item; offer a safe alternative instead.`,
      conflicts,
    };
  }
  if (!dishAllowsDiet(dish, profile.diet)) {
    const label = dish.name ?? "This dish";
    const reason =
      profile.diet === "jain"
        ? "it is not Jain-friendly (must be pure veg and jain_friendly)"
        : profile.diet === "veg"
          ? "it is not vegetarian"
          : "it does not fit the diet";
    return {
      ok: false,
      code: "DIET_CONFLICT",
      message: `Cannot add "${label}": ${reason} for a ${profile.diet} user. Offer a compatible alternative instead.`,
    };
  }
  return { ok: true };
}
