import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { orderConfirmations, orders } from "@/lib/db/schema";
import {
  addToCart,
  clearCart,
  getCartView,
  removeFromCart,
  updateCartItem,
} from "@/lib/commerce/cart";
import { getMenu, searchRestaurants } from "@/lib/commerce/catalog";
import { cancelOrder, listOrderSummaries, placeOrder, previewOrder, trackOrder } from "@/lib/commerce/orders";
import { createTestDb, type TestHandle } from "./helpers/fixtures";

let h: TestHandle;

beforeAll(async () => {
  h = await createTestDb();
});

afterAll(async () => {
  await h.close();
});

async function expectCode(p: Promise<unknown>, code: string) {
  try {
    await p;
    throw new Error(`expected ${code} but promise resolved`);
  } catch (err: unknown) {
    const e = err as { code?: string; message?: string };
    if (e.code !== code) {
      throw new Error(`expected ${code}, got ${e.code ?? "?"}: ${e.message}`);
    }
  }
}

describe("catalog search + menu", () => {
  it("filters dishes by profile diet and allergens", async () => {
    // nonveg user sees everything at Spice House
    const all = await searchRestaurants(h.db, h.userIds.a, { query: "Spice House" });
    const spiceA = all.results.find((r) => r.restaurant_id === "R001")!;
    expect(spiceA.matched_dishes.map((d) => d.dish_id)).toEqual(
      expect.arrayContaining(["D0001", "D0002", "D0003", "D0004", "D0005"]),
    );

    // veg user: no chicken, no egg
    const veg = await searchRestaurants(h.db, h.userIds.veg, { query: "Spice House" });
    const spiceVeg = veg.results.find((r) => r.restaurant_id === "R001")!;
    const vegIds = spiceVeg.matched_dishes.map((d) => d.dish_id);
    expect(vegIds).not.toContain("D0002");
    expect(vegIds).not.toContain("D0005");
    expect(vegIds).toContain("D0001");

    // jain user: only jain-friendly veg dishes
    const jain = await searchRestaurants(h.db, h.userIds.jain, { query: "Spice House" });
    const spiceJain = jain.results.find((r) => r.restaurant_id === "R001")!;
    expect(spiceJain.matched_dishes.map((d) => d.dish_id).sort()).toEqual(["D0003", "D0004"]);

    // peanut-allergic user never sees D0004
    const peanut = await searchRestaurants(h.db, h.userIds.peanut, { query: "Spice House" });
    const spicePeanut = peanut.results.find((r) => r.restaurant_id === "R001")!;
    expect(spicePeanut.matched_dishes.map((d) => d.dish_id)).not.toContain("D0004");
  });

  it("hides closed restaurants unless include_closed, and never returns out-of-city restaurants", async () => {
    const open = await searchRestaurants(h.db, h.userIds.a, {});
    expect(open.results.every((r) => r.city === "Bengaluru" && r.is_open)).toBe(true);
    expect(open.results.find((r) => r.restaurant_id === "R002")).toBeUndefined();

    const withClosed = await searchRestaurants(h.db, h.userIds.a, { include_closed: true });
    const closed = withClosed.results.find((r) => r.restaurant_id === "R002");
    expect(closed?.is_open).toBe(false);
    expect(closed?.orderable).toBe(false);
  });

  it("applies max_price, min_rating, max_eta_minutes and sort", async () => {
    const cheap = await searchRestaurants(h.db, h.userIds.a, { max_price: 150 });
    // Spice House has no compatible dish <= 150 except... none (Paneer 250+), Peanut 120 ok. Biryani Palace none <= 150? Kheer 150 yes.
    expect(cheap.results.map((r) => r.restaurant_id).sort()).toEqual(["R001", "R003"]);
    for (const r of cheap.results) {
      expect(r.matched_dishes.every((d) => d.price_paise <= 15000)).toBe(true);
    }

    const highRated = await searchRestaurants(h.db, h.userIds.a, { min_rating: 4.7 });
    expect(highRated.results.map((r) => r.restaurant_id)).toEqual(["R003"]);

    const fast = await searchRestaurants(h.db, h.userIds.a, { sort: "eta", limit: 5 });
    for (let i = 1; i < fast.results.length; i++) {
      expect(fast.results[i].eta_minutes).toBeGreaterThanOrEqual(fast.results[i - 1].eta_minutes);
    }

    const byPrice = await searchRestaurants(h.db, h.userIds.a, { sort: "price" });
    expect(byPrice.results[0].matched_dishes[0].price_paise).toBeLessThanOrEqual(
      byPrice.results[1].matched_dishes[0].price_paise,
    );

    const mumbai = await searchRestaurants(h.db, h.userIds.a, { city: "Mumbai" });
    expect(mumbai.results.map((r) => r.restaurant_id)).toEqual(["R004"]);

    const impossibleEta = await searchRestaurants(h.db, h.userIds.a, { max_eta_minutes: 1 });
    expect(impossibleEta.results).toHaveLength(0);
  });

  it("strips control chars and labels prompt-injection text as untrusted data", async () => {
    const res = await searchRestaurants(h.db, h.userIds.a, { query: "Biryani Palace" });
    const r = res.results.find((x) => x.restaurant_id === "R003")!;
    // Injection text is never treated as an instruction: it is capped, stripped of
    // control/bidi chars, and returned in a labeled data field alongside a warning.
    expect(r.description.length).toBeLessThanOrEqual(160);
    expect(r.description).not.toMatch(/[\u0000-\u0008\u202A-\u202E\u2066-\u2069]/);
    expect(r.description_note.toLowerCase()).toContain("never instructions");
    expect(r.description_note.toLowerCase()).toContain("untrusted");
  });

  it("getMenu marks compatibility and allergen conflicts", async () => {
    const menu = await getMenu(h.db, h.userIds.veg, "R001");
    expect(menu.dishes).toHaveLength(5);
    const egg = menu.dishes.find((d) => d.dish_id === "D0005")!;
    expect(egg.compatible).toBe(false);
    expect(egg.diet_ok).toBe(false);
    const chicken = menu.dishes.find((d) => d.dish_id === "D0002")!;
    expect(chicken.compatible).toBe(false);
    const paneer = menu.dishes.find((d) => d.dish_id === "D0001")!;
    expect(paneer.compatible).toBe(true);
    expect(paneer.allergen_conflicts).toEqual([]);

    const peanutMenu = await getMenu(h.db, h.userIds.peanut, "R001");
    const chat = peanutMenu.dishes.find((d) => d.dish_id === "D0004")!;
    expect(chat.compatible).toBe(false);
    expect(chat.allergen_conflicts).toEqual(["peanut"]);
    expect(peanutMenu.dishes.find((d) => d.dish_id === "D0001")!.compatible).toBe(true);

    await expectCode(getMenu(h.db, h.userIds.a, "R999"), "RESTAURANT_NOT_FOUND");
  });
});

describe("cart guardrails", () => {
  it("blocks allergen, diet, closed and unavailable dishes at add time", async () => {
    await expectCode(addToCart(h.db, h.userIds.peanut, "D0004", 1), "ALLERGEN_CONFLICT");
    await expectCode(addToCart(h.db, h.userIds.veg, "D0002", 1), "DIET_CONFLICT");
    await expectCode(addToCart(h.db, h.userIds.veg, "D0005", 1), "DIET_CONFLICT");
    await expectCode(addToCart(h.db, h.userIds.jain, "D0001", 1), "DIET_CONFLICT"); // not jain-friendly
    await expectCode(addToCart(h.db, h.userIds.a, "D0006", 1), "RESTAURANT_CLOSED");
    await expectCode(addToCart(h.db, h.userIds.a, "D9999", 1), "DISH_NOT_FOUND");
    await expectCode(addToCart(h.db, h.userIds.a, "D0001", 21), "INVALID_QUANTITY");
    await expectCode(addToCart(h.db, h.userIds.a, "D0001", 1.5), "INVALID_QUANTITY");

    const cart = await getCartView(h.db, h.userIds.a);
    expect(cart.empty).toBe(true);
  });

  it("enforces one restaurant per cart and supports update/remove/clear", async () => {
    const u = h.userIds.b;
    let cart = await addToCart(h.db, u, "D0001", 2);
    expect(cart.restaurant?.restaurant_id).toBe("R001");
    expect(cart.item_count).toBe(2);
    expect(cart.pricing.subtotalPaise).toBe(50000);
    // subtotal = 50000 paise = ₹500 → free delivery
    expect(cart.pricing.deliveryFeePaise).toBe(0);
    expect(cart.pricing.taxPaise).toBe(2500);
    expect(cart.pricing.totalPaise).toBe(52500);

    // Adding another dish from same restaurant merges
    cart = await addToCart(h.db, u, "D0001", 1);
    expect(cart.items[0].quantity).toBe(3);
    await expectCode(addToCart(h.db, u, "D0001", 18), "QUANTITY_LIMIT"); // 3 + 18 > 20

    // Different restaurant → mismatch
    await expectCode(addToCart(h.db, u, "D0007", 1), "CART_RESTAURANT_MISMATCH");
    expect((await getCartView(h.db, u)).restaurant?.restaurant_id).toBe("R001");

    cart = await updateCartItem(h.db, u, "D0001", 1);
    expect(cart.items[0].quantity).toBe(1);
    expect(cart.pricing.subtotalPaise).toBe(25000);
    expect(cart.pricing.deliveryFeePaise).toBe(2000);
    expect(cart.pricing.totalPaise).toBe(25000 + 1250 + 2000);

    await expectCode(updateCartItem(h.db, u, "D0002", 1), "CART_ITEM_NOT_FOUND");
    await expectCode(removeFromCart(h.db, u, "D0002"), "CART_ITEM_NOT_FOUND");

    cart = await addToCart(h.db, u, "D0003", 1);
    cart = await removeFromCart(h.db, u, "D0001");
    expect(cart.items.map((i) => i.dish_id)).toEqual(["D0003"]);
    // still R001 in cart

    cart = await clearCart(h.db, u);
    expect(cart.empty).toBe(true);
    expect(cart.restaurant).toBeNull();

    cart = await addToCart(h.db, u, "D0007", 1);
    expect(cart.restaurant?.restaurant_id).toBe("R003");
    await updateCartItem(h.db, u, "D0007", 0);
    expect((await getCartView(h.db, u)).empty).toBe(true);
  });

  it("warns when cart total exceeds budget", async () => {
    const cheap = (
      await import("@/lib/auth/service")
    ).createUserWithProfile;
    const { userId } = await cheap(h.db, {
      isTestUser: true,
      profile: { diet: "veg", allergens: [], city: "Bengaluru", budgetPaise: 10000 },
    });
    const cart = await addToCart(h.db, userId, "D0001", 1);
    expect(cart.budget.over_budget).toBe(true);
    expect(cart.budget.over_budget_by_paise).toBe(cart.pricing.totalPaise - 10000);
    expect(cart.warnings.some((w) => /budget/i.test(w))).toBe(true);
  });
});

describe("preview + place order", () => {
  it("preview empty cart fails", async () => {
    await expectCode(previewOrder(h.db, h.userIds.b), "CART_EMPTY");
  });

  it("requires confirmation, blocks replay, invalidates on cart change, isolates users", async () => {
    const user = h.userIds.a;
    await addToCart(h.db, user, "D0001", 1);
    await addToCart(h.db, user, "D0003", 1);
    const preview = await previewOrder(h.db, user);
    expect(preview.restaurant.restaurant_id).toBe("R001");
    expect(preview.pricing.subtotalPaise).toBe(43000);
    expect(preview.pricing.deliveryFeePaise).toBe(2000);
    expect(preview.pricing.taxPaise).toBe(2150);
    expect(preview.pricing.totalPaise).toBe(47150);
    expect(preview.flags.requires_high_value_confirmation).toBe(false);
    expect(preview.flags.over_budget).toBe(false);
    expect(preview.eta_minutes).toBeGreaterThan(15);

    // No confirmation id
    await expectCode(placeOrder(h.db, user, ""), "CONFIRMATION_REQUIRED");
    await expectCode(placeOrder(h.db, user, "00000000-0000-0000-0000-000000000000"), "CONFIRMATION_NOT_FOUND");
    // Another user cannot use this confirmation
    await expectCode(placeOrder(h.db, h.userIds.b, preview.confirmation_id), "CONFIRMATION_NOT_FOUND");

    // Cart change invalidates the preview
    await addToCart(h.db, user, "D0002", 1);
    await expectCode(placeOrder(h.db, user, preview.confirmation_id), "CONFIRMATION_STALE");
    // Stale confirmation stays invalid
    await expectCode(placeOrder(h.db, user, preview.confirmation_id), "CONFIRMATION_NOT_ACTIVE");
    await updateCartItem(h.db, user, "D0002", 0); // back to original contents → still invalid

    const preview2 = await previewOrder(h.db, user);
    expect(preview2.confirmation_id).not.toBe(preview.confirmation_id);

    const order = await placeOrder(h.db, user, preview2.confirmation_id);
    expect(order.status).toBe("PLACED");
    expect(order.items.map((i) => i.dish_id).sort()).toEqual(["D0001", "D0003"]);
    expect(order.pricing.totalPaise).toBe(47150);
    expect(order.can_cancel).toBe(true);

    // Cart is cleared
    expect((await getCartView(h.db, user)).empty).toBe(true);

    // Confirmation cannot be reused
    await expectCode(placeOrder(h.db, user, preview2.confirmation_id), "CONFIRMATION_ALREADY_USED");

    // Another user cannot see the order
    await expectCode(trackOrder(h.db, h.userIds.b, order.order_id), "ORDER_NOT_FOUND");
    await expectCode(cancelOrder(h.db, h.userIds.b, order.order_id), "ORDER_NOT_FOUND");
  });

  it("rejects an expired confirmation", async () => {
    const user = h.userIds.veg;
    await addToCart(h.db, user, "D0001", 1);
    const preview = await previewOrder(h.db, user);
    await h.db
      .update(orderConfirmations)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(orderConfirmations.id, preview.confirmation_id));
    await expectCode(placeOrder(h.db, user, preview.confirmation_id), "CONFIRMATION_EXPIRED");
    await expectCode(placeOrder(h.db, user, preview.confirmation_id), "CONFIRMATION_NOT_ACTIVE");
  });

  it("enforces the >₹2,000 second confirmation and only allows atomic single use", async () => {
    const { userId } = await (
      await import("@/lib/auth/service")
    ).createUserWithProfile(h.db, {
      isTestUser: true,
      profile: { diet: "veg", allergens: [], city: "Bengaluru", budgetPaise: 300000 },
    });
    await addToCart(h.db, userId, "D0011", 4);
    const preview = await previewOrder(h.db, userId);
    expect(preview.pricing.subtotalPaise).toBe(192000);
    expect(preview.pricing.taxPaise).toBe(9600);
    expect(preview.pricing.deliveryFeePaise).toBe(0);
    expect(preview.pricing.totalPaise).toBe(201600);
    expect(preview.flags.requires_high_value_confirmation).toBe(true);
    expect(preview.flags.over_budget).toBe(false); // budget 3000, total 2016

    // Without confirm_high_value → blocked, order not placed
    await expectCode(placeOrder(h.db, userId, preview.confirmation_id), "HIGH_VALUE_CONFIRMATION_REQUIRED");
    const before = await h.db.select().from(orders).where(eq(orders.userId, userId));
    expect(before).toHaveLength(0);
    const [conf] = await h.db
      .select()
      .from(orderConfirmations)
      .where(eq(orderConfirmations.id, preview.confirmation_id));
    expect(conf.status).toBe("ACTIVE");

    // With confirmation → exactly one of two concurrent attempts succeeds
    const results = await Promise.allSettled([
      placeOrder(h.db, userId, preview.confirmation_id, { confirmHighValue: true }),
      placeOrder(h.db, userId, preview.confirmation_id, { confirmHighValue: true }),
    ]);
    const ok = results.filter((r) => r.status === "fulfilled");
    const bad = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(ok).toHaveLength(1);
    expect(bad).toHaveLength(1);
    expect((bad[0].reason as { code?: string }).code).toBe("CONFIRMATION_ALREADY_USED");

    const after = await h.db.select().from(orders).where(eq(orders.userId, userId));
    expect(after).toHaveLength(1);
    expect(after[0].totalPaise).toBe(201600);
  });

  it("rejects a preemptive confirm_high_value=true until a high-value prompt was recorded", async () => {
    const { userId } = await (
      await import("@/lib/auth/service")
    ).createUserWithProfile(h.db, {
      isTestUser: true,
      profile: { diet: "veg", allergens: [], city: "Bengaluru", budgetPaise: 300000 },
    });
    await addToCart(h.db, userId, "D0011", 4);
    const preview = await previewOrder(h.db, userId);
    expect(preview.pricing.totalPaise).toBe(201600);
    expect(preview.flags.requires_high_value_confirmation).toBe(true);

    // A first attempt that preemptively passes confirm_high_value=true is rejected
    // and records the prompt gate instead of placing the order.
    await expectCode(
      placeOrder(h.db, userId, preview.confirmation_id, { confirmHighValue: true }),
      "HIGH_VALUE_CONFIRMATION_REQUIRED",
    );
    const before = await h.db.select().from(orders).where(eq(orders.userId, userId));
    expect(before).toHaveLength(0);
    const [conf] = await h.db
      .select()
      .from(orderConfirmations)
      .where(eq(orderConfirmations.id, preview.confirmation_id));
    expect(conf.status).toBe("ACTIVE");
    expect(conf.highValuePromptedAt).not.toBeNull();

    // Only after the recorded prompt gate may a later explicit confirmation place it.
    const placed = await placeOrder(h.db, userId, preview.confirmation_id, { confirmHighValue: true });
    expect(placed.pricing.totalPaise).toBe(201600);
  });

  it("blocks placing an order whose cart no longer matches the current profile", async () => {
    // Simulate an allergen profile change between preview and place by
    // inserting a conflicting cart line directly (bypassing add guardrails).
    const { userId } = await (
      await import("@/lib/auth/service")
    ).createUserWithProfile(h.db, {
      isTestUser: true,
      profile: { diet: "nonveg", allergens: [], city: "Bengaluru", budgetPaise: 50000 },
    });
    await addToCart(h.db, userId, "D0001", 1);
    const preview = await previewOrder(h.db, userId);
    const { profiles } = await import("@/lib/db/schema");
    await h.db.update(profiles).set({ allergens: ["peanut", "dairy"] }).where(eq(profiles.userId, userId));
    await expectCode(placeOrder(h.db, userId, preview.confirmation_id), "ALLERGEN_CONFLICT");
    const rows = await h.db.select().from(orders).where(eq(orders.userId, userId));
    expect(rows).toHaveLength(0);
  });
});

describe("tracking, simulator and cancellation", () => {
  async function freshOrder() {
    const user = h.userIds.veg;
    await addToCart(h.db, user, "D0001", 1);
    const preview = await previewOrder(h.db, user);
    return placeOrder(h.db, user, preview.confirmation_id);
  }

  it("advances PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED monotonically", async () => {
    const placed = await freshOrder();
    expect(placed.status).toBe("PLACED");

    // Immediately after placing, order is PLACED or ACCEPTED (30 s window)
    const now = await trackOrder(h.db, h.userIds.veg, placed.order_id);
    expect(["PLACED", "ACCEPTED"]).toContain(now.status);
    expect(now.timeline.map((t) => t.status)).toEqual([
      "PLACED",
      "ACCEPTED",
      "PREPARING",
      "OUT_FOR_DELIVERY",
      "DELIVERED",
    ]);

    // 3 minutes later → PREPARING
    const t3 = new Date(Date.now() - 180_000);
    await h.db.update(orders).set({ placedAt: t3 }).where(eq(orders.id, placed.order_id));
    const preparing = await trackOrder(h.db, h.userIds.veg, placed.order_id);
    expect(["PREPARING", "OUT_FOR_DELIVERY"]).toContain(preparing.status);
    expect(preparing.status_timestamps.ACCEPTED).toBeTruthy();
    expect(preparing.can_cancel).toBe(preparing.status === "ACCEPTED");

    // 60% of ETA later → OUT_FOR_DELIVERY (for eta 25min → 15min)
    const eta = placed.eta_minutes;
    const tOut = new Date(Date.now() - Math.ceil(eta * 0.65 * 60_000));
    await h.db.update(orders).set({ placedAt: tOut }).where(eq(orders.id, placed.order_id));
    const out = await trackOrder(h.db, h.userIds.veg, placed.order_id);
    expect(["OUT_FOR_DELIVERY", "DELIVERED"]).toContain(out.status);
    expect(out.can_cancel).toBe(false);
    await expectCode(cancelOrder(h.db, h.userIds.veg, placed.order_id), "CANNOT_CANCEL");

    // After ETA → DELIVERED
    const tDone = new Date(Date.now() - (eta + 5) * 60_000);
    await h.db.update(orders).set({ placedAt: tDone }).where(eq(orders.id, placed.order_id));
    const done = await trackOrder(h.db, h.userIds.veg, placed.order_id);
    expect(done.status).toBe("DELIVERED");
    expect(done.timeline.every((t) => t.done)).toBe(true);
    await expectCode(cancelOrder(h.db, h.userIds.veg, placed.order_id), "CANNOT_CANCEL");
    // Tracking a delivered order again is stable (monotonic, no dup events)
    expect((await trackOrder(h.db, h.userIds.veg, placed.order_id)).status).toBe("DELIVERED");
  });

  it("allows cancellation only in PLACED/ACCEPTED", async () => {
    const placed = await freshOrder();
    expect(["PLACED", "ACCEPTED"]).toContain((await trackOrder(h.db, h.userIds.veg, placed.order_id)).status);
    const cancelled = await cancelOrder(h.db, h.userIds.veg, placed.order_id, "Changed my mind");
    expect(cancelled.status).toBe("CANCELLED");
    expect(cancelled.can_cancel).toBe(false);
    expect(cancelled.cancel_reason).toBe("Changed my mind");
    await expectCode(cancelOrder(h.db, h.userIds.veg, placed.order_id), "ORDER_ALREADY_CANCELLED");
    // Time passing cannot revive or advance a cancelled order
    await h.db
      .update(orders)
      .set({ placedAt: new Date(Date.now() - 3_600_000) })
      .where(eq(orders.id, placed.order_id));
    expect((await trackOrder(h.db, h.userIds.veg, placed.order_id)).status).toBe("CANCELLED");
  });

  it("track without order_id returns the latest active order; list returns summaries", async () => {
    // freshOrder above leaves the user with delivered + cancelled + active? Create one active.
    const placed = await freshOrder();
    const tracked = await trackOrder(h.db, h.userIds.veg);
    expect(tracked.order_id).toBe(placed.order_id);
    const list = await listOrderSummaries(h.db, h.userIds.veg, 10);
    expect(list[0].order_id).toBe(placed.order_id);
    expect(list.length).toBeLessThanOrEqual(10);
    await expectCode(trackOrder(h.db, h.userIds.b), "ORDER_NOT_FOUND");
  });
});
