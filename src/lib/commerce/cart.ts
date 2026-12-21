import { and, eq } from "drizzle-orm";
import type { Database } from "@/lib/db/client";
import { cartItems, carts, dishes, restaurants, type Cart, type Dish, type Restaurant } from "@/lib/db/schema";
import { computeEtaMinutes } from "@/lib/domain/eta";
import { checkDishForProfile } from "@/lib/domain/guardrails";
import { HIGH_VALUE_THRESHOLD_PAISE, priceCart, requiresHighValueConfirmation, type PricedItem } from "@/lib/domain/pricing";
import type { PricingBreakdown } from "@/lib/db/schema";
import { AppError } from "@/lib/errors";
import { newId } from "@/lib/auth/service";
import { loadUserContext, type UserContext } from "./context";
import { hashCartPayload } from "@/lib/domain/cart-hash";

export const MAX_QTY_PER_ITEM = 20;

export type CartLine = {
  dish_id: string;
  name: string;
  price_paise: number;
  quantity: number;
  line_total_paise: number;
  veg_type: string;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  prep_minutes: number;
};

export type CartView = {
  cart_id: string;
  restaurant: {
    restaurant_id: string;
    name: string;
    cuisine: string;
    city: string;
    is_open: boolean;
    rating: number;
    delivery_fee_paise: number;
  } | null;
  items: CartLine[];
  item_count: number;
  empty: boolean;
  pricing: PricingBreakdown & { total: number };
  eta_minutes: number | null;
  budget: {
    budget_paise: number;
    over_budget: boolean;
    over_budget_by_paise: number;
  };
  high_value: {
    threshold_paise: number;
    requires_confirmation: boolean;
  };
  warnings: string[];
};

export async function getOrCreateCart(db: Database, userId: string): Promise<Cart> {
  const [existing] = await db.select().from(carts).where(eq(carts.userId, userId)).limit(1);
  if (existing) return existing;
  const id = newId("cart");
  await db.insert(carts).values({ id, userId, restaurantId: null, version: 0 });
  const [created] = await db.select().from(carts).where(eq(carts.id, id)).limit(1);
  return created;
}

export type CartSnapshot = {
  cart: Cart;
  restaurant: Restaurant | null;
  lines: Array<{ item: typeof cartItems.$inferSelect; dish: Dish }>;
  hash: string;
};

/** Raw cart state + canonical hash used by confirmations. */
export async function getCartSnapshot(db: Database, userId: string): Promise<CartSnapshot> {
  const cart = await getOrCreateCart(db, userId);
  const rows = await db
    .select({ item: cartItems, dish: dishes })
    .from(cartItems)
    .innerJoin(dishes, eq(cartItems.dishId, dishes.id))
    .where(eq(cartItems.cartId, cart.id));
  rows.sort((a, b) => a.item.dishId.localeCompare(b.item.dishId));

  let restaurant: Restaurant | null = null;
  if (cart.restaurantId) {
    const [r] = await db.select().from(restaurants).where(eq(restaurants.id, cart.restaurantId)).limit(1);
    restaurant = r ?? null;
  }
  const hash = hashCartPayload({
    kind: "cart",
    cartId: cart.id,
    restaurantId: cart.restaurantId ?? null,
    items: rows.map((r) => ({ dishId: r.item.dishId, quantity: r.item.quantity, unitPricePaise: r.item.unitPricePaise })),
  });
  return { cart, restaurant, lines: rows, hash };
}

export async function buildCartView(db: Database, ctx: UserContext, snapshot?: CartSnapshot): Promise<CartView> {
  const snap = snapshot ?? (await getCartSnapshot(db, ctx.userId));
  const lines: CartLine[] = snap.lines.map(({ item, dish }) => ({
    dish_id: dish.id,
    name: dish.name,
    price_paise: item.unitPricePaise,
    quantity: item.quantity,
    line_total_paise: item.unitPricePaise * item.quantity,
    veg_type: dish.vegType,
    jain_friendly: dish.jainFriendly,
    spice_level: dish.spiceLevel,
    allergens: dish.allergens,
    prep_minutes: dish.prepMinutes,
  }));

  const pricing = priceCart({
    items: lines.map((l) => ({ pricePaise: l.price_paise, quantity: l.quantity })),
    deliveryFeePaise: snap.restaurant?.deliveryFeePaise ?? undefined,
  });

  let etaMinutes: number | null = null;
  const warnings: string[] = [];
  if (lines.length > 0 && snap.restaurant) {
    const maxPrep = Math.max(...lines.map((l) => l.prep_minutes));
    etaMinutes = computeEtaMinutes({
      prepMinutes: maxPrep,
      from: ctx.location,
      to: { lat: snap.restaurant.lat, lng: snap.restaurant.lng },
    }).etaMinutes;
    if (!snap.restaurant.isOpen) warnings.push(`Restaurant ${snap.restaurant.name} is currently closed and cannot take orders.`);
  }

  const overBudgetBy = Math.max(0, pricing.totalPaise - ctx.profile.budgetPaise);
  if (overBudgetBy > 0) {
    warnings.push(`Total exceeds the profile budget by ${(overBudgetBy / 100).toFixed(0)} rupees.`);
  }
  const highValue = requiresHighValueConfirmation(pricing.totalPaise);

  return {
    cart_id: snap.cart.id,
    restaurant: snap.restaurant
      ? {
          restaurant_id: snap.restaurant.id,
          name: snap.restaurant.name,
          cuisine: snap.restaurant.cuisine,
          city: snap.restaurant.city,
          is_open: snap.restaurant.isOpen,
          rating: snap.restaurant.rating,
          delivery_fee_paise: snap.restaurant.deliveryFeePaise,
        }
      : null,
    items: lines,
    item_count: lines.reduce((s, l) => s + l.quantity, 0),
    empty: lines.length === 0,
    pricing: { ...pricing, total: pricing.totalPaise },
    eta_minutes: etaMinutes,
    budget: {
      budget_paise: ctx.profile.budgetPaise,
      over_budget: overBudgetBy > 0,
      over_budget_by_paise: overBudgetBy,
    },
    high_value: {
      threshold_paise: HIGH_VALUE_THRESHOLD_PAISE,
      requires_confirmation: highValue,
    },
    warnings,
  };
}

export async function getCartView(db: Database, userId: string): Promise<CartView> {
  const ctx = await loadUserContext(db, userId);
  return buildCartView(db, ctx);
}

function bumpCart(db: Database, cartId: string, restaurantId: string | null) {
  return db
    .update(carts)
    .set({ restaurantId, version: 1, updatedAt: new Date() })
    .where(eq(carts.id, cartId));
}

export async function addToCart(
  db: Database,
  userId: string,
  dishId: string,
  quantityInput: unknown = 1,
): Promise<CartView> {
  const quantity = typeof quantityInput === "number" ? quantityInput : Number(quantityInput ?? 1);
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QTY_PER_ITEM) {
    throw new AppError("INVALID_QUANTITY", `quantity must be an integer between 1 and ${MAX_QTY_PER_ITEM}`, 400);
  }
  const ctx = await loadUserContext(db, userId);

  const [dish] = await db.select().from(dishes).where(eq(dishes.id, dishId)).limit(1);
  if (!dish) throw new AppError("DISH_NOT_FOUND", `Dish ${dishId} not found`, 404);
  if (!dish.isAvailable) throw new AppError("DISH_UNAVAILABLE", `Dish ${dish.name} is currently unavailable`, 409);

  const [restaurant] = await db.select().from(restaurants).where(eq(restaurants.id, dish.restaurantId)).limit(1);
  if (!restaurant) throw new AppError("RESTAURANT_NOT_FOUND", `Restaurant for dish ${dishId} not found`, 404);
  if (!restaurant.isOpen) {
    throw new AppError("RESTAURANT_CLOSED", `Restaurant ${restaurant.name} is currently closed and cannot take orders`, 409);
  }

  const guard = checkDishForProfile(
    { vegType: dish.vegType, jainFriendly: dish.jainFriendly, allergens: dish.allergens, name: dish.name },
    { diet: ctx.profile.diet as "veg" | "jain" | "nonveg", allergens: ctx.profile.allergens },
  );
  if (!guard.ok) throw new AppError(guard.code, guard.message, 422, guard.conflicts ? { conflicts: guard.conflicts } : undefined);

  await db.transaction(async (tx) => {
    const tdb = tx as unknown as Database;
    const cart = await getOrCreateCart(tdb, userId);
    const existing = await tdb.select().from(cartItems).where(eq(cartItems.cartId, cart.id));

    if (existing.length > 0 && cart.restaurantId && cart.restaurantId !== restaurant.id) {
      const [currentRest] = await tdb.select().from(restaurants).where(eq(restaurants.id, cart.restaurantId)).limit(1);
      throw new AppError(
        "CART_RESTAURANT_MISMATCH",
        `Cart already contains items from ${currentRest?.name ?? cart.restaurantId}. A cart can only hold dishes from one restaurant; clear the cart first if you want to switch to ${restaurant.name}.`,
        409,
      );
    }

    const line = existing.find((i) => i.dishId === dish.id);
    const newQty = (line?.quantity ?? 0) + quantity;
    if (newQty > MAX_QTY_PER_ITEM) {
      throw new AppError("QUANTITY_LIMIT", `Maximum quantity per dish is ${MAX_QTY_PER_ITEM}`, 400);
    }
    if (line) {
      await tdb.update(cartItems).set({ quantity: newQty, unitPricePaise: dish.pricePaise }).where(eq(cartItems.id, line.id));
    } else {
      await tdb.insert(cartItems).values({
        id: newId("ci"),
        cartId: cart.id,
        dishId: dish.id,
        quantity: quantity,
        unitPricePaise: dish.pricePaise,
      });
    }
    await tdb
      .update(carts)
      .set({ restaurantId: restaurant.id, version: cart.version + 1, updatedAt: new Date() })
      .where(eq(carts.id, cart.id));
  });

  return buildCartView(db, ctx);
}

export async function updateCartItem(
  db: Database,
  userId: string,
  dishId: string,
  quantityInput: unknown,
): Promise<CartView> {
  const quantity = typeof quantityInput === "number" ? quantityInput : Number(quantityInput);
  if (!Number.isInteger(quantity) || quantity < 0 || quantity > MAX_QTY_PER_ITEM) {
    throw new AppError("INVALID_QUANTITY", `quantity must be an integer between 0 and ${MAX_QTY_PER_ITEM}`, 400);
  }
  const ctx = await loadUserContext(db, userId);
  const cart = await getOrCreateCart(db, userId);
  const [line] = await db
    .select()
    .from(cartItems)
    .where(and(eq(cartItems.cartId, cart.id), eq(cartItems.dishId, dishId)))
    .limit(1);
  if (!line) throw new AppError("CART_ITEM_NOT_FOUND", `Dish ${dishId} is not in the cart`, 404);

  if (quantity === 0) {
    await removeFromCart(db, userId, dishId);
    return getCartView(db, userId);
  }
  const [dish] = await db.select().from(dishes).where(eq(dishes.id, dishId)).limit(1);
  if (!dish) throw new AppError("DISH_NOT_FOUND", `Dish ${dishId} not found`, 404);
  // Re-validate current profile on quantity change too.
  const guard = checkDishForProfile(
    { vegType: dish.vegType, jainFriendly: dish.jainFriendly, allergens: dish.allergens, name: dish.name },
    { diet: ctx.profile.diet as "veg" | "jain" | "nonveg", allergens: ctx.profile.allergens },
  );
  if (!guard.ok) throw new AppError(guard.code, guard.message, 422);

  await db.update(cartItems).set({ quantity, unitPricePaise: dish.pricePaise }).where(eq(cartItems.id, line.id));
  await bumpCart(db, cart.id, cart.restaurantId ?? null);
  return buildCartView(db, ctx);
}

export async function removeFromCart(db: Database, userId: string, dishId: string): Promise<CartView> {
  const ctx = await loadUserContext(db, userId);
  const cart = await getOrCreateCart(db, userId);
  const rows = await db.select().from(cartItems).where(eq(cartItems.cartId, cart.id));
  const line = rows.find((r) => r.dishId === dishId);
  if (!line) throw new AppError("CART_ITEM_NOT_FOUND", `Dish ${dishId} is not in the cart`, 404);

  await db.transaction(async (tx) => {
    const tdb = tx as unknown as Database;
    await tdb.delete(cartItems).where(eq(cartItems.id, line.id));
    const remaining = await tdb.select().from(cartItems).where(eq(cartItems.cartId, cart.id));
    await tdb
      .update(carts)
      .set({ restaurantId: remaining.length === 0 ? null : cart.restaurantId, version: cart.version + 1, updatedAt: new Date() })
      .where(eq(carts.id, cart.id));
  });
  return buildCartView(db, ctx);
}

export async function clearCart(db: Database, userId: string): Promise<CartView> {
  const ctx = await loadUserContext(db, userId);
  const cart = await getOrCreateCart(db, userId);
  await db.transaction(async (tx) => {
    const tdb = tx as unknown as Database;
    await tdb.delete(cartItems).where(eq(cartItems.cartId, cart.id));
    await tdb
      .update(carts)
      .set({ restaurantId: null, version: cart.version + 1, updatedAt: new Date() })
      .where(eq(carts.id, cart.id));
  });
  return buildCartView(db, ctx);
}

export function cartItemsAsPriced(lines: Array<{ pricePaise: number; quantity: number }>): PricedItem[] {
  return lines.map((l) => ({ pricePaise: l.pricePaise, quantity: l.quantity }));
}
