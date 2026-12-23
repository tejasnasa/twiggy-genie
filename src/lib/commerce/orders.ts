import { randomUUID } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import type { Database } from "@/lib/db/client";
import {
  orderConfirmations,
  orderEvents,
  orderItems,
  orders,
  cartItems,
  carts,
  restaurants as restaurantsTable,
  type Order,
  type OrderItem,
  type PricingBreakdown,
} from "@/lib/db/schema";
import { newId } from "@/lib/auth/service";
import { computeEtaMinutes } from "@/lib/domain/eta";
import { checkDishForProfile } from "@/lib/domain/guardrails";
import {
  HIGH_VALUE_THRESHOLD_PAISE,
  paiseToRupees,
  priceCart,
  requiresHighValueConfirmation,
} from "@/lib/domain/pricing";
import { sanitizeUntrusted } from "@/lib/domain/sanitize";
import { ORDER_STATUS_FLOW, type OrderStatus } from "@/lib/domain/types";
import { canCancelStatus, simulateOrder, statusOffsets } from "@/lib/domain/simulator";
import { AppError } from "@/lib/errors";
import { buildCartView, getCartSnapshot, type CartLine } from "./cart";
import { loadUserContext } from "./context";

function confirmTtlSeconds(): number {
  const v = Number(process.env.CONFIRM_TTL_SECONDS ?? 600);
  return Number.isFinite(v) && v > 0 ? v : 600;
}

function pricingWithTotal(p: PricingBreakdown) {
  return { ...p, total: paiseToRupees(p.totalPaise) };
}

function lineEta(db: Database, location: { lat: number; lng: number }, restaurant: { lat: number; lng: number }, lines: CartLine[]) {
  const maxPrep = Math.max(...lines.map((l) => l.prep_minutes));
  return computeEtaMinutes({ prepMinutes: maxPrep, from: location, to: restaurant }).etaMinutes;
}

// ---------------------------------------------------------------------------
// preview_order
// ---------------------------------------------------------------------------

export type PreviewResult = {
  confirmation_id: string;
  expires_at: string;
  expires_in_seconds: number;
  restaurant: { restaurant_id: string; name: string; cuisine: string; city: string; delivery_fee_paise: number };
  items: CartLine[];
  pricing: PricingBreakdown & { total: number };
  eta_minutes: number;
  flags: {
    requires_high_value_confirmation: boolean;
    high_value_threshold_paise: number;
    high_value_threshold_rupees: number;
    over_budget: boolean;
    budget_paise: number;
    over_budget_by_paise: number;
  };
  next_step: string;
};

export async function previewOrder(db: Database, userId: string, _note?: string): Promise<PreviewResult> {
  const ctx = await loadUserContext(db, userId);
  const snap = await getCartSnapshot(db, userId);
  if (snap.lines.length === 0 || !snap.cart.restaurantId) {
    throw new AppError("CART_EMPTY", "Your cart is empty. Add at least one dish before previewing an order.", 400);
  }
  if (!snap.restaurant) throw new AppError("RESTAURANT_NOT_FOUND", "Restaurant for this cart was not found", 404);
  if (!snap.restaurant.isOpen) {
    throw new AppError("RESTAURANT_CLOSED", `Restaurant ${snap.restaurant.name} is currently closed and cannot take orders.`, 409);
  }

  // Re-validate every line against the current profile + availability.
  for (const { item, dish } of snap.lines) {
    if (!dish.isAvailable) throw new AppError("DISH_UNAVAILABLE", `Dish ${dish.name} is currently unavailable.`, 409);
    const guard = checkDishForProfile(
      { vegType: dish.vegType, jainFriendly: dish.jainFriendly, allergens: dish.allergens, name: dish.name },
      { diet: ctx.profile.diet as "veg" | "jain" | "nonveg", allergens: ctx.profile.allergens },
    );
    if (!guard.ok) throw new AppError(guard.code, guard.message, 422);
    if (item.dishId !== dish.id) throw new AppError("CART_CORRUPT", "Cart line mismatch", 500);
  }

  const lines = await cartLinesFromSnapshot(snap.lines);
  const pricing = priceCart({
    items: snap.lines.map(({ item }) => ({ pricePaise: item.unitPricePaise, quantity: item.quantity })),
    deliveryFeePaise: snap.restaurant.deliveryFeePaise,
  });
  const eta = lineEta(db, ctx.location, { lat: snap.restaurant.lat, lng: snap.restaurant.lng }, lines);
  const highValue = requiresHighValueConfirmation(pricing.totalPaise);
  const ttl = confirmTtlSeconds();
  const expiresAt = new Date(Date.now() + ttl * 1000);
  const confirmationId = randomUUID();

  await db.insert(orderConfirmations).values({
    id: confirmationId,
    userId,
    cartId: snap.cart.id,
    groupId: null,
    restaurantId: snap.restaurant.id,
    cartHash: snap.hash,
    pricing,
    totalPaise: pricing.totalPaise,
    requiresHighValueConfirm: highValue,
    status: "ACTIVE",
    expiresAt,
  });

  const overBudgetBy = Math.max(0, pricing.totalPaise - ctx.profile.budgetPaise);
  const nextStep = highValue
    ? `Total is above ₹2,000. Show the preview and ask the user if they want to proceed. After their first yes, do NOT call place_order yet — show the exact total and ask them to explicitly confirm the amount above ₹2,000 again. Only after a second explicit yes, call place_order with confirm_high_value=true and the same confirmation_id.`
    : `Show this preview to the user and wait for an explicit yes. Only then call place_order with confirmation_id. The confirmation expires at ${expiresAt.toISOString()} and is invalidated by any cart change.`;

  return {
    confirmation_id: confirmationId,
    expires_at: expiresAt.toISOString(),
    expires_in_seconds: ttl,
    restaurant: {
      restaurant_id: snap.restaurant.id,
      name: snap.restaurant.name,
      cuisine: snap.restaurant.cuisine,
      city: snap.restaurant.city,
      delivery_fee_paise: snap.restaurant.deliveryFeePaise,
    },
    items: lines,
    pricing: pricingWithTotal(pricing),
    eta_minutes: eta,
    flags: {
      requires_high_value_confirmation: highValue,
      high_value_threshold_paise: HIGH_VALUE_THRESHOLD_PAISE,
      high_value_threshold_rupees: paiseToRupees(HIGH_VALUE_THRESHOLD_PAISE),
      over_budget: overBudgetBy > 0,
      budget_paise: ctx.profile.budgetPaise,
      over_budget_by_paise: overBudgetBy,
    },
    next_step: nextStep,
  };
}

async function cartLinesFromSnapshot(lines: Array<{ item: { dishId: string; unitPricePaise: number; quantity: number }; dish: { id: string; name: string; vegType: string; jainFriendly: boolean; spiceLevel: number; allergens: string[]; prepMinutes: number } }>): Promise<CartLine[]> {
  return lines.map(({ item, dish }) => ({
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
}

// ---------------------------------------------------------------------------
// place_order
// ---------------------------------------------------------------------------

export type PlaceOrderOptions = { confirmHighValue?: boolean };

export async function placeOrder(
  db: Database,
  userId: string,
  confirmationId: unknown,
  opts: PlaceOrderOptions = {},
): Promise<OrderDTO> {
  if (typeof confirmationId !== "string" || confirmationId.trim().length === 0) {
    throw new AppError(
      "CONFIRMATION_REQUIRED",
      "confirmation_id is required. Call preview_order first, show the preview to the user, and only place the order after the user confirms.",
      400,
    );
  }
  const id = confirmationId.trim();

  const [conf] = await db
    .select()
    .from(orderConfirmations)
    .where(and(eq(orderConfirmations.id, id), eq(orderConfirmations.userId, userId)))
    .limit(1);
  if (!conf) {
    throw new AppError(
      "CONFIRMATION_NOT_FOUND",
      "Invalid confirmation_id (unknown or belongs to another user). Call preview_order to get a fresh confirmation.",
      400,
    );
  }
  if (conf.status === "USED") {
    throw new AppError(
      "CONFIRMATION_ALREADY_USED",
      "This confirmation_id has already been used to place an order. It cannot be reused.",
      409,
    );
  }
  if (conf.status !== "ACTIVE") {
    throw new AppError("CONFIRMATION_NOT_ACTIVE", `This confirmation is ${conf.status}. Call preview_order for a new one.`, 409);
  }
  const now = new Date();
  if (conf.expiresAt.getTime() <= now.getTime()) {
    await db.update(orderConfirmations).set({ status: "EXPIRED" }).where(eq(orderConfirmations.id, conf.id));
    throw new AppError(
      "CONFIRMATION_EXPIRED",
      "This confirmation has expired. Call preview_order again and re-confirm with the user before placing the order.",
      410,
    );
  }
  if (conf.groupId) {
    throw new AppError("GROUP_CONFIRMATION", "This confirmation belongs to a group order; use the group checkout endpoint.", 400);
  }

  const ctx = await loadUserContext(db, userId);
  const snap = await getCartSnapshot(db, userId);
  if (snap.cart.id !== conf.cartId || snap.hash !== conf.cartHash) {
    await db.update(orderConfirmations).set({ status: "INVALIDATED" }).where(eq(orderConfirmations.id, conf.id));
    throw new AppError(
      "CONFIRMATION_STALE",
      "The cart changed after this preview, so the confirmation is no longer valid. Call preview_order again and re-confirm with the user.",
      409,
    );
  }
  if (snap.lines.length === 0 || !snap.restaurant) {
    throw new AppError("CART_EMPTY", "Your cart is empty.", 400);
  }
  if (!snap.restaurant.isOpen) {
    throw new AppError("RESTAURANT_CLOSED", `Restaurant ${snap.restaurant.name} is currently closed and cannot take orders.`, 409);
  }

  for (const { item, dish } of snap.lines) {
    if (!dish.isAvailable) throw new AppError("DISH_UNAVAILABLE", `Dish ${dish.name} is currently unavailable.`, 409);
    const guard = checkDishForProfile(
      { vegType: dish.vegType, jainFriendly: dish.jainFriendly, allergens: dish.allergens, name: dish.name },
      { diet: ctx.profile.diet as "veg" | "jain" | "nonveg", allergens: ctx.profile.allergens },
    );
    if (!guard.ok) throw new AppError(guard.code, guard.message, 422);
    if (item.quantity < 1 || item.quantity > 20) throw new AppError("QUANTITY_LIMIT", "Invalid quantity in cart", 400);
  }

  const pricing = priceCart({
    items: snap.lines.map(({ item }) => ({ pricePaise: item.unitPricePaise, quantity: item.quantity })),
    deliveryFeePaise: snap.restaurant.deliveryFeePaise,
  });
  if (pricing.totalPaise !== conf.totalPaise) {
    await db.update(orderConfirmations).set({ status: "INVALIDATED" }).where(eq(orderConfirmations.id, conf.id));
    throw new AppError("CONFIRMATION_STALE", "The cart total changed after preview. Call preview_order again.", 409);
  }

  const needsHighValue = conf.requiresHighValueConfirm || requiresHighValueConfirmation(pricing.totalPaise);
  if (needsHighValue) {
    // Code-enforced two-step gate: the first high-value place attempt (whether or
    // not the caller pre-set confirm_high_value) is always rejected and records
    // that the second confirmation was requested. Only a subsequent call with
    // confirm_high_value=true is accepted.
    if (opts.confirmHighValue !== true || !conf.highValuePromptedAt) {
      if (!conf.highValuePromptedAt) {
        await db
          .update(orderConfirmations)
          .set({ highValuePromptedAt: now })
          .where(eq(orderConfirmations.id, conf.id));
      }
      const msg =
        opts.confirmHighValue === true && !conf.highValuePromptedAt
          ? `This order total is ₹${(pricing.totalPaise / 100).toFixed(0)}, above ₹2,000, and still needs a second explicit confirmation. Do NOT place it yet: show this exact total and ask the user to confirm the amount above ₹2,000 again. Only after the user replies yes a second time, call place_order again with confirm_high_value=true and the same confirmation_id.`
          : `This order total is ₹${(pricing.totalPaise / 100).toFixed(0)}, which is above ₹2,000. Ask the user again to explicitly confirm this total. Only if they agree, call place_order again with confirm_high_value=true and the same confirmation_id.`;
      throw new AppError("HIGH_VALUE_CONFIRMATION_REQUIRED", msg, 409, {
        total_paise: pricing.totalPaise,
        total: paiseToRupees(pricing.totalPaise),
        requires_high_value_confirmation: true,
        second_confirmation_required: true,
        confirmation_id: conf.id,
      });
    }
  }

  const lines = await cartLinesFromSnapshot(snap.lines);
  const eta = lineEta(db, ctx.location, { lat: snap.restaurant.lat, lng: snap.restaurant.lng }, lines);
  const orderId = newId("ord");
  const placedAt = new Date();

  await db.transaction(async (tx) => {
    const tdb = tx as unknown as Database;
    const claimed = await tdb
      .update(orderConfirmations)
      .set({ status: "USED", usedAt: placedAt, orderId })
      .where(and(eq(orderConfirmations.id, conf.id), eq(orderConfirmations.status, "ACTIVE")))
      .returning({ id: orderConfirmations.id });
    if (claimed.length === 0) {
      throw new AppError("CONFIRMATION_ALREADY_USED", "This confirmation was already used to place an order.", 409);
    }

    await tdb.insert(orders).values({
      id: orderId,
      userId,
      restaurantId: snap.restaurant!.id,
      groupId: null,
      status: "PLACED",
      subtotalPaise: pricing.subtotalPaise,
      taxPaise: pricing.taxPaise,
      deliveryFeePaise: pricing.deliveryFeePaise,
      packagingFeePaise: pricing.packagingFeePaise,
      discountPaise: pricing.discountPaise,
      totalPaise: pricing.totalPaise,
      addressSnapshot: ctx.address
        ? {
            label: ctx.address.label,
            line1: ctx.address.line1,
            area: ctx.address.area,
            city: ctx.address.city,
            pincode: ctx.address.pincode,
            lat: ctx.address.lat,
            lng: ctx.address.lng,
          }
        : { city: ctx.city },
      dietSnapshot: { diet: ctx.profile.diet, allergens: ctx.profile.allergens },
      placedAt,
      etaMinutes: eta,
    });

    for (const { item, dish } of snap.lines) {
      await tdb.insert(orderItems).values({
        id: newId("oi"),
        orderId,
        dishId: dish.id,
        name: dish.name,
        pricePaise: item.unitPricePaise,
        quantity: item.quantity,
        allergens: dish.allergens,
        vegType: dish.vegType,
        memberId: null,
        memberLabel: null,
      });
    }
    await tdb.insert(orderEvents).values({
      id: newId("oe"),
      orderId,
      status: "PLACED",
      source: "place_order",
      createdAt: placedAt,
    });
    // Clear the cart after a successful order.
    await tdb.delete(cartItems).where(eq(cartItems.cartId, snap.cart.id));
    await tdb
      .update(carts)
      .set({ restaurantId: null, version: snap.cart.version + 1, updatedAt: placedAt })
      .where(eq(carts.id, snap.cart.id));
  });

  const [order] = await db.select().from(orders).where(eq(orders.id, orderId)).limit(1);
  return buildOrderDTO(db, order);
}

// ---------------------------------------------------------------------------
// Order DTO + simulator persistence
// ---------------------------------------------------------------------------

export type OrderDTO = {
  order_id: string;
  status: OrderStatus;
  restaurant: { restaurant_id: string; name: string } | null;
  items: Array<{
    dish_id: string;
    name: string;
    quantity: number;
    price_paise: number;
    line_total_paise: number;
    allergens: string[];
    veg_type: string;
    member_label?: string | null;
  }>;
  pricing: PricingBreakdown & { total: number };
  eta_minutes: number;
  placed_at: string;
  timeline: Array<{ status: OrderStatus; at: string; done: boolean }>;
  status_timestamps: Record<string, string | null>;
  can_cancel: boolean;
  cancel_window_note: string;
  cancelled_at: string | null;
  cancel_reason: string | null;
};

/** Advance a stored order along the simulator timeline and persist new events. */
export async function syncOrder(db: Database, order: Order): Promise<Order> {
  if (order.status === "CANCELLED" || order.status === "DELIVERED") return order;
  const sim = simulateOrder(
    { status: order.status, placedAt: order.placedAt, etaMinutes: order.etaMinutes },
    new Date(),
  );
  if (sim.newlyReached.length === 0) return order;

  const pointAt = new Map(sim.timeline.map((p) => [p.status, p.at]));
  const set: Record<string, unknown> = { status: sim.status };
  for (const s of sim.newlyReached) {
    if (s === "ACCEPTED") set.acceptedAt = pointAt.get("ACCEPTED");
    if (s === "PREPARING") set.preparingAt = pointAt.get("PREPARING");
    if (s === "OUT_FOR_DELIVERY") set.outForDeliveryAt = pointAt.get("OUT_FOR_DELIVERY");
    if (s === "DELIVERED") set.deliveredAt = pointAt.get("DELIVERED");
  }
  await db.transaction(async (tx) => {
    const tdb = tx as unknown as Database;
    const updated = await tdb
      .update(orders)
      .set(set)
      .where(and(eq(orders.id, order.id), eq(orders.status, order.status)))
      .returning({ id: orders.id });
    if (updated.length === 0) return; // another request advanced it first
    for (const s of sim.newlyReached) {
      await tdb.insert(orderEvents).values({
        id: newId("oe"),
        orderId: order.id,
        status: s,
        source: "simulator",
        createdAt: pointAt.get(s) ?? new Date(),
      });
    }
  });
  const [fresh] = await db.select().from(orders).where(eq(orders.id, order.id)).limit(1);
  return fresh;
}

export async function buildOrderDTO(db: Database, order: Order): Promise<OrderDTO> {
  const items = await db.select().from(orderItems).where(eq(orderItems.orderId, order.id));
  const [restaurant] = await db
    .select({ id: restaurantsTable.id, name: restaurantsTable.name })
    .from(restaurantsTable)
    .where(eq(restaurantsTable.id, order.restaurantId))
    .limit(1);

  const now = new Date();
  const sim = simulateOrder(
    { status: order.status, placedAt: order.placedAt, etaMinutes: order.etaMinutes },
    now,
  );
  const currentIdx = ORDER_STATUS_FLOW.indexOf(order.status as OrderStatus);
  const st = (s: OrderStatus, fallbackAt: Date) => {
    const idx = ORDER_STATUS_FLOW.indexOf(s);
    if (order.status === "CANCELLED") return null;
    if (idx >= 0 && idx <= currentIdx) {
      const persisted = statusTimestamp(order, s);
      return (persisted ?? fallbackAt).toISOString();
    }
    return null;
  };

  const dtoItems = items
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((it: OrderItem) => ({
      dish_id: it.dishId,
      name: it.name,
      quantity: it.quantity,
      price_paise: it.pricePaise,
      line_total_paise: it.pricePaise * it.quantity,
      allergens: it.allergens,
      veg_type: it.vegType,
      ...(it.memberLabel ? { member_label: it.memberLabel } : {}),
    }));

  const timeline =
    order.status === "CANCELLED"
      ? [{ status: "CANCELLED" as OrderStatus, at: (order.cancelledAt ?? order.placedAt).toISOString(), done: true }]
      : ORDER_STATUS_FLOW.map((s) => {
          const idx = ORDER_STATUS_FLOW.indexOf(s);
          const point = sim.timeline.find((p) => p.status === s);
          const at = st(s, point?.at ?? order.placedAt) ?? (point?.at ?? order.placedAt).toISOString();
          return { status: s, at, done: idx <= currentIdx };
        });

  return {
    order_id: order.id,
    status: order.status as OrderStatus,
    restaurant: restaurant ? { restaurant_id: restaurant.id, name: restaurant.name } : null,
    items: dtoItems,
    pricing: pricingWithTotal({
      subtotalPaise: order.subtotalPaise,
      taxPaise: order.taxPaise,
      deliveryFeePaise: order.deliveryFeePaise,
      packagingFeePaise: order.packagingFeePaise,
      discountPaise: order.discountPaise,
      totalPaise: order.totalPaise,
    }),
    eta_minutes: order.etaMinutes,
    placed_at: order.placedAt.toISOString(),
    timeline,
    status_timestamps: {
      PLACED: order.placedAt.toISOString(),
      ACCEPTED: order.acceptedAt?.toISOString() ?? null,
      PREPARING: order.preparingAt?.toISOString() ?? null,
      OUT_FOR_DELIVERY: order.outForDeliveryAt?.toISOString() ?? null,
      DELIVERED: order.deliveredAt?.toISOString() ?? null,
      CANCELLED: order.cancelledAt?.toISOString() ?? null,
    },
    can_cancel: canCancelStatus(order.status),
    cancel_window_note:
      "Cancellation is allowed only while the order is PLACED or ACCEPTED. Once PREPARING or later, it cannot be cancelled.",
    cancelled_at: order.cancelledAt?.toISOString() ?? null,
    cancel_reason: order.cancelReason ?? null,
  };
}

function statusTimestamp(order: Order, s: OrderStatus): Date | null {
  switch (s) {
    case "PLACED":
      return order.placedAt;
    case "ACCEPTED":
      return order.acceptedAt;
    case "PREPARING":
      return order.preparingAt;
    case "OUT_FOR_DELIVERY":
      return order.outForDeliveryAt;
    case "DELIVERED":
      return order.deliveredAt;
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// track / list / cancel
// ---------------------------------------------------------------------------

export async function trackOrder(db: Database, userId: string, orderId?: string): Promise<OrderDTO> {
  let order: Order | undefined;
  if (orderId && orderId.trim()) {
    const [row] = await db
      .select()
      .from(orders)
      .where(and(eq(orders.id, orderId.trim()), eq(orders.userId, userId)))
      .limit(1);
    order = row;
    if (!order) throw new AppError("ORDER_NOT_FOUND", `Order ${orderId} not found`, 404);
  } else {
    const all = await db.select().from(orders).where(eq(orders.userId, userId)).orderBy(desc(orders.placedAt));
    if (all.length === 0) throw new AppError("ORDER_NOT_FOUND", "You have no orders yet.", 404);
    order = all.find((o) => o.status !== "CANCELLED" && o.status !== "DELIVERED") ?? all[0];
  }
  const synced = await syncOrder(db, order);
  return buildOrderDTO(db, synced);
}

export async function orderEventsFor(db: Database, orderId: string) {
  return db.select().from(orderEvents).where(eq(orderEvents.orderId, orderId));
}

export async function listOrderSummaries(db: Database, userId: string, limit = 10) {
  const rows = await db.select().from(orders).where(eq(orders.userId, userId)).orderBy(desc(orders.placedAt)).limit(Math.min(limit, 50));
  const out = [];
  for (const row of rows) {
    const synced = await syncOrder(db, row);
    const [restaurant] = await db
      .select({ id: restaurantsTable.id, name: restaurantsTable.name })
      .from(restaurantsTable)
      .where(eq(restaurantsTable.id, synced.restaurantId))
      .limit(1);
    out.push({
      order_id: synced.id,
      status: synced.status as OrderStatus,
      restaurant: restaurant ? { restaurant_id: restaurant.id, name: restaurant.name } : null,
      total_paise: synced.totalPaise,
      total: paiseToRupees(synced.totalPaise),
      placed_at: synced.placedAt.toISOString(),
      eta_minutes: synced.etaMinutes,
      can_cancel: canCancelStatus(synced.status),
    });
  }
  return out;
}

export async function getOrderHistory(db: Database, userId: string, limit = 5) {
  const summaries = await listOrderSummaries(db, userId, limit);
  const ordersOut = [];
  for (const s of summaries) {
    const items = await db.select().from(orderItems).where(eq(orderItems.orderId, s.order_id));
    ordersOut.push({
      ...s,
      items: items
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((it) => ({
          dish_id: it.dishId,
          name: it.name,
          quantity: it.quantity,
          price_paise: it.pricePaise,
        })),
    });
  }
  return {
    count: ordersOut.length,
    orders: ordersOut,
    note: "Most recent first. Use this for reorders (\"my usual\"). Dishes are re-validated against the current profile when added to the cart.",
  };
}

export async function cancelOrder(
  db: Database,
  userId: string,
  orderId: string,
  reason?: string,
): Promise<OrderDTO> {
  if (!orderId || !orderId.trim()) throw new AppError("ORDER_NOT_FOUND", "order_id is required", 400);
  const [row] = await db
    .select()
    .from(orders)
    .where(and(eq(orders.id, orderId.trim()), eq(orders.userId, userId)))
    .limit(1);
  if (!row) throw new AppError("ORDER_NOT_FOUND", `Order ${orderId} not found`, 404);
  const order = await syncOrder(db, row);

  if (order.status === "CANCELLED") {
    throw new AppError("ORDER_ALREADY_CANCELLED", "This order is already cancelled.", 409);
  }
  if (!canCancelStatus(order.status)) {
    throw new AppError(
      "CANNOT_CANCEL",
      `Order ${order.id} is now ${order.status} and can no longer be cancelled. Cancellation is only allowed while PLACED or ACCEPTED.`,
      409,
      { status: order.status },
    );
  }
  const cancelledAt = new Date();
  const cleanReason = reason ? sanitizeUntrusted(reason, 200) : null;
  await db.transaction(async (tx) => {
    const tdb = tx as unknown as Database;
    const updated = await tdb
      .update(orders)
      .set({ status: "CANCELLED", cancelledAt, cancelReason: cleanReason })
      .where(and(eq(orders.id, order.id), eq(orders.status, order.status)))
      .returning({ id: orders.id });
    if (updated.length === 0) throw new AppError("CANNOT_CANCEL", "Order status changed; please track it again.", 409);
    await tdb.insert(orderEvents).values({
      id: newId("oe"),
      orderId: order.id,
      status: "CANCELLED",
      source: "cancel_order",
      note: cleanReason,
      createdAt: cancelledAt,
    });
  });
  const [fresh] = await db.select().from(orders).where(eq(orders.id, order.id)).limit(1);
  return buildOrderDTO(db, fresh);
}

export { statusOffsets };
