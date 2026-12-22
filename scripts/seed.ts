import "./env";
import fs from "node:fs";
import path from "node:path";
import bcrypt from "bcryptjs";
import { sql } from "drizzle-orm";
import { openDb } from "../src/lib/db/client";
import {
  addresses,
  cartItems,
  carts,
  cityCentroids,
  dishes,
  orderConfirmations,
  orderEvents,
  orderItems,
  orders,
  profiles,
  restaurants,
  sessions,
  users,
  apiTokens,
  groupItems,
  groupMembers,
  groupSessions,
  agentRuns,
} from "../src/lib/db/schema";
import { normalizeAllergens } from "../src/lib/domain/guardrails";
import { rupeesToPaise } from "../src/lib/domain/pricing";

type RawRestaurant = {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
};

type RawDish = {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: "veg" | "egg" | "nonveg";
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
};

const DATA_DIR = path.resolve(process.cwd(), "data", "twiggy_genie_v1");

function readJson<T>(file: string): T {
  return JSON.parse(fs.readFileSync(path.join(DATA_DIR, file), "utf8")) as T;
}

const rawRestaurants = readJson<RawRestaurant[]>("restaurants.json");
const rawDishes = readJson<RawDish[]>("dishes.json");

const handle = await openDb();
const { db } = handle;

console.log(`[seed] driver=${handle.kind} — resetting tables`);
await db.execute(
  sql.raw(`TRUNCATE TABLE
    agent_runs, group_items, group_members, group_sessions,
    order_events, order_items, orders, order_confirmations, cart_items, carts,
    dishes, restaurants, city_centroids, addresses, profiles, sessions, api_tokens, users
    RESTART IDENTITY CASCADE`),
);

// City centroids: mean of restaurants' coordinates per city (deterministic).
const agg = new Map<string, { lat: number; lng: number; n: number }>();
for (const r of rawRestaurants) {
  const a = agg.get(r.city) ?? { lat: 0, lng: 0, n: 0 };
  a.lat += r.lat;
  a.lng += r.lng;
  a.n += 1;
  agg.set(r.city, a);
}
const centroids = [...agg.entries()].map(([city, a]) => ({
  city,
  lat: a.lat / a.n,
  lng: a.lng / a.n,
}));

const dishPrepByRestaurant = new Map<string, number[]>();
for (const d of rawDishes) {
  const arr = dishPrepByRestaurant.get(d.restaurant_id) ?? [];
  arr.push(d.prep_minutes);
  dishPrepByRestaurant.set(d.restaurant_id, arr);
}

const restaurantRows = rawRestaurants.map((r) => {
  const preps = dishPrepByRestaurant.get(r.id) ?? [15];
  const avgPrep = Math.round(preps.reduce((a, b) => a + b, 0) / preps.length);
  return {
    id: r.id,
    name: r.name,
    description: r.description,
    cuisine: r.cuisine,
    city: r.city,
    lat: r.lat,
    lng: r.lng,
    rating: r.rating,
    openHours: r.open_hours,
    isOpen: r.is_open,
    priceBand: r.price_band,
    deliveryFeePaise: 2000, // ₹20; waived at/above ₹500 subtotal in pricing
    prepMinutes: avgPrep,
  };
});

const dishRows = rawDishes.map((d) => ({
  id: d.id,
  restaurantId: d.restaurant_id,
  name: d.name,
  vegType: d.veg_type,
  jainFriendly: d.jain_friendly,
  spiceLevel: d.spice_level,
  allergens: normalizeAllergens(d.allergens),
  pricePaise: rupeesToPaise(d.price),
  prepMinutes: d.prep_minutes,
  rating: d.rating,
  isAvailable: true,
}));

console.log(`[seed] inserting ${centroids.length} cities, ${restaurantRows.length} restaurants, ${dishRows.length} dishes`);
await db.insert(cityCentroids).values(centroids);
// chunk inserts to stay well under parameter limits
for (let i = 0; i < restaurantRows.length; i += 60) {
  await db.insert(restaurants).values(restaurantRows.slice(i, i + 60));
}
for (let i = 0; i < dishRows.length; i += 250) {
  await db.insert(dishes).values(dishRows.slice(i, i + 250));
}

// Demo user (documented in README) with past orders so "your usual" works.
const demoPassword = process.env.DEMO_PASSWORD ?? "demo1234";
const demoUserId = "user_demo";
const demoCity = "Bengaluru";
const blr = centroids.find((c) => c.city === demoCity)!;
await db.insert(users).values({
  id: demoUserId,
  email: "demo@twiggy.test",
  passwordHash: await bcrypt.hash(demoPassword, 10),
  name: "Demo Foodie",
  isTestUser: true,
});
await db.insert(profiles).values({
  userId: demoUserId,
  diet: "nonveg",
  allergens: [],
  city: demoCity,
  budgetPaise: 50000,
  defaultAddressId: "addr_demo",
});
await db.insert(addresses).values({
  id: "addr_demo",
  userId: demoUserId,
  label: "Home",
  line1: "12 MG Road",
  area: "Central Bengaluru",
  city: demoCity,
  pincode: "560001",
  lat: blr.lat,
  lng: blr.lng,
  isDefault: true,
});

// Past delivered orders: twice from R001 (Chaat Hub 1) with D0001 + D0003.
const demoRestaurant = restaurantRows.find((r) => r.id === "R001")!;
const usualDishes = ["D0001", "D0003"].map((id) => dishRows.find((d) => d.id === id)!);
for (let n = 0; n < 2; n++) {
  const daysAgo = 3 + n * 4;
  const placedAt = new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000);
  const orderId = `ord_demo_usual_${n + 1}`;
  const subtotal = usualDishes.reduce((s, d) => s + d.pricePaise, 0);
  const tax = Math.round(subtotal * 0.05);
  const delivery = subtotal >= 50000 ? 0 : 2000;
  const total = subtotal + tax + delivery;
  await db.insert(orders).values({
    id: orderId,
    userId: demoUserId,
    restaurantId: demoRestaurant.id,
    status: "DELIVERED",
    subtotalPaise: subtotal,
    taxPaise: tax,
    deliveryFeePaise: delivery,
    packagingFeePaise: 0,
    discountPaise: 0,
    totalPaise: total,
    addressSnapshot: { label: "Home", line1: "12 MG Road", city: demoCity },
    dietSnapshot: { diet: "nonveg", allergens: [] },
    placedAt,
    etaMinutes: 25,
    acceptedAt: placedAt,
    preparingAt: placedAt,
    outForDeliveryAt: placedAt,
    deliveredAt: placedAt,
  });
  await db.insert(orderItems).values(
    usualDishes.map((d) => ({
      id: `${orderId}_${d.id}`,
      orderId,
      dishId: d.id,
      name: d.name,
      pricePaise: d.pricePaise,
      quantity: 1,
      allergens: d.allergens,
      vegType: d.vegType,
    })),
  );
  await db.insert(orderEvents).values({
    id: `${orderId}_ev`,
    orderId,
    status: "DELIVERED",
    source: "seed",
  });
}

// A third past order from a different kitchen, so "your usual" has a second
// favourite and history looks realistic.
{
  const otherRestaurant = restaurantRows.find(
    (r) => r.id !== demoRestaurant.id && dishRows.filter((d) => d.restaurantId === r.id).length >= 2,
  )!;
  const otherDishes = dishRows.filter((d) => d.restaurantId === otherRestaurant.id).slice(0, 2);
  const placedAt = new Date(Date.now() - 12 * 24 * 60 * 60 * 1000);
  const orderId = "ord_demo_past_3";
  const subtotal = otherDishes.reduce((s, d) => s + d.pricePaise, 0);
  const tax = Math.round(subtotal * 0.05);
  const delivery = subtotal >= 50000 ? 0 : 2000;
  const total = subtotal + tax + delivery;
  await db.insert(orders).values({
    id: orderId,
    userId: demoUserId,
    restaurantId: otherRestaurant.id,
    status: "DELIVERED",
    subtotalPaise: subtotal,
    taxPaise: tax,
    deliveryFeePaise: delivery,
    packagingFeePaise: 0,
    discountPaise: 0,
    totalPaise: total,
    addressSnapshot: { label: "Home", line1: "12 MG Road", city: demoCity },
    dietSnapshot: { diet: "nonveg", allergens: [] },
    placedAt,
    etaMinutes: 30,
    acceptedAt: placedAt,
    preparingAt: placedAt,
    outForDeliveryAt: placedAt,
    deliveredAt: placedAt,
  });
  await db.insert(orderItems).values(
    otherDishes.map((d) => ({
      id: `${orderId}_${d.id}`,
      orderId,
      dishId: d.id,
      name: d.name,
      pricePaise: d.pricePaise,
      quantity: 1,
      allergens: d.allergens,
      vegType: d.vegType,
    })),
  );
  await db.insert(orderEvents).values({
    id: `${orderId}_ev`,
    orderId,
    status: "DELIVERED",
    source: "seed",
  });
}

const [rCount, dCount, uCount] = await Promise.all([
  db.select({ n: sql<number>`count(*)::int` }).from(restaurants),
  db.select({ n: sql<number>`count(*)::int` }).from(dishes),
  db.select({ n: sql<number>`count(*)::int` }).from(users),
]);
console.log(`[seed] done: restaurants=${rCount[0].n} dishes=${dCount[0].n} users=${uCount[0].n}`);
console.log(`[seed] demo login: demo@twiggy.test / ${demoPassword}`);
await handle.close();
