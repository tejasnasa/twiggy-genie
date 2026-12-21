import { eq, inArray } from "drizzle-orm";
import type { Database } from "@/lib/db/client";
import { dishes, orderItems, orders, profiles, restaurants } from "@/lib/db/schema";
import { checkDishForProfile } from "@/lib/domain/guardrails";
import { paiseToRupees } from "@/lib/domain/pricing";

export type UsualItem = {
  dish_id: string;
  name: string;
  quantity: number;
  price_paise: number;
  price: number;
};

export type BlockedUsualItem = { dish_id: string; name: string; reason: string };

export type UsualResult = {
  usual: {
    restaurant: {
      restaurant_id: string;
      name: string;
      cuisine: string;
      city: string;
      is_open: boolean;
      delivery_fee_paise: number;
    };
    order_count: number;
    last_ordered_at: string;
    items: UsualItem[];
    blocked_items: BlockedUsualItem[];
    safe_to_reorder: boolean;
    note: string;
  } | null;
  reason: string | null;
};

/**
 * G2 preference memory derived from past orders (no extra table).
 * "Usual" = a restaurant ordered at least twice (non-cancelled orders). Items are
 * re-validated against the CURRENT profile, availability and open status; any
 * blocked item is reported separately and never silently included. This function
 * only reads — it never adds to cart or places an order.
 */
export async function getUsuals(db: Database, userId: string, opts: { minOrders?: number } = {}): Promise<UsualResult> {
  const minOrders = opts.minOrders ?? 2;
  const all = await db.select().from(orders).where(eq(orders.userId, userId));
  const valid = all.filter((o) => o.status !== "CANCELLED");
  if (valid.length === 0) {
    return { usual: null, reason: "No past non-cancelled orders yet." };
  }

  const byRestaurant = new Map<string, { count: number; latest: Date }>();
  for (const o of valid) {
    const cur = byRestaurant.get(o.restaurantId);
    if (cur) {
      cur.count += 1;
      if (o.placedAt > cur.latest) cur.latest = o.placedAt;
    } else {
      byRestaurant.set(o.restaurantId, { count: 1, latest: o.placedAt });
    }
  }
  const ranked = [...byRestaurant.entries()].sort(
    (a, b) => b[1].count - a[1].count || b[1].latest.getTime() - a[1].latest.getTime(),
  );
  const top = ranked[0];
  if (!top || top[1].count < minOrders) {
    return { usual: null, reason: `No restaurant has been ordered ${minOrders}+ times yet.` };
  }
  const [restaurantId, meta] = top;

  const [restaurant] = await db.select().from(restaurants).where(eq(restaurants.id, restaurantId)).limit(1);
  if (!restaurant) return { usual: null, reason: "Usual restaurant is no longer available." };

  const [profile] = await db.select().from(profiles).where(eq(profiles.userId, userId)).limit(1);
  if (!profile) return { usual: null, reason: "Profile missing." };

  const topOrders = valid.filter((o) => o.restaurantId === restaurantId).sort((a, b) => a.placedAt.getTime() - b.placedAt.getTime());
  const orderIds = topOrders.map((o) => o.id);
  const items = await db.select().from(orderItems).where(inArray(orderItems.orderId, orderIds));

  // Aggregate by dish: frequency (number of orders containing it), then most recent quantity.
  const agg = new Map<string, { name: string; orders: number; lastOrderIdx: number; lastQty: number; pricePaise: number }>();
  const orderIndex = new Map(orderIds.map((id, i) => [id, i]));
  for (const it of items) {
    const idx = orderIndex.get(it.orderId) ?? 0;
    const cur = agg.get(it.dishId);
    if (!cur) {
      agg.set(it.dishId, { name: it.name, orders: 1, lastOrderIdx: idx, lastQty: it.quantity, pricePaise: it.pricePaise });
    } else {
      cur.orders += 1;
      if (idx >= cur.lastOrderIdx) {
        cur.lastOrderIdx = idx;
        cur.lastQty = it.quantity;
        cur.pricePaise = it.pricePaise;
      }
    }
  }

  const dishIds = [...agg.keys()];
  const dishRows = dishIds.length > 0 ? await db.select().from(dishes).where(inArray(dishes.id, dishIds)) : [];
  const dishById = new Map(dishRows.map((d) => [d.id, d]));

  const safe: UsualItem[] = [];
  const blocked: BlockedUsualItem[] = [];

  for (const [dishId, info] of [...agg.entries()].sort(
    (a, b) => b[1].orders - a[1].orders || b[1].lastOrderIdx - a[1].lastOrderIdx,
  )) {
    const dish = dishById.get(dishId);
    if (!dish) {
      blocked.push({ dish_id: dishId, name: info.name, reason: "no longer on the menu" });
      continue;
    }
    const guard = checkDishForProfile(
      { vegType: dish.vegType, jainFriendly: dish.jainFriendly, allergens: dish.allergens, name: dish.name },
      { diet: profile.diet as "veg" | "jain" | "nonveg", allergens: profile.allergens },
    );
    if (!guard.ok) {
      blocked.push({ dish_id: dishId, name: dish.name, reason: guard.message });
      continue;
    }
    if (!dish.isAvailable) {
      blocked.push({ dish_id: dishId, name: dish.name, reason: "currently unavailable" });
      continue;
    }
    safe.push({
      dish_id: dish.id,
      name: dish.name,
      quantity: info.lastQty,
      price_paise: dish.pricePaise,
      price: paiseToRupees(dish.pricePaise),
    });
  }

  const safeToReorder = restaurant.isOpen && safe.length > 0 && blocked.length === 0;
  const notes: string[] = [];
  if (!restaurant.isOpen) notes.push(`${restaurant.name} is currently closed.`);
  if (blocked.length > 0) notes.push(`${blocked.length} usual item(s) are no longer compatible with the current profile or menu.`);
  if (safe.length > 0 && restaurant.isOpen) notes.push("Call add_to_cart for each item, then preview_order and wait for the user's explicit confirmation.");

  return {
    usual: {
      restaurant: {
        restaurant_id: restaurant.id,
        name: restaurant.name,
        cuisine: restaurant.cuisine,
        city: restaurant.city,
        is_open: restaurant.isOpen,
        delivery_fee_paise: restaurant.deliveryFeePaise,
      },
      order_count: meta.count,
      last_ordered_at: meta.latest.toISOString(),
      items: safe,
      blocked_items: blocked,
      safe_to_reorder: safeToReorder,
      note: notes.length > 0 ? notes.join(" ") : "Usual is compatible with the current profile.",
    },
    reason: null,
  };
}

/** Compact, trusted usuals line for the agent context block (no untrusted text). */
export function usualsContextLine(result: UsualResult): string | null {
  if (!result.usual) return null;
  const u = result.usual;
  const items = u.items.map((i) => `${i.name} x${i.quantity}`).join(", ") || "none compatible";
  const blocked = u.blocked_items.length > 0 ? `; blocked now: ${u.blocked_items.map((b) => b.name).join(", ")}` : "";
  return `Usual: ${u.restaurant.name} (${u.order_count} orders; open=${u.restaurant.is_open}; safe_to_reorder=${u.safe_to_reorder}) — ${items}${blocked}. Never auto-add or auto-order; confirm first.`;
}
