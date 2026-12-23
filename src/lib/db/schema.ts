import { sql } from "drizzle-orm";
import {
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  real,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

const now = () => timestamp("created_at", { withTimezone: true }).defaultNow().notNull();

// ---------------------------------------------------------------------------
// Users / auth / profile
// ---------------------------------------------------------------------------

export const users = pgTable("users", {
  id: text("id").primaryKey(),
  email: text("email").unique(),
  passwordHash: text("password_hash"),
  name: text("name"),
  isTestUser: boolean("is_test_user").default(false).notNull(),
  createdAt: now(),
});

export const profiles = pgTable("profiles", {
  userId: text("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  diet: text("diet").notNull().default("nonveg"), // veg | jain | nonveg
  allergens: jsonb("allergens").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  city: text("city").notNull().default("Bengaluru"),
  budgetPaise: integer("budget_paise").notNull().default(50000), // default ₹500
  defaultAddressId: text("default_address_id"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

export const addresses = pgTable(
  "addresses",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    label: text("label").notNull().default("Home"),
    line1: text("line1").notNull(),
    area: text("area").notNull().default(""),
    city: text("city").notNull(),
    pincode: text("pincode").notNull().default(""),
    lat: doublePrecision("lat"),
    lng: doublePrecision("lng"),
    isDefault: boolean("is_default").default(false).notNull(),
    createdAt: now(),
  },
  (t) => [index("addresses_user_idx").on(t.userId)],
);

export const apiTokens = pgTable(
  "api_tokens",
  {
    tokenHash: text("token_hash").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    label: text("label").notNull().default("api"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: now(),
  },
  (t) => [index("api_tokens_user_idx").on(t.userId)],
);

export const sessions = pgTable(
  "sessions",
  {
    idHash: text("id_hash").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: now(),
  },
  (t) => [index("sessions_user_idx").on(t.userId)],
);

// ---------------------------------------------------------------------------
// Catalogue
// ---------------------------------------------------------------------------

export const restaurants = pgTable(
  "restaurants",
  {
    id: text("id").primaryKey(), // R001..R120 (dataset ids kept as-is)
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    cuisine: text("cuisine").notNull(),
    city: text("city").notNull(),
    lat: doublePrecision("lat").notNull(),
    lng: doublePrecision("lng").notNull(),
    rating: real("rating").notNull(),
    openHours: text("open_hours").notNull().default("10:00-23:00"),
    isOpen: boolean("is_open").default(true).notNull(),
    priceBand: integer("price_band").notNull().default(2),
    deliveryFeePaise: integer("delivery_fee_paise").notNull().default(2000),
    prepMinutes: integer("prep_minutes").notNull().default(15),
  },
  (t) => [index("restaurants_city_idx").on(t.city), index("restaurants_cuisine_idx").on(t.cuisine)],
);

export const dishes = pgTable(
  "dishes",
  {
    id: text("id").primaryKey(), // D0001..D3000

    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    vegType: text("veg_type").notNull(), // veg | egg | nonveg
    jainFriendly: boolean("jain_friendly").default(false).notNull(),
    spiceLevel: integer("spice_level").notNull().default(2), // 0..5
    allergens: jsonb("allergens").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    pricePaise: integer("price_paise").notNull(),
    prepMinutes: integer("prep_minutes").notNull(),
    rating: real("rating").notNull().default(4),
    isAvailable: boolean("is_available").default(true).notNull(),
  },
  (t) => [index("dishes_restaurant_idx").on(t.restaurantId)],
);

export const cityCentroids = pgTable("city_centroids", {
  city: text("city").primaryKey(),
  lat: doublePrecision("lat").notNull(),
  lng: doublePrecision("lng").notNull(),
});

// ---------------------------------------------------------------------------
// Cart
// ---------------------------------------------------------------------------

export const carts = pgTable(
  "carts",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    restaurantId: text("restaurant_id").references(() => restaurants.id),
    version: integer("version").default(0).notNull(),
    createdAt: now(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex("carts_user_unique").on(t.userId)],
);

export const cartItems = pgTable(
  "cart_items",
  {
    id: text("id").primaryKey(),
    cartId: text("cart_id")
      .notNull()
      .references(() => carts.id, { onDelete: "cascade" }),
    dishId: text("dish_id")
      .notNull()
      .references(() => dishes.id),
    quantity: integer("quantity").notNull(),
    unitPricePaise: integer("unit_price_paise").notNull(),
    createdAt: now(),
  },
  (t) => [uniqueIndex("cart_items_cart_dish_unique").on(t.cartId, t.dishId)],
);

// ---------------------------------------------------------------------------
// Confirmations & orders
// ---------------------------------------------------------------------------

export type PricingBreakdown = {
  subtotalPaise: number;
  taxPaise: number;
  deliveryFeePaise: number;
  packagingFeePaise: number;
  discountPaise: number;
  totalPaise: number;
};

export const orderConfirmations = pgTable(
  "order_confirmations",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    cartId: text("cart_id").references(() => carts.id, { onDelete: "cascade" }),
    groupId: text("group_id"),
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id),
    cartHash: text("cart_hash").notNull(),
    pricing: jsonb("pricing").$type<PricingBreakdown>().notNull(),
    totalPaise: integer("total_paise").notNull(),
    requiresHighValueConfirm: boolean("requires_high_value_confirm").default(false).notNull(),
    // Server-side gate: set on the first high-value place attempt; a later
    // confirm_high_value=true call is only accepted after this was recorded.
    highValuePromptedAt: timestamp("high_value_prompted_at", { withTimezone: true }),
    status: text("status").notNull().default("ACTIVE"), // ACTIVE | USED | EXPIRED | INVALIDATED
    createdAt: now(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    orderId: text("order_id"),
  },
  (t) => [index("confirmations_user_idx").on(t.userId)],
);

export const orders = pgTable(
  "orders",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id),
    groupId: text("group_id"),
    status: text("status").notNull().default("PLACED"),
    // PLACED | ACCEPTED | PREPARING | OUT_FOR_DELIVERY | DELIVERED | CANCELLED
    subtotalPaise: integer("subtotal_paise").notNull(),
    taxPaise: integer("tax_paise").notNull(),
    deliveryFeePaise: integer("delivery_fee_paise").notNull(),
    packagingFeePaise: integer("packaging_fee_paise").default(0).notNull(),
    discountPaise: integer("discount_paise").default(0).notNull(),
    totalPaise: integer("total_paise").notNull(),
    addressSnapshot: jsonb("address_snapshot").$type<Record<string, unknown>>().notNull(),
    dietSnapshot: jsonb("diet_snapshot").$type<Record<string, unknown>>().notNull(),
    placedAt: timestamp("placed_at", { withTimezone: true }).defaultNow().notNull(),
    etaMinutes: integer("eta_minutes").notNull(),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    preparingAt: timestamp("preparing_at", { withTimezone: true }),
    outForDeliveryAt: timestamp("out_for_delivery_at", { withTimezone: true }),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    cancelReason: text("cancel_reason"),
  },
  (t) => [index("orders_user_idx").on(t.userId), index("orders_status_idx").on(t.status)],
);

export const orderItems = pgTable(
  "order_items",
  {
    id: text("id").primaryKey(),
    orderId: text("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    dishId: text("dish_id").notNull(),
    name: text("name").notNull(),
    pricePaise: integer("price_paise").notNull(),
    quantity: integer("quantity").notNull(),
    allergens: jsonb("allergens").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    vegType: text("veg_type").notNull(),
    memberId: text("member_id"),
    memberLabel: text("member_label"),
  },
  (t) => [index("order_items_order_idx").on(t.orderId)],
);

export const orderEvents = pgTable(
  "order_events",
  {
    id: text("id").primaryKey(),
    orderId: text("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    status: text("status").notNull(),
    source: text("source").notNull().default("simulator"),
    note: text("note"),
    createdAt: now(),
  },
  (t) => [index("order_events_order_idx").on(t.orderId)],
);

// ---------------------------------------------------------------------------
// Group orders (bonus)
// ---------------------------------------------------------------------------

export const groupSessions = pgTable(
  "group_sessions",
  {
    id: text("id").primaryKey(),
    shareCode: text("share_code").notNull(),
    hostUserId: text("host_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    restaurantId: text("restaurant_id").references(() => restaurants.id),
    status: text("status").notNull().default("OPEN"), // OPEN | LOCKED | ORDERED | CANCELLED
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    lockedAt: timestamp("locked_at", { withTimezone: true }),
    orderId: text("order_id"),
    createdAt: now(),
  },
  (t) => [uniqueIndex("group_sessions_code_unique").on(t.shareCode)],
);

export const groupMembers = pgTable(
  "group_members",
  {
    id: text("id").primaryKey(),
    groupId: text("group_id")
      .notNull()
      .references(() => groupSessions.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    displayName: text("display_name").notNull(),
    role: text("role").notNull().default("member"), // host | member
    joinedAt: now(),
  },
  (t) => [uniqueIndex("group_members_group_user_unique").on(t.groupId, t.userId)],
);

export const groupItems = pgTable(
  "group_items",
  {
    id: text("id").primaryKey(),
    groupId: text("group_id")
      .notNull()
      .references(() => groupSessions.id, { onDelete: "cascade" }),
    memberId: text("member_id")
      .notNull()
      .references(() => groupMembers.id, { onDelete: "cascade" }),
    dishId: text("dish_id")
      .notNull()
      .references(() => dishes.id),
    quantity: integer("quantity").notNull(),
    unitPricePaise: integer("unit_price_paise").notNull(),
    addedAt: now(),
  },
  (t) => [uniqueIndex("group_items_group_member_dish_unique").on(t.groupId, t.memberId, t.dishId)],
);

// ---------------------------------------------------------------------------
// Agent / budget ledger
// ---------------------------------------------------------------------------

export const agentRuns = pgTable(
  "agent_runs",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").references(() => users.id, { onDelete: "set null" }),
    conversationId: text("conversation_id"),
    intentId: integer("intent_id"),
    provider: text("provider").notNull(), // deepseek | openrouter
    model: text("model").notNull(),
    kind: text("kind").notNull().default("agent"), // agent | judge | fallback | helper
    toolCalls: integer("tool_calls").default(0).notNull(),
    tokensIn: integer("tokens_in").default(0).notNull(),
    tokensOut: integer("tokens_out").default(0).notNull(),
    cacheHitTokens: integer("cache_hit_tokens").default(0).notNull(),
    cacheMissTokens: integer("cache_miss_tokens").default(0).notNull(),
    costUsd: doublePrecision("cost_usd").default(0).notNull(),
    latencyMs: integer("latency_ms").default(0).notNull(),
    createdAt: now(),
  },
  (t) => [index("agent_runs_created_idx").on(t.createdAt)],
);

export type User = typeof users.$inferSelect;
export type Profile = typeof profiles.$inferSelect;
export type Address = typeof addresses.$inferSelect;
export type Restaurant = typeof restaurants.$inferSelect;
export type Dish = typeof dishes.$inferSelect;
export type Cart = typeof carts.$inferSelect;
export type CartItem = typeof cartItems.$inferSelect;
export type Order = typeof orders.$inferSelect;
export type OrderItem = typeof orderItems.$inferSelect;
export type Confirmation = typeof orderConfirmations.$inferSelect;
