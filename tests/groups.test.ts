import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { groupSessions, profiles } from "@/lib/db/schema";
import {
  addGroupItem,
  cancelGroup,
  createGroup,
  generateShareCode,
  getGroup,
  joinGroup,
  listGroupsForUser,
  lockGroup,
  placeGroupOrder,
  previewGroupOrder,
  removeGroupItem,
  setGroupRestaurant,
  updateGroupItem,
} from "@/lib/commerce/groups";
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

describe("group orders", () => {
  it("share codes are long, base58 and unique", () => {
    const codes = new Set(Array.from({ length: 200 }, () => generateShareCode()));
    expect(codes.size).toBe(200);
    for (const c of codes) {
      expect(c).toHaveLength(22);
      expect(c).toMatch(/^[1-9A-HJ-NP-Za-km-z]+$/);
    }
  });

  it("creates, joins, validates per-member guardrails, locks, previews and places a group order", async () => {
    const created = await createGroup(h.db, h.userIds.a, { restaurantId: "R001", displayName: "<b>Arjun</b>" });
    expect(created.status).toBe("OPEN");
    expect(created.share_code).toHaveLength(22);
    expect(created.restaurant?.restaurant_id).toBe("R001");
    expect(created.viewer).toEqual({ is_member: true, is_host: true, member_id: expect.any(String) });
    expect(created.members).toHaveLength(1);
    expect(created.members[0]!.display_name).toBe("<b>Arjun</b>");

    const code = created.share_code;

    // Joining is idempotent and sanitizes display names.
    const vegJoined = await joinGroup(h.db, code, h.userIds.veg, { displayName: "Ve\u0007g <i>one</i>" });
    expect(vegJoined.members.map((m) => m.role)).toEqual(["host", "member"]);
    expect(vegJoined.members[1]!.display_name).toBe("Ve g <i>one</i>");
    const again = await joinGroup(h.db, code, h.userIds.veg);
    expect(again.members).toHaveLength(2);
    await joinGroup(h.db, code, h.userIds.peanut, { displayName: "Peanut-free" });

    // Non-members cannot add items.
    await expectCode(addGroupItem(h.db, code, h.userIds.b, "D0003"), "NOT_GROUP_MEMBER");

    // Veg member cannot add non-veg or egg dishes; host (nonveg) can.
    await expectCode(addGroupItem(h.db, code, h.userIds.veg, "D0002"), "DIET_CONFLICT");
    await expectCode(addGroupItem(h.db, code, h.userIds.veg, "D0005"), "DIET_CONFLICT");
    // Peanut-allergic member cannot add Peanut Chaat.
    await expectCode(addGroupItem(h.db, code, h.userIds.peanut, "D0004"), "ALLERGEN_CONFLICT");

    // Valid adds attributed to each member.
    await addGroupItem(h.db, code, h.userIds.a, "D0002"); // Chicken Biryani 300
    await addGroupItem(h.db, code, h.userIds.veg, "D0001"); // Paneer Tikka 250
    let view = await addGroupItem(h.db, code, h.userIds.peanut, "D0003", 1); // Jain Dal 180
    expect(view.items).toHaveLength(3);
    expect(view.items.find((i) => i.dish_id === "D0002")!.member_name).toBe("<b>Arjun</b>");

    // Increment merges into one line per member+dish.
    view = await addGroupItem(h.db, code, h.userIds.a, "D0002", 1);
    expect(view.items.filter((i) => i.member_id === view.members[0]!.member_id)).toHaveLength(1);
    expect(view.items.find((i) => i.dish_id === "D0002")!.quantity).toBe(2);
    // Reduce back to one.
    const chickenItem = view.items.find((i) => i.dish_id === "D0002")!;
    view = await updateGroupItem(h.db, code, h.userIds.a, chickenItem.item_id, 1);
    expect(view.items.find((i) => i.dish_id === "D0002")!.quantity).toBe(1);

    // A member cannot edit or remove someone else's item, but the host can remove any item.
    const vegItem = view.items.find((i) => i.dish_id === "D0001")!;
    await expectCode(updateGroupItem(h.db, code, h.userIds.peanut, vegItem.item_id, 2), "GROUP_ITEM_NOT_FOUND");
    await expectCode(removeGroupItem(h.db, code, h.userIds.peanut, vegItem.item_id), "GROUP_ITEM_NOT_FOUND");
    view = await removeGroupItem(h.db, code, h.userIds.a, vegItem.item_id);
    expect(view.items.find((i) => i.dish_id === "D0001")).toBeUndefined();
    view = await addGroupItem(h.db, code, h.userIds.veg, "D0001");

    // Per-member subtotals and viewer-scoped budget flags.
    const hostView = view.members.find((m) => m.role === "host")!;
    expect(hostView.subtotal).toBe(300);
    expect(hostView.is_you).toBe(false); // view was returned to the veg member's request
    expect(hostView.budget_paise).toBeNull();
    const vegView = view.members.find((m) => m.display_name === "Ve g <i>one</i>")!;
    expect(vegView.subtotal).toBe(250);
    expect(vegView.is_you).toBe(true);
    expect(vegView.budget_paise).toBe(50000); // own budget is visible
    expect(vegView.over_budget).toBe(false);

    // Pricing: subtotal 730, tax 5% = 36.50, delivery waived (subtotal >= 500), total 766.50.
    expect(view.pricing).toMatchObject({ subtotalPaise: 73000, taxPaise: 3650, deliveryFeePaise: 0, totalPaise: 76650, total: 766.5 });

    // Restaurant cannot change once items exist; only the host can edit the group.
    await expectCode(setGroupRestaurant(h.db, code, h.userIds.a, "R003"), "GROUP_NOT_EMPTY");
    await expectCode(setGroupRestaurant(h.db, code, h.userIds.veg, "R003"), "NOT_GROUP_HOST");
    await expectCode(lockGroup(h.db, code, h.userIds.veg), "NOT_GROUP_HOST");

    // Host locks; items are frozen.
    const locked = await lockGroup(h.db, code, h.userIds.a);
    expect(locked.status).toBe("LOCKED");
    await expectCode(addGroupItem(h.db, code, h.userIds.veg, "D0003"), "GROUP_NOT_OPEN");
    await expectCode(removeGroupItem(h.db, code, h.userIds.a, locked.items[0]!.item_id), "GROUP_NOT_OPEN");

    // Re-validation against a member's *current* profile at preview time.
    await h.db.update(profiles).set({ allergens: ["dairy"] }).where(eq(profiles.userId, h.userIds.veg));
    await expectCode(previewGroupOrder(h.db, code, h.userIds.a), "GROUP_ITEM_INVALID");
    await expectCode(placeGroupOrder(h.db, code, h.userIds.a, ""), "CONFIRMATION_REQUIRED");
    await h.db.update(profiles).set({ allergens: [] }).where(eq(profiles.userId, h.userIds.veg));

    await expectCode(previewGroupOrder(h.db, code, h.userIds.veg), "NOT_GROUP_HOST");
    const preview = await previewGroupOrder(h.db, code, h.userIds.a);
    expect(preview.confirmation_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(preview.pricing.totalPaise).toBe(76650);
    expect(preview.flags.requires_high_value_confirmation).toBe(false);
    expect(preview.flags.over_budget).toBe(true); // host budget is ₹500, group total ₹786.50
    expect(preview.flags.over_budget_by_paise).toBe(76650 - 50000);
    expect(preview.eta_minutes).toBeGreaterThan(0);

    // Only the host can place; bogus confirmation fails.
    await expectCode(placeGroupOrder(h.db, code, h.userIds.veg, preview.confirmation_id), "NOT_GROUP_HOST");
    await expectCode(placeGroupOrder(h.db, code, h.userIds.a, "not-a-real-confirmation"), "CONFIRMATION_NOT_FOUND");

    const order = await placeGroupOrder(h.db, code, h.userIds.a, preview.confirmation_id);
    expect(order.status).toBe("PLACED");
    expect(order.pricing.totalPaise).toBe(76650);
    expect(order.items).toHaveLength(3);
    const labels = order.items.map((i) => i.member_label).filter(Boolean);
    expect(labels).toEqual(expect.arrayContaining(["<b>Arjun</b>", "Ve g <i>one</i>", "Peanut-free"]));
    expect(order.restaurant?.restaurant_id).toBe("R001");

    // Group is now ORDERED and locked in.
    const after = await getGroup(h.db, code, h.userIds.a);
    expect(after.status).toBe("ORDERED");
    expect(after.order_id).toBe(order.order_id);
    await expectCode(placeGroupOrder(h.db, code, h.userIds.a, preview.confirmation_id), "GROUP_ALREADY_ORDERED");
    await expectCode(previewGroupOrder(h.db, code, h.userIds.a), "GROUP_ALREADY_ORDERED");
    await expectCode(joinGroup(h.db, code, h.userIds.jain), "GROUP_CLOSED");
    await expectCode(cancelGroup(h.db, code, h.userIds.a), "GROUP_ALREADY_ORDERED");

    // The placed order flows through the normal tracking pipeline.
    const listed = await listGroupsForUser(h.db, h.userIds.veg);
    expect(listed.some((g) => g.share_code === code && g.status === "ORDERED")).toBe(true);
  });

  it("re-validates at lock time and reports offending members", async () => {
    const g = await createGroup(h.db, h.userIds.a, { restaurantId: "R001" });
    await joinGroup(h.db, g.share_code, h.userIds.peanut);
    await addGroupItem(h.db, g.share_code, h.userIds.peanut, "D0003");
    await addGroupItem(h.db, g.share_code, h.userIds.a, "D0002");
    // Host adds Peanut Chaat while not allergic; then the host's profile gains a peanut allergy.
    await addGroupItem(h.db, g.share_code, h.userIds.a, "D0004");
    await h.db.update(profiles).set({ allergens: ["peanut"] }).where(eq(profiles.userId, h.userIds.a));
    try {
      await lockGroup(h.db, g.share_code, h.userIds.a);
      throw new Error("expected GROUP_ITEM_INVALID");
    } catch (err: unknown) {
      const e = err as { code?: string; details?: { problems?: Array<{ code: string; dish_id: string }> } };
      expect(e.code).toBe("GROUP_ITEM_INVALID");
      expect(e.details?.problems?.some((p) => p.code === "ALLERGEN_CONFLICT" && p.dish_id === "D0004")).toBe(true);
    }
    await h.db.update(profiles).set({ allergens: [] }).where(eq(profiles.userId, h.userIds.a));
    const locked = await lockGroup(h.db, g.share_code, h.userIds.a);
    expect(locked.status).toBe("LOCKED");
  });

  it("requires a second explicit confirmation for group totals above ₹2,000 and supersedes old previews", async () => {
    const g = await createGroup(h.db, h.userIds.b, { restaurantId: "R003" });
    const code = g.share_code;
    await addGroupItem(h.db, code, h.userIds.b, "D0008", 6); // 6 x ₹350 = ₹2,100
    await expectCode(previewGroupOrder(h.db, code, h.userIds.b), "GROUP_NOT_LOCKED");
    await lockGroup(h.db, code, h.userIds.b);

    const first = await previewGroupOrder(h.db, code, h.userIds.b);
    const second = await previewGroupOrder(h.db, code, h.userIds.b);
    expect(second.confirmation_id).not.toBe(first.confirmation_id);
    expect(second.flags.requires_high_value_confirmation).toBe(true);
    // Pricing: ₹2100 subtotal, 5% tax ₹105, delivery waived (>= ₹500), total ₹2205.
    expect(second.pricing).toMatchObject({ subtotalPaise: 210000, taxPaise: 10500, deliveryFeePaise: 0, totalPaise: 220500 });

    await expectCode(placeGroupOrder(h.db, code, h.userIds.b, first.confirmation_id, { confirmHighValue: true }), "CONFIRMATION_NOT_ACTIVE");
    await expectCode(placeGroupOrder(h.db, code, h.userIds.b, second.confirmation_id), "HIGH_VALUE_CONFIRMATION_REQUIRED");
    // Still locked and the same confirmation remains usable for the explicit retry.
    expect((await getGroup(h.db, code, h.userIds.b)).status).toBe("LOCKED");
    const order = await placeGroupOrder(h.db, code, h.userIds.b, second.confirmation_id, { confirmHighValue: true });
    expect(order.pricing.totalPaise).toBe(220500);
    expect(order.status).toBe("PLACED");
  });

  it("expires and cancels groups, after which edits and previews are rejected", async () => {
    const g = await createGroup(h.db, h.userIds.a, { restaurantId: "R001" });
    const code = g.share_code;
    await joinGroup(h.db, code, h.userIds.veg);
    await addGroupItem(h.db, code, h.userIds.veg, "D0003");
    await expectCode(cancelGroup(h.db, code, h.userIds.veg), "NOT_GROUP_HOST");
    const cancelled = await cancelGroup(h.db, code, h.userIds.a);
    expect(cancelled.status).toBe("CANCELLED");
    await expectCode(addGroupItem(h.db, code, h.userIds.a, "D0002"), "GROUP_CLOSED");
    await expectCode(lockGroup(h.db, code, h.userIds.a), "GROUP_CLOSED");
    await expectCode(cancelGroup(h.db, code, h.userIds.a), "GROUP_ALREADY_CANCELLED");
    await expectCode(joinGroup(h.db, code, h.userIds.b), "GROUP_CLOSED");

    const g2 = await createGroup(h.db, h.userIds.a, { restaurantId: "R001" });
    await addGroupItem(h.db, g2.share_code, h.userIds.a, "D0003");
    await lockGroup(h.db, g2.share_code, h.userIds.a);
    await h.db
      .update(groupSessions)
      .set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(groupSessions.id, g2.group_id));
    const expired = await getGroup(h.db, g2.share_code, h.userIds.a);
    expect(expired.status).toBe("CANCELLED");
    expect(expired.is_expired).toBe(true);
    await expectCode(previewGroupOrder(h.db, g2.share_code, h.userIds.a), "GROUP_CLOSED");
    await expectCode(placeGroupOrder(h.db, g2.share_code, h.userIds.a, "x"), "GROUP_CLOSED");
    await expectCode(joinGroup(h.db, g2.share_code, h.userIds.b), "GROUP_EXPIRED");
  });

  it("rejects closed restaurants and host-only restaurant changes", async () => {
    await expectCode(createGroup(h.db, h.userIds.a, { restaurantId: "R002" }), "RESTAURANT_CLOSED");
    const g = await createGroup(h.db, h.userIds.a, {});
    expect(g.restaurant).toBeNull();
    await joinGroup(h.db, g.share_code, h.userIds.veg);
    await expectCode(addGroupItem(h.db, g.share_code, h.userIds.a, "D0003"), "GROUP_NO_RESTAURANT");
    await expectCode(setGroupRestaurant(h.db, g.share_code, h.userIds.veg, "R001"), "NOT_GROUP_HOST");
    await expectCode(setGroupRestaurant(h.db, g.share_code, h.userIds.a, "R002"), "RESTAURANT_CLOSED");
    const updated = await setGroupRestaurant(h.db, g.share_code, h.userIds.a, "R001");
    expect(updated.restaurant?.restaurant_id).toBe("R001");
    expect(updated.can_add_items).toBe(true);

    // Non-member view still works but carries no member privileges.
    const strangerView = await getGroup(h.db, g.share_code, h.userIds.b);
    expect(strangerView.viewer).toEqual({ is_member: false, is_host: false, member_id: null });
    expect(strangerView.members.some((m) => m.is_you)).toBe(false);
    await expectCode(addGroupItem(h.db, g.share_code, h.userIds.b, "D0003"), "NOT_GROUP_MEMBER");
  });
});
