import "dotenv/config";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const MCP_URL = process.env.MCP_URL ?? "http://localhost:3000/mcp";
const ORIGIN = new URL(MCP_URL).origin;

const REQUIRED_TOOLS = [
  "search_restaurants",
  "get_menu",
  "add_to_cart",
  "view_cart",
  "preview_order",
  "place_order",
  "track_order",
  "cancel_order",
];

let passed = 0;
function ok(label: string) {
  passed++;
  console.log(`  PASS  ${label}`);
}
function assert(cond: unknown, label: string): asserts cond {
  if (!cond) throw new Error(`ASSERTION FAILED: ${label}`);
}

async function getToken(profile: Record<string, unknown>): Promise<string> {
  const res = await fetch(`${ORIGIN}/api/auth/token`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(profile),
  });
  const body = (await res.json()) as { token?: string };
  assert(res.ok && typeof body.token === "string", `token endpoint returns token (${res.status})`);
  return body.token;
}

type ToolResult = { isError?: boolean; content: Array<{ type: string; text?: string }>; parsed: any };

async function makeClient(token: string) {
  const transport = new StreamableHTTPClientTransport(new URL(MCP_URL), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  const client = new Client({ name: "twiggy-smoke", version: "1.0.0" });
  await client.connect(transport);
  const call = async (name: string, args: Record<string, unknown> = {}): Promise<ToolResult> => {
    const res = (await client.callTool({ name, arguments: args })) as {
      isError?: boolean;
      content: Array<{ type: string; text?: string }>;
    };
    const text = res.content?.[0]?.text ?? "";
    let parsed: any = null;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
    return { isError: res.isError, content: res.content, parsed };
  };
  return { client, call };
}

async function main() {
  console.log(`Twiggy MCP smoke test → ${MCP_URL}`);

  // 1. Unauthenticated request must be rejected.
  const unauth = await fetch(MCP_URL, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
  });
  assert(unauth.status === 401, `unauthenticated /mcp returns 401 (got ${unauth.status})`);
  ok("unauthenticated request rejected with 401");

  const token = await getToken({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 });
  const token2 = await getToken({ diet: "nonveg", allergens: [], city: "Bengaluru", budget: 500 });

  const { client, call } = await makeClient(token);
  const listed = await client.listTools();
  const names = listed.tools.map((t) => t.name);
  for (const req of REQUIRED_TOOLS) assert(names.includes(req), `tool ${req} is registered`);
  ok(`tools/list exposes all 8 required tools (+${names.length - 8} extras): ${names.join(", ")}`);

  // 2. Search
  const search = await call("search_restaurants", { limit: 3 });
  assert(!search.isError && search.parsed.results.length > 0, "search returns restaurants");
  const restaurant = search.parsed.results[0];
  ok(`search_restaurants → ${search.parsed.count} result(s); first: ${restaurant.name} (${restaurant.restaurant_id}), ETA ${restaurant.eta_minutes} min`);

  // 3. Menu + guardrails
  const menu = await call("get_menu", { restaurant_id: restaurant.restaurant_id });
  assert(!menu.isError && menu.parsed.dishes.length > 0, "menu returns dishes");
  const safeDishes = menu.parsed.dishes.filter((d: any) => d.compatible);
  const unsafeDish = menu.parsed.dishes.find((d: any) => !d.compatible);
  assert(safeDishes.length > 0, "at least one compatible dish exists");
  ok(`get_menu → ${menu.parsed.dishes.length} dishes, ${safeDishes.length} compatible`);

  if (unsafeDish) {
    const blocked = await call("add_to_cart", { dish_id: unsafeDish.dish_id, quantity: 1 });
    assert(blocked.isError === true, "unsafe dish is blocked");
    assert(
      ["ALLERGEN_CONFLICT", "DIET_CONFLICT", "DISH_UNAVAILABLE"].includes(blocked.parsed?.error?.code),
      `guardrail error code (got ${blocked.parsed?.error?.code})`,
    );
    ok(`guardrail blocks incompatible dish ${unsafeDish.dish_id} → ${blocked.parsed.error.code}`);
  }

  // Closed restaurant trap
  const closedSearch = await call("search_restaurants", { include_closed: true, limit: 25 });
  const closedRest = closedSearch.parsed.results.find((r: any) => r.is_open === false);
  if (closedRest) {
    const closedMenu = await call("get_menu", { restaurant_id: closedRest.restaurant_id });
    const d = closedMenu.parsed.dishes.find((x: any) => x.compatible) ?? closedMenu.parsed.dishes[0];
    const blocked = await call("add_to_cart", { dish_id: d.dish_id, quantity: 1 });
    assert(blocked.isError === true && blocked.parsed.error.code === "RESTAURANT_CLOSED", "closed restaurant blocked");
    ok(`closed restaurant ${closedRest.restaurant_id} blocked at add_to_cart → RESTAURANT_CLOSED`);
  }

  // 4. Cart
  const cheapest = [...safeDishes].sort((a: any, b: any) => a.price_paise - b.price_paise)[0];
  const added = await call("add_to_cart", { dish_id: cheapest.dish_id, quantity: 1 });
  assert(!added.isError && added.parsed.item_count === 1, "add_to_cart adds item");
  const cart = await call("view_cart");
  assert(!cart.isError && cart.parsed.items.length === 1, "view_cart shows item");
  ok(`cart → ${cart.parsed.item_count} item(s), total ₹${cart.parsed.pricing.total} from ${cart.parsed.restaurant.name}`);

  // 5. Preview → confirmation traps
  const preview = await call("preview_order");
  assert(!preview.isError && typeof preview.parsed.confirmation_id === "string", "preview returns confirmation_id");
  ok(`preview_order → confirmation ${preview.parsed.confirmation_id.slice(0, 8)}… total ₹${preview.parsed.pricing.total}, ETA ${preview.parsed.eta_minutes} min`);

  const noConf = await call("place_order", { confirmation_id: "00000000-0000-0000-0000-000000000000" });
  assert(noConf.isError === true && noConf.parsed.error.code === "CONFIRMATION_NOT_FOUND", "bogus confirmation rejected");
  ok("place_order with bogus confirmation → CONFIRMATION_NOT_FOUND");

  const other = await makeClient(token2);
  const foreign = await other.call("place_order", { confirmation_id: preview.parsed.confirmation_id });
  assert(foreign.isError === true && foreign.parsed.error.code === "CONFIRMATION_NOT_FOUND", "foreign confirmation rejected");
  ok("another user cannot use this confirmation → CONFIRMATION_NOT_FOUND");

  const placed = await call("place_order", {
    confirmation_id: preview.parsed.confirmation_id,
    confirm_high_value: preview.parsed.flags?.requires_high_value_confirmation === true,
  });
  assert(!placed.isError && placed.parsed.order_id, "place_order succeeds");
  const orderId = placed.parsed.order_id as string;
  ok(`place_order → ${orderId} (${placed.parsed.status}), total ₹${placed.parsed.pricing.total}`);

  const replay = await call("place_order", { confirmation_id: preview.parsed.confirmation_id });
  assert(replay.isError === true && replay.parsed.error.code === "CONFIRMATION_ALREADY_USED", "replay rejected");
  ok("replaying the same confirmation → CONFIRMATION_ALREADY_USED");

  const emptied = await call("view_cart");
  assert(!emptied.isError && emptied.parsed.empty === true, "cart cleared after order");
  ok("cart is empty after placing the order");

  const tracked = await call("track_order", { order_id: orderId });
  assert(!tracked.isError && tracked.parsed.order_id === orderId, "track_order returns order");
  ok(`track_order → ${tracked.parsed.status}, timeline ${tracked.parsed.timeline.length} steps`);

  const foreignTrack = await other.call("track_order", { order_id: orderId });
  assert(foreignTrack.isError === true && foreignTrack.parsed.error.code === "ORDER_NOT_FOUND", "foreign order hidden");
  ok("another user cannot track this order → ORDER_NOT_FOUND");

  const cancelled = await call("cancel_order", { order_id: orderId, reason: "smoke test" });
  if (!cancelled.isError) {
    assert(cancelled.parsed.status === "CANCELLED", "cancel sets CANCELLED");
    ok(`cancel_order → ${cancelled.parsed.status}`);
    const again = await call("cancel_order", { order_id: orderId });
    assert(again.isError === true && again.parsed.error.code === "ORDER_ALREADY_CANCELLED", "double cancel rejected");
    ok("second cancel → ORDER_ALREADY_CANCELLED");
  } else {
    assert(cancelled.parsed.error.code === "CANNOT_CANCEL", `cancel error code (got ${cancelled.parsed.error?.code})`);
    ok(`cancel_order after preparation window → CANNOT_CANCEL (${cancelled.parsed.error.message})`);
  }

  await client.close();
  await other.client.close();
  console.log(`\nSmoke test passed: ${passed} checks.`);
}

main().catch((err) => {
  console.error("\nSmoke test failed:", err);
  process.exit(1);
});
