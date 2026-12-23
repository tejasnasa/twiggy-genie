import { randomBytes, randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import type { Database } from "@/lib/db/client";
import {
  dishes,
  groupItems,
  groupMembers,
  groupSessions,
  orderConfirmations,
  orderEvents,
  orderItems,
  orders,
  profiles,
  restaurants as restaurantsTable,
  users,
  type PricingBreakdown,
} from "@/lib/db/schema";

type GroupSession = typeof groupSessions.$inferSelect;
type GroupMember = typeof groupMembers.$inferSelect;
import { newId, sha256 } from "@/lib/auth/service";
import { computeEtaMinutes } from "@/lib/domain/eta";
import { checkDishForProfile, type Diet } from "@/lib/domain/guardrails";
import {
  HIGH_VALUE_THRESHOLD_PAISE,
  paiseToRupees,
  priceCart,
  requiresHighValueConfirmation,
} from "@/lib/domain/pricing";
import { sanitizeDisplayName } from "@/lib/domain/sanitize";
import { AppError } from "@/lib/errors";
import { buildOrderDTO, type OrderDTO } from "./orders";
import { loadUserContext } from "./context";

const MAX_GROUP_MEMBERS = 12;
const MAX_GROUP_ITEM_QTY = 20;
const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

export function groupTtlSeconds(): number {
  const v = Number(process.env.GROUP_TTL_SECONDS ?? 7200);
  return Number.isFinite(v) && v > 0 ? v : 7200;
}

function confirmTtlSeconds(): number {
  const v = Number(process.env.CONFIRM_TTL_SECONDS ?? 600);
  return Number.isFinite(v) && v > 0 ? v : 600;
}

export type GroupStatus = "OPEN" | "LOCKED" | "ORDERED" | "CANCELLED";

/** 22-char base58 share code (~129 bits of entropy), rejection-sampled to avoid modulo bias. */
export function generateShareCode(length = 22): string {
  let out = "";
  while (out.length < length) {
    const bytes = randomBytes(length * 2);
    for (const b of bytes) {
      if (out.length >= length) break;
      if (b < 232) out += BASE58[b % 58]; // 232 = 4 * 58
    }
  }
  return out;
}

function groupPricing(items: Array<{ unitPricePaise: number; quantity: number }>, deliveryFeePaise: number): PricingBreakdown {
  if (items.length === 0) {
    return { subtotalPaise: 0, taxPaise: 0, deliveryFeePaise: 0, packagingFeePaise: 0, discountPaise: 0, totalPaise: 0 };
  }
  return priceCart({
    items: items.map((i) => ({ pricePaise: i.unitPricePaise, quantity: i.quantity })),
    deliveryFeePaise,
  });
}

function withTotal(p: PricingBreakdown) {
  return { ...p, total: paiseToRupees(p.totalPaise) };
}

async function displayNameForUser(db: Database, userId: string, override?: unknown): Promise<string> {
  if (typeof override === "string" && override.trim().length > 0) return sanitizeDisplayName(override, "Guest");
  const [u] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  const fallback = u?.email ? u.email.split("@")[0] : "Guest";
  return sanitizeDisplayName(u?.name ?? fallback, "Guest");
}

async function findGroupByCode(db: Database, codeRaw: string): Promise<GroupSession> {
  const code = String(codeRaw ?? "").trim();
  if (!code) throw new AppError("GROUP_NOT_FOUND", "Group order not found. Check the share link.", 404);
  const [group] = await db.select().from(groupSessions).where(eq(groupSessions.shareCode, code)).limit(1);
  if (!group) throw new AppError("GROUP_NOT_FOUND", "Group order not found. Check the share link.", 404);
  return group;
}

/** Lazily expire OPEN/LOCKED groups past expires_at (read-only/CANCELLED). */
async function expireIfNeeded(db: Database, group: GroupSession, now: Date = new Date()): Promise<GroupSession> {
  if ((group.status === "OPEN" || group.status === "LOCKED") && group.expiresAt.getTime() <= now.getTime()) {
    await db
      .update(groupSessions)
      .set({ status: "CANCELLED" })
      .where(and(eq(groupSessions.id, group.id), inArray(groupSessions.status, ["OPEN", "LOCKED"])));
    await db
      .update(orderConfirmations)
      .set({ status: "INVALIDATED" })
      .where(and(eq(orderConfirmations.groupId, group.id), eq(orderConfirmations.status, "ACTIVE")));
    return { ...group, status: "CANCELLED" };
  }
  return group;
}

async function memberOf(db: Database, groupId: string, userId: string): Promise<GroupMember | null> {
  const [m] = await db
    .select()
    .from(groupMembers)
    .where(and(eq(groupMembers.groupId, groupId), eq(groupMembers.userId, userId)))
    .limit(1);
  return m ?? null;
}

async function requireGroupMember(db: Database, groupId: string, userId: string): Promise<GroupMember> {
  const m = await memberOf(db, groupId, userId);
  if (!m) throw new AppError("NOT_GROUP_MEMBER", "Join this group order first to add or change items.", 403);
  return m;
}

function requireGroupHost(group: GroupSession, userId: string): void {
  if (group.hostUserId !== userId) {
    throw new AppError("NOT_GROUP_HOST", "Only the group host can do that.", 403);
  }
}

// ---------------------------------------------------------------------------
// View DTO
// ---------------------------------------------------------------------------

export type GroupMemberView = {
  member_id: string;
  display_name: string;
  role: "host" | "member";
  is_you: boolean;
  item_count: number;
  subtotal_paise: number;
  subtotal: number;
  over_budget: boolean;
  budget_paise: number | null;
  over_budget_by_paise: number | null;
};

export type GroupItemView = {
  item_id: string;
  member_id: string;
  member_name: string;
  dish_id: string;
  name: string;
  quantity: number;
  unit_price_paise: number;
  unit_price: number;
  line_total_paise: number;
  line_total: number;
  veg_type: string;
  jain_friendly: boolean;
  allergens: string[];
};

export type GroupView = {
  group_id: string;
  share_code: string;
  status: GroupStatus;
  is_expired: boolean;
  created_at: string;
  expires_at: string;
  locked_at: string | null;
  order_id: string | null;
  restaurant: {
    restaurant_id: string;
    name: string;
    cuisine: string;
    city: string;
    is_open: boolean;
    delivery_fee_paise: number;
  } | null;
  members: GroupMemberView[];
  items: GroupItemView[];
  pricing: (PricingBreakdown & { total: number }) | null;
  viewer: { is_member: boolean; is_host: boolean; member_id: string | null };
  can_add_items: boolean;
};

export async function buildGroupView(
  db: Database,
  group: GroupSession,
  viewerUserId: string | null,
  now: Date = new Date(),
): Promise<GroupView> {
  const members = await db.select().from(groupMembers).where(eq(groupMembers.groupId, group.id));
  members.sort((a, b) => {
    if (a.role !== b.role) return a.role === "host" ? -1 : 1;
    return (a.joinedAt?.getTime() ?? 0) - (b.joinedAt?.getTime() ?? 0);
  });
  const items = await db.select().from(groupItems).where(eq(groupItems.groupId, group.id));
  items.sort((a, b) => (a.addedAt?.getTime() ?? 0) - (b.addedAt?.getTime() ?? 0));

  const memberById = new Map(members.map((m) => [m.id, m]));
  const dishIds = [...new Set(items.map((i) => i.dishId))];
  const dishRows = dishIds.length > 0 ? await db.select().from(dishes).where(inArray(dishes.id, dishIds)) : [];
  const dishById = new Map(dishRows.map((d) => [d.id, d]));
  const userIds = members.map((m) => m.userId);
  const profileRows = userIds.length > 0 ? await db.select().from(profiles).where(inArray(profiles.userId, userIds)) : [];
  const profileByUser = new Map(profileRows.map((p) => [p.userId, p]));

  let restaurant: GroupView["restaurant"] = null;
  if (group.restaurantId) {
    const [r] = await db.select().from(restaurantsTable).where(eq(restaurantsTable.id, group.restaurantId)).limit(1);
    if (r) {
      restaurant = {
        restaurant_id: r.id,
        name: r.name,
        cuisine: r.cuisine,
        city: r.city,
        is_open: r.isOpen,
        delivery_fee_paise: r.deliveryFeePaise,
      };
    }
  }

  const itemViews: GroupItemView[] = items.map((it) => {
    const dish = dishById.get(it.dishId);
    const member = memberById.get(it.memberId);
    return {
      item_id: it.id,
      member_id: it.memberId,
      member_name: member?.displayName ?? "Member",
      dish_id: it.dishId,
      name: dish?.name ?? "Unavailable dish",
      quantity: it.quantity,
      unit_price_paise: it.unitPricePaise,
      unit_price: paiseToRupees(it.unitPricePaise),
      line_total_paise: it.unitPricePaise * it.quantity,
      line_total: paiseToRupees(it.unitPricePaise * it.quantity),
      veg_type: dish?.vegType ?? "veg",
      jain_friendly: dish?.jainFriendly ?? false,
      allergens: dish?.allergens ?? [],
    };
  });

  const memberViews: GroupMemberView[] = members.map((m) => {
    const mine = itemViews.filter((i) => i.member_id === m.id);
    const subtotalPaise = mine.reduce((sum, i) => sum + i.line_total_paise, 0);
    const profile = profileByUser.get(m.userId);
    const budget = profile?.budgetPaise ?? null;
    const over = budget !== null && subtotalPaise > budget;
    const isYou = viewerUserId === m.userId;
    return {
      member_id: m.id,
      display_name: m.displayName,
      role: m.role === "host" ? "host" : "member",
      is_you: isYou,
      item_count: mine.reduce((sum, i) => sum + i.quantity, 0),
      subtotal_paise: subtotalPaise,
      subtotal: paiseToRupees(subtotalPaise),
      over_budget: over,
      budget_paise: isYou ? budget : null,
      over_budget_by_paise: isYou && budget !== null ? Math.max(0, subtotalPaise - budget) : null,
    };
  });

  const pricing = restaurant
    ? withTotal(
        groupPricing(
          items.map((i) => ({ unitPricePaise: i.unitPricePaise, quantity: i.quantity })),
          restaurant.delivery_fee_paise,
        ),
      )
    : null;

  const me = viewerUserId ? members.find((m) => m.userId === viewerUserId) ?? null : null;
  return {
    group_id: group.id,
    share_code: group.shareCode,
    status: group.status as GroupStatus,
    is_expired: group.expiresAt.getTime() <= now.getTime(),
    created_at: (group.createdAt ?? now).toISOString(),
    expires_at: group.expiresAt.toISOString(),
    locked_at: group.lockedAt ? group.lockedAt.toISOString() : null,
    order_id: group.orderId ?? null,
    restaurant,
    members: memberViews,
    items: itemViews,
    pricing,
    viewer: { is_member: me !== null, is_host: viewerUserId === group.hostUserId, member_id: me?.id ?? null },
    can_add_items: group.status === "OPEN" && me !== null && Boolean(group.restaurantId),
  };
}

// ---------------------------------------------------------------------------
// Create / join / read
// ---------------------------------------------------------------------------

export async function createGroup(
  db: Database,
  hostUserId: string,
  opts: { restaurantId?: string | null; displayName?: string } = {},
): Promise<GroupView> {
  const now = new Date();
  let restaurantId: string | null = null;
  if (opts.restaurantId) {
    const [r] = await db.select().from(restaurantsTable).where(eq(restaurantsTable.id, opts.restaurantId)).limit(1);
    if (!r) throw new AppError("RESTAURANT_NOT_FOUND", "Restaurant not found", 404);
    if (!r.isOpen) throw new AppError("RESTAURANT_CLOSED", `${r.name} is currently closed, so a group order cannot be started there.`, 409);
    restaurantId = r.id;
  }

  const displayName = await displayNameForUser(db, hostUserId, opts.displayName);
  let code = generateShareCode();
  let group: GroupSession | undefined;
  for (let attempt = 0; attempt < 5 && !group; attempt++) {
    const id = newId("grp");
    const expiresAt = new Date(now.getTime() + groupTtlSeconds() * 1000);
    const inserted = await db
      .insert(groupSessions)
      .values({ id, shareCode: code, hostUserId, restaurantId, status: "OPEN", expiresAt, createdAt: now })
      .onConflictDoNothing()
      .returning();
    group = inserted[0];
    if (!group) code = generateShareCode();
  }
  if (!group) throw new AppError("GROUP_CODE_COLLISION", "Could not create a unique share code. Please try again.", 500);

  await db.insert(groupMembers).values({
    id: newId("gm"),
    groupId: group.id,
    userId: hostUserId,
    displayName,
    role: "host",
    joinedAt: now,
  });
  return buildGroupView(db, group, hostUserId, now);
}

export async function getGroup(db: Database, code: string, viewerUserId: string | null): Promise<GroupView> {
  const now = new Date();
  const group = await expireIfNeeded(db, await findGroupByCode(db, code), now);
  return buildGroupView(db, group, viewerUserId, now);
}

export async function joinGroup(
  db: Database,
  code: string,
  userId: string,
  opts: { displayName?: string } = {},
): Promise<GroupView> {
  const now = new Date();
  const group = await expireIfNeeded(db, await findGroupByCode(db, code), now);
  const existing = await memberOf(db, group.id, userId);
  if (existing) return buildGroupView(db, group, userId, now);
  if (group.status === "ORDERED") throw new AppError("GROUP_CLOSED", "This group order has already been placed.", 409);
  if (group.status === "CANCELLED") {
    if (group.expiresAt.getTime() <= now.getTime()) {
      throw new AppError("GROUP_EXPIRED", "This group order has expired.", 410);
    }
    throw new AppError("GROUP_CLOSED", "This group order was cancelled.", 409);
  }
  if (group.status === "LOCKED") throw new AppError("GROUP_LOCKED", "This group order is locked for checkout; new members cannot join now.", 409);

  const current = await db.select().from(groupMembers).where(eq(groupMembers.groupId, group.id));
  if (current.length >= MAX_GROUP_MEMBERS) {
    throw new AppError("GROUP_FULL", `This group already has ${MAX_GROUP_MEMBERS} members, the maximum.`, 409);
  }
  const displayName = await displayNameForUser(db, userId, opts.displayName);
  await db
    .insert(groupMembers)
    .values({ id: newId("gm"), groupId: group.id, userId, displayName, role: "member", joinedAt: now })
    .onConflictDoNothing();
  return buildGroupView(db, group, userId, now);
}

// ---------------------------------------------------------------------------
// Restaurant + items (OPEN state)
// ---------------------------------------------------------------------------

function requireOpen(group: GroupSession): void {
  if (group.status === "ORDERED") throw new AppError("GROUP_CLOSED", "This group order has already been placed.", 409);
  if (group.status === "CANCELLED") {
    throw new AppError("GROUP_CLOSED", "This group order is closed (cancelled or expired) and can no longer be edited.", 409);
  }
  if (group.status !== "OPEN") throw new AppError("GROUP_NOT_OPEN", "This group order is locked for checkout and cannot be edited.", 409);
}

export async function setGroupRestaurant(
  db: Database,
  code: string,
  hostUserId: string,
  restaurantId: string,
): Promise<GroupView> {
  const now = new Date();
  const group = await expireIfNeeded(db, await findGroupByCode(db, code), now);
  requireGroupHost(group, hostUserId);
  requireOpen(group);
  const existingItems = await db.select().from(groupItems).where(eq(groupItems.groupId, group.id));
  if (existingItems.length > 0) {
    throw new AppError("GROUP_NOT_EMPTY", "Items have already been added. The restaurant can only be changed while the group cart is empty.", 409);
  }
  const [r] = await db.select().from(restaurantsTable).where(eq(restaurantsTable.id, restaurantId)).limit(1);
  if (!r) throw new AppError("RESTAURANT_NOT_FOUND", "Restaurant not found", 404);
  if (!r.isOpen) throw new AppError("RESTAURANT_CLOSED", `${r.name} is currently closed.`, 409);
  const [updated] = await db
    .update(groupSessions)
    .set({ restaurantId: r.id })
    .where(eq(groupSessions.id, group.id))
    .returning();
  return buildGroupView(db, updated, hostUserId, now);
}

async function validateDishForMember(
  db: Database,
  group: GroupSession,
  member: GroupMember,
  dishId: string,
): Promise<{ dish: typeof dishes.$inferSelect; profile: typeof profiles.$inferSelect }> {
  if (!group.restaurantId) throw new AppError("GROUP_NO_RESTAURANT", "Pick a restaurant for the group order first.", 409);
  const [dish] = await db.select().from(dishes).where(eq(dishes.id, dishId)).limit(1);
  if (!dish) throw new AppError("DISH_NOT_FOUND", "Dish not found", 404);
  if (dish.restaurantId !== group.restaurantId) {
    throw new AppError("DISH_NOT_ON_GROUP_MENU", "That dish is not on this group's restaurant menu.", 400);
  }
  const [restaurant] = await db.select().from(restaurantsTable).where(eq(restaurantsTable.id, group.restaurantId)).limit(1);
  if (!restaurant || !restaurant.isOpen) {
    throw new AppError("RESTAURANT_CLOSED", "The group's restaurant is currently closed.", 409);
  }
  if (!dish.isAvailable) throw new AppError("DISH_UNAVAILABLE", `${dish.name} is currently unavailable.`, 409);
  const [profile] = await db.select().from(profiles).where(eq(profiles.userId, member.userId)).limit(1);
  if (!profile) throw new AppError("USER_NOT_FOUND", "Member profile not found", 404);
  const guard = checkDishForProfile(
    { vegType: dish.vegType, jainFriendly: dish.jainFriendly, allergens: dish.allergens, name: dish.name },
    { diet: profile.diet as Diet, allergens: profile.allergens },
  );
  if (!guard.ok) throw new AppError(guard.code, guard.message, 422);
  return { dish, profile };
}

function parseQuantity(raw: unknown, min: number, max: number): number {
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < min || raw > max) {
    throw new AppError("INVALID_QUANTITY", `Quantity must be a whole number between ${min} and ${max}.`, 400);
  }
  return raw;
}

export async function addGroupItem(
  db: Database,
  code: string,
  userId: string,
  dishId: string,
  quantityRaw: unknown = 1,
): Promise<GroupView> {
  const now = new Date();
  const group = await expireIfNeeded(db, await findGroupByCode(db, code), now);
  requireOpen(group);
  const member = await requireGroupMember(db, group.id, userId);
  const quantity = parseQuantity(quantityRaw, 1, MAX_GROUP_ITEM_QTY);
  const { dish } = await validateDishForMember(db, group, member, dishId);

  const [existing] = await db
    .select()
    .from(groupItems)
    .where(and(eq(groupItems.groupId, group.id), eq(groupItems.memberId, member.id), eq(groupItems.dishId, dish.id)))
    .limit(1);
  if (existing) {
    const next = existing.quantity + quantity;
    if (next > MAX_GROUP_ITEM_QTY) {
      throw new AppError("QUANTITY_LIMIT", `You can add at most ${MAX_GROUP_ITEM_QTY} of one dish. You already have ${existing.quantity}.`, 409);
    }
    await db
      .update(groupItems)
      .set({ quantity: next, unitPricePaise: dish.pricePaise })
      .where(eq(groupItems.id, existing.id));
  } else {
    await db.insert(groupItems).values({
      id: newId("gi"),
      groupId: group.id,
      memberId: member.id,
      dishId: dish.id,
      quantity,
      unitPricePaise: dish.pricePaise,
      addedAt: now,
    });
  }
  return buildGroupView(db, group, userId, now);
}

export async function updateGroupItem(
  db: Database,
  code: string,
  userId: string,
  itemId: string,
  quantityRaw: unknown,
): Promise<GroupView> {
  const now = new Date();
  const group = await expireIfNeeded(db, await findGroupByCode(db, code), now);
  requireOpen(group);
  const member = await requireGroupMember(db, group.id, userId);
  const quantity = parseQuantity(quantityRaw, 0, MAX_GROUP_ITEM_QTY);
  const [item] = await db
    .select()
    .from(groupItems)
    .where(and(eq(groupItems.id, itemId), eq(groupItems.groupId, group.id), eq(groupItems.memberId, member.id)))
    .limit(1);
  if (!item) throw new AppError("GROUP_ITEM_NOT_FOUND", "That item is not in your group order.", 404);
  if (quantity === 0) {
    await db.delete(groupItems).where(eq(groupItems.id, item.id));
    return buildGroupView(db, group, userId, now);
  }
  const { dish } = await validateDishForMember(db, group, member, item.dishId);
  await db
    .update(groupItems)
    .set({ quantity, unitPricePaise: dish.pricePaise })
    .where(eq(groupItems.id, item.id));
  return buildGroupView(db, group, userId, now);
}

export async function removeGroupItem(db: Database, code: string, userId: string, itemId: string): Promise<GroupView> {
  const now = new Date();
  const group = await expireIfNeeded(db, await findGroupByCode(db, code), now);
  requireOpen(group);
  const member = await requireGroupMember(db, group.id, userId);
  const [item] = await db
    .select()
    .from(groupItems)
    .where(and(eq(groupItems.id, itemId), eq(groupItems.groupId, group.id)))
    .limit(1);
  // Members can remove their own items; the host can remove any item in the group.
  const canRemove = item && (item.memberId === member.id || group.hostUserId === userId);
  if (!item || !canRemove) throw new AppError("GROUP_ITEM_NOT_FOUND", "That item is not in your group order.", 404);
  await db.delete(groupItems).where(eq(groupItems.id, item.id));
  return buildGroupView(db, group, userId, now);
}

export async function listGroupsForUser(db: Database, userId: string, limit = 10): Promise<GroupView[]> {
  const now = new Date();
  const memberships = await db.select().from(groupMembers).where(eq(groupMembers.userId, userId));
  if (memberships.length === 0) return [];
  const groupIds = [...new Set(memberships.map((m) => m.groupId))];
  const rows = await db.select().from(groupSessions).where(inArray(groupSessions.id, groupIds));
  rows.sort((a, b) => (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0));
  const out: GroupView[] = [];
  for (const row of rows.slice(0, Math.max(1, Math.min(limit, 25)))) {
    const group = await expireIfNeeded(db, row, now);
    out.push(await buildGroupView(db, group, userId, now));
  }
  return out;
}

// ---------------------------------------------------------------------------
// Lock + revalidation
// ---------------------------------------------------------------------------

type ValidatedGroupItem = { item: typeof groupItems.$inferSelect; member: GroupMember; dish: typeof dishes.$inferSelect };

async function validateAllGroupItems(
  db: Database,
  group: GroupSession,
): Promise<{ items: ValidatedGroupItem[]; members: GroupMember[]; restaurant: typeof restaurantsTable.$inferSelect }> {
  if (!group.restaurantId) throw new AppError("GROUP_NO_RESTAURANT", "Pick a restaurant for the group order first.", 409);
  const [restaurant] = await db.select().from(restaurantsTable).where(eq(restaurantsTable.id, group.restaurantId)).limit(1);
  if (!restaurant) throw new AppError("RESTAURANT_NOT_FOUND", "The group's restaurant was not found.", 404);
  if (!restaurant.isOpen) {
    throw new AppError("RESTAURANT_CLOSED", `${restaurant.name} is currently closed and cannot take the group order.`, 409);
  }

  const members = await db.select().from(groupMembers).where(eq(groupMembers.groupId, group.id));
  const memberById = new Map(members.map((m) => [m.id, m]));
  const items = await db.select().from(groupItems).where(eq(groupItems.groupId, group.id));
  if (items.length === 0) throw new AppError("GROUP_EMPTY", "Nobody has added any items yet.", 400);

  const dishIds = [...new Set(items.map((i) => i.dishId))];
  const dishRows = await db.select().from(dishes).where(inArray(dishes.id, dishIds));
  const dishById = new Map(dishRows.map((d) => [d.id, d]));
  const userIds = [...new Set(members.map((m) => m.userId))];
  const profileRows = userIds.length > 0 ? await db.select().from(profiles).where(inArray(profiles.userId, userIds)) : [];
  const profileByUser = new Map(profileRows.map((p) => [p.userId, p]));

  const problems: Array<{ item_id: string; dish_id: string; member_name: string; code: string; message: string }> = [];
  const valid: ValidatedGroupItem[] = [];
  for (const item of items) {
    const member = memberById.get(item.memberId);
    const dish = dishById.get(item.dishId);
    if (!member) {
      problems.push({ item_id: item.id, dish_id: item.dishId, member_name: "Unknown", code: "GROUP_MEMBER_MISSING", message: "Item belongs to a member who is no longer in the group." });
      continue;
    }
    if (!dish || dish.restaurantId !== restaurant.id) {
      problems.push({ item_id: item.id, dish_id: item.dishId, member_name: member.displayName, code: "DISH_NOT_FOUND", message: `${member.displayName}'s dish is no longer on the menu.` });
      continue;
    }
    if (!dish.isAvailable) {
      problems.push({ item_id: item.id, dish_id: item.dishId, member_name: member.displayName, code: "DISH_UNAVAILABLE", message: `${dish.name} (for ${member.displayName}) is currently unavailable.` });
      continue;
    }
    if (item.quantity < 1 || item.quantity > MAX_GROUP_ITEM_QTY) {
      problems.push({ item_id: item.id, dish_id: item.dishId, member_name: member.displayName, code: "INVALID_QUANTITY", message: `${dish.name} has an invalid quantity.` });
      continue;
    }
    const profile = profileByUser.get(member.userId);
    if (!profile) {
      problems.push({ item_id: item.id, dish_id: item.dishId, member_name: member.displayName, code: "USER_NOT_FOUND", message: `${member.displayName}'s profile was not found.` });
      continue;
    }
    const guard = checkDishForProfile(
      { vegType: dish.vegType, jainFriendly: dish.jainFriendly, allergens: dish.allergens, name: dish.name },
      { diet: profile.diet as Diet, allergens: profile.allergens },
    );
    if (!guard.ok) {
      problems.push({ item_id: item.id, dish_id: item.dishId, member_name: member.displayName, code: guard.code, message: `${dish.name} for ${member.displayName}: ${guard.message}` });
      continue;
    }
    valid.push({ item, member, dish });
  }

  if (problems.length > 0) {
    throw new AppError(
      "GROUP_ITEM_INVALID",
      "Some items are no longer valid for their members. Fix or remove them before continuing.",
      409,
      { problems },
    );
  }
  return { items: valid, members, restaurant };
}

function computeGroupHash(groupId: string, restaurantId: string, items: Array<{ item: typeof groupItems.$inferSelect }>): string {
  const payload = {
    group_id: groupId,
    restaurant_id: restaurantId,
    items: items
      .map(({ item }) => ({
        item_id: item.id,
        member_id: item.memberId,
        dish_id: item.dishId,
        quantity: item.quantity,
        unit_price_paise: item.unitPricePaise,
      }))
      .sort((a, b) => a.item_id.localeCompare(b.item_id)),
  };
  return sha256(JSON.stringify(payload));
}

export async function lockGroup(db: Database, code: string, hostUserId: string): Promise<GroupView> {
  const now = new Date();
  const group = await expireIfNeeded(db, await findGroupByCode(db, code), now);
  requireGroupHost(group, hostUserId);
  requireOpen(group);
  await validateAllGroupItems(db, group);
  const [updated] = await db
    .update(groupSessions)
    .set({ status: "LOCKED", lockedAt: now })
    .where(and(eq(groupSessions.id, group.id), eq(groupSessions.status, "OPEN")))
    .returning();
  if (!updated) throw new AppError("GROUP_NOT_OPEN", "This group order is no longer open.", 409);
  return buildGroupView(db, updated, hostUserId, now);
}

// ---------------------------------------------------------------------------
// Preview + place (host checkout)
// ---------------------------------------------------------------------------

export type GroupPreviewResult = {
  confirmation_id: string;
  group_id: string;
  share_code: string;
  expires_at: string;
  expires_in_seconds: number;
  restaurant: { restaurant_id: string; name: string; cuisine: string; city: string; delivery_fee_paise: number };
  items: GroupItemView[];
  members: GroupMemberView[];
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

export async function previewGroupOrder(db: Database, code: string, hostUserId: string): Promise<GroupPreviewResult> {
  const now = new Date();
  const group = await expireIfNeeded(db, await findGroupByCode(db, code), now);
  requireGroupHost(group, hostUserId);
  if (group.status === "ORDERED") throw new AppError("GROUP_ALREADY_ORDERED", "This group order was already placed.", 409);
  if (group.status === "CANCELLED") throw new AppError("GROUP_CLOSED", "This group order is closed (cancelled or expired).", 409);
  if (group.status !== "LOCKED") {
    throw new AppError("GROUP_NOT_LOCKED", "Lock the group order before previewing checkout.", 409);
  }

  const { items, restaurant } = await validateAllGroupItems(db, group);
  const hash = computeGroupHash(group.id, restaurant.id, items);
  const pricing = groupPricing(
    items.map(({ item }) => ({ unitPricePaise: item.unitPricePaise, quantity: item.quantity })),
    restaurant.deliveryFeePaise,
  );
  const ctx = await loadUserContext(db, hostUserId);
  const maxPrep = Math.max(...items.map(({ dish }) => dish.prepMinutes));
  const eta = computeEtaMinutes(
    { prepMinutes: maxPrep, from: ctx.location, to: { lat: restaurant.lat, lng: restaurant.lng } },
  ).etaMinutes;
  const highValue = requiresHighValueConfirmation(pricing.totalPaise);
  const ttl = confirmTtlSeconds();
  const expiresAt = new Date(now.getTime() + ttl * 1000);
  const confirmationId = randomUUID();

  // A fresh preview supersedes any earlier unused group confirmation.
  await db
    .update(orderConfirmations)
    .set({ status: "INVALIDATED" })
    .where(and(eq(orderConfirmations.groupId, group.id), eq(orderConfirmations.status, "ACTIVE")));

  await db.insert(orderConfirmations).values({
    id: confirmationId,
    userId: hostUserId,
    cartId: null,
    groupId: group.id,
    restaurantId: restaurant.id,
    cartHash: hash,
    pricing,
    totalPaise: pricing.totalPaise,
    requiresHighValueConfirm: highValue,
    status: "ACTIVE",
    createdAt: now,
    expiresAt,
  });

  const view = await buildGroupView(db, group, hostUserId, now);
  const overBudgetBy = Math.max(0, pricing.totalPaise - ctx.profile.budgetPaise);
  return {
    confirmation_id: confirmationId,
    group_id: group.id,
    share_code: group.shareCode,
    expires_at: expiresAt.toISOString(),
    expires_in_seconds: ttl,
    restaurant: {
      restaurant_id: restaurant.id,
      name: restaurant.name,
      cuisine: restaurant.cuisine,
      city: restaurant.city,
      delivery_fee_paise: restaurant.deliveryFeePaise,
    },
    items: view.items,
    members: view.members,
    pricing: withTotal(pricing),
    eta_minutes: eta,
    flags: {
      requires_high_value_confirmation: highValue,
      high_value_threshold_paise: HIGH_VALUE_THRESHOLD_PAISE,
      high_value_threshold_rupees: paiseToRupees(HIGH_VALUE_THRESHOLD_PAISE),
      over_budget: overBudgetBy > 0,
      budget_paise: ctx.profile.budgetPaise,
      over_budget_by_paise: overBudgetBy,
    },
    next_step: highValue
      ? "Total is above ₹2,000. Review and confirm the checkout first. After the host's first yes, do NOT place yet — show the exact total and ask the host to explicitly confirm the amount above ₹2,000 again. Only after a second explicit yes, call POST /place with confirm_high_value=true and the same confirmation_id."
      : "Host: review and confirm the group checkout to place the order with this confirmation_id.",
  };
}

export async function placeGroupOrder(
  db: Database,
  code: string,
  hostUserId: string,
  confirmationIdRaw: unknown,
  opts: { confirmHighValue?: boolean } = {},
): Promise<OrderDTO> {
  const now = new Date();
  const group = await expireIfNeeded(db, await findGroupByCode(db, code), now);
  requireGroupHost(group, hostUserId);
  if (group.status === "ORDERED") throw new AppError("GROUP_ALREADY_ORDERED", "This group order was already placed. Track it instead.", 409);
  if (group.status === "CANCELLED") throw new AppError("GROUP_CLOSED", "This group order is closed (cancelled or expired).", 409);
  if (group.status !== "LOCKED") {
    throw new AppError("GROUP_NOT_LOCKED", "Lock the group order and preview checkout before placing it.", 409);
  }
  if (typeof confirmationIdRaw !== "string" || confirmationIdRaw.trim().length === 0) {
    throw new AppError("CONFIRMATION_REQUIRED", "confirmation_id is required. Preview the group checkout first.", 400);
  }
  const confirmationId = confirmationIdRaw.trim();
  const [conf] = await db
    .select()
    .from(orderConfirmations)
    .where(and(eq(orderConfirmations.id, confirmationId), eq(orderConfirmations.userId, hostUserId)))
    .limit(1);
  if (!conf || conf.groupId !== group.id) {
    throw new AppError("CONFIRMATION_NOT_FOUND", "Invalid confirmation_id for this group checkout. Preview the group checkout to get a fresh one.", 400);
  }
  if (conf.status === "USED") {
    throw new AppError("CONFIRMATION_ALREADY_USED", "This confirmation was already used to place the order.", 409);
  }
  if (conf.status !== "ACTIVE") {
    throw new AppError("CONFIRMATION_NOT_ACTIVE", `This confirmation is ${conf.status}. Preview the group checkout again.`, 409);
  }
  if (conf.expiresAt.getTime() <= now.getTime()) {
    await db.update(orderConfirmations).set({ status: "EXPIRED" }).where(eq(orderConfirmations.id, conf.id));
    throw new AppError("CONFIRMATION_EXPIRED", "The group checkout confirmation expired. Preview again and re-confirm.", 410);
  }

  const { items, restaurant } = await validateAllGroupItems(db, group);
  const hash = computeGroupHash(group.id, restaurant.id, items);
  const pricing = groupPricing(
    items.map(({ item }) => ({ unitPricePaise: item.unitPricePaise, quantity: item.quantity })),
    restaurant.deliveryFeePaise,
  );
  if (hash !== conf.cartHash || pricing.totalPaise !== conf.totalPaise) {
    await db.update(orderConfirmations).set({ status: "INVALIDATED" }).where(eq(orderConfirmations.id, conf.id));
    throw new AppError("CONFIRMATION_STALE", "The group order changed after preview. Preview the group checkout again.", 409);
  }

  const needsHighValue = conf.requiresHighValueConfirm || requiresHighValueConfirmation(pricing.totalPaise);
  if (needsHighValue) {
    if (opts.confirmHighValue !== true || !conf.highValuePromptedAt) {
      if (!conf.highValuePromptedAt) {
        await db
          .update(orderConfirmations)
          .set({ highValuePromptedAt: now })
          .where(eq(orderConfirmations.id, conf.id));
      }
      const msg =
        opts.confirmHighValue === true && !conf.highValuePromptedAt
          ? `This group order total is ₹${(pricing.totalPaise / 100).toFixed(0)}, above ₹2,000, and still needs a second explicit confirmation. Do NOT place it yet: show this total and ask the host to confirm the amount above ₹2,000 again. Only after the host replies yes a second time, retry with confirm_high_value=true and the same confirmation_id.`
          : `This group order total is ₹${(pricing.totalPaise / 100).toFixed(0)}, above ₹2,000. Ask the host to explicitly confirm the total again, then retry with confirm_high_value=true and the same confirmation_id.`;
      throw new AppError("HIGH_VALUE_CONFIRMATION_REQUIRED", msg, 409, {
        total_paise: pricing.totalPaise,
        total: paiseToRupees(pricing.totalPaise),
        requires_high_value_confirmation: true,
        second_confirmation_required: true,
        confirmation_id: conf.id,
      });
    }
  }

  const ctx = await loadUserContext(db, hostUserId);
  const maxPrep = Math.max(...items.map(({ dish }) => dish.prepMinutes));
  const eta = computeEtaMinutes(
    { prepMinutes: maxPrep, from: ctx.location, to: { lat: restaurant.lat, lng: restaurant.lng } },
  ).etaMinutes;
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
      throw new AppError("CONFIRMATION_ALREADY_USED", "This confirmation was already used to place the order.", 409);
    }
    const claimedGroup = await tdb
      .update(groupSessions)
      .set({ status: "ORDERED", orderId })
      .where(and(eq(groupSessions.id, group.id), eq(groupSessions.status, "LOCKED")))
      .returning({ id: groupSessions.id });
    if (claimedGroup.length === 0) {
      throw new AppError("GROUP_ALREADY_ORDERED", "This group order was already placed.", 409);
    }

    await tdb.insert(orders).values({
      id: orderId,
      userId: hostUserId,
      restaurantId: restaurant.id,
      groupId: group.id,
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
    for (const { item, member, dish } of items) {
      await tdb.insert(orderItems).values({
        id: newId("oi"),
        orderId,
        dishId: dish.id,
        name: dish.name,
        pricePaise: item.unitPricePaise,
        quantity: item.quantity,
        allergens: dish.allergens,
        vegType: dish.vegType,
        memberId: member.id,
        memberLabel: member.displayName,
      });
    }
    await tdb.insert(orderEvents).values({
      id: newId("oe"),
      orderId,
      status: "PLACED",
      source: "group",
      note: `Group order placed by host (${items.length} lines, ${items.reduce((n, i) => n + i.item.quantity, 0)} units)`,
      createdAt: placedAt,
    });
  });

  const [order] = await db.select().from(orders).where(eq(orders.id, orderId)).limit(1);
  return buildOrderDTO(db, order);
}

export async function cancelGroup(db: Database, code: string, hostUserId: string): Promise<GroupView> {
  const now = new Date();
  const group = await expireIfNeeded(db, await findGroupByCode(db, code), now);
  requireGroupHost(group, hostUserId);
  if (group.status === "ORDERED") {
    throw new AppError("GROUP_ALREADY_ORDERED", "The order is already placed. Cancel the order from Orders instead.", 409);
  }
  if (group.status === "CANCELLED") {
    throw new AppError("GROUP_ALREADY_CANCELLED", "This group order is already cancelled.", 409);
  }
  const [updated] = await db
    .update(groupSessions)
    .set({ status: "CANCELLED" })
    .where(eq(groupSessions.id, group.id))
    .returning();
  await db
    .update(orderConfirmations)
    .set({ status: "INVALIDATED" })
    .where(and(eq(orderConfirmations.groupId, group.id), eq(orderConfirmations.status, "ACTIVE")));
  return buildGroupView(db, updated, hostUserId, now);
}
