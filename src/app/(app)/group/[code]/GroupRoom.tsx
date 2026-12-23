"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { GroupItemView, GroupPreviewResult, GroupView } from "@/lib/commerce/groups";
import type { MenuDishDTO, MenuDTO, SearchResponse } from "@/lib/commerce/catalog";
import type { OrderDTO } from "@/lib/commerce/orders";
import { apiDelete, apiFetch, apiPatch, apiPost, ApiRequestError, describeError } from "@/lib/client/api";
import {
  DIET_LABEL,
  allergenLabel,
  formatIstDateTime,
  initials,
  rupeesFromPaise,
} from "@/lib/client/format";

const GROUP_STATUS_CHIP: Record<string, string> = {
  OPEN: "chip-pista",
  LOCKED: "chip-marigold",
  ORDERED: "chip",
  CANCELLED: "chip-chilli",
};

function groupStatusLabel(status: string): string {
  switch (status) {
    case "OPEN":
      return "Open";
    case "LOCKED":
      return "Locked for checkout";
    case "ORDERED":
      return "Ordered";
    case "CANCELLED":
      return "Cancelled";
    default:
      return status;
  }
}

function VegMark({ type }: { type: string }) {
  const veg = type === "veg";
  return (
    <span
      className={`mt-0.5 grid size-3.5 shrink-0 place-items-center border-[1.5px] ${veg ? "border-ink" : "border-chilli"}`}
      title={veg ? "Vegetarian" : type === "egg" ? "Contains egg" : "Non-vegetarian"}
      aria-label={veg ? "Vegetarian" : type === "egg" ? "Contains egg" : "Non-vegetarian"}
    >
      <span className={`block size-1.5 rounded-full ${veg ? "bg-ink" : "bg-chilli"}`} />
    </span>
  );
}

function SpiceDots({ level }: { level: number }) {
  const count = Math.max(0, Math.min(5, level));
  return (
    <span className="inline-flex items-center gap-0.5" title={`Spice level ${count} of 5`}>
      {[1, 2, 3, 4, 5].map((n) => (
        <span key={n} className={`size-1.5 rounded-full ${n <= count ? "bg-chilli" : "bg-ink/15"}`} />
      ))}
    </span>
  );
}

export function GroupRoom({ initial, me }: { initial: GroupView; me: { name: string | null } }) {
  const router = useRouter();
  const code = initial.share_code;
  const encodedCode = encodeURIComponent(code);

  const [group, setGroup] = useState<GroupView>(initial);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [origin, setOrigin] = useState("");
  const [copied, setCopied] = useState(false);

  const [displayName, setDisplayName] = useState(me.name ?? "");
  const [picking, setPicking] = useState(
    initial.viewer.is_host && initial.status === "OPEN" && !initial.restaurant && initial.items.length === 0,
  );
  const [restaurants, setRestaurants] = useState<SearchResponse["results"] | null>(null);
  const [pickerError, setPickerError] = useState<string | null>(null);

  const [menu, setMenu] = useState<MenuDTO | null>(null);
  const [menuLoading, setMenuLoading] = useState(false);
  const [menuError, setMenuError] = useState<string | null>(null);
  const [menuNonce, setMenuNonce] = useState(0);
  const [recentlyAdded, setRecentlyAdded] = useState<string | null>(null);
  const addTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [preview, setPreview] = useState<GroupPreviewResult | null>(null);
  const [confirmHigh, setConfirmHigh] = useState(false);
  const [needsHigh, setNeedsHigh] = useState(false);
  const [cancelStep, setCancelStep] = useState<0 | 1>(0);

  const [mobileTab, setMobileTab] = useState<"menu" | "slip">(
    initial.status === "OPEN" || initial.viewer.is_host ? "menu" : "slip",
  );

  useEffect(() => {
    setOrigin(window.location.origin);
    return () => {
      if (addTimerRef.current) clearTimeout(addTimerRef.current);
    };
  }, []);

  const run = useCallback(async function run<T>(key: string, fn: () => Promise<T>): Promise<T | null> {
    setBusy(key);
    setError(null);
    try {
      return await fn();
    } catch (err) {
      setError(describeError(err));
      return null;
    } finally {
      setBusy(null);
    }
  }, []);

  // Poll for other members' additions, lock/place transitions and expiry.
  useEffect(() => {
    if (group.status !== "OPEN" && group.status !== "LOCKED") return;
    let stopped = false;
    const load = async () => {
      try {
        const fresh = await apiFetch<GroupView>(`/api/group/${encodedCode}/updates`, { cache: "no-store" });
        if (!stopped) setGroup(fresh);
      } catch {
        // Transient poll failure: the next tick will retry.
      }
    };
    const timer = setInterval(load, 2500);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [encodedCode, group.status]);

  // Any change to the slip invalidates a checkout preview.
  const slipSignature = useMemo(
    () =>
      `${group.items
        .map((i) => `${i.item_id}:${i.quantity}:${i.unit_price_paise}:${i.member_id}`)
        .join(",")}|${group.restaurant?.restaurant_id ?? "none"}|${group.status}`,
    [group.items, group.restaurant?.restaurant_id, group.status],
  );
  useEffect(() => {
    setPreview(null);
    setNeedsHigh(false);
    setConfirmHigh(false);
  }, [slipSignature]);

  const restaurantId = group.restaurant?.restaurant_id ?? null;

  // Menu for the chosen restaurant (only while the group is open).
  useEffect(() => {
    setMenu(null);
    setMenuError(null);
    if (!restaurantId || group.status !== "OPEN") {
      setMenuLoading(false);
      return;
    }
    let cancelled = false;
    setMenuLoading(true);
    apiFetch<MenuDTO>(`/api/restaurants/${encodeURIComponent(restaurantId)}/menu`)
      .then((data) => {
        if (!cancelled) setMenu(data);
      })
      .catch((err) => {
        if (!cancelled) setMenuError(describeError(err));
      })
      .finally(() => {
        if (!cancelled) setMenuLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [restaurantId, group.status, menuNonce]);

  const pickerNeeded =
    group.viewer.is_host && group.status === "OPEN" && group.items.length === 0 && picking;

  useEffect(() => {
    if (!pickerNeeded || restaurants !== null) return;
    let cancelled = false;
    apiFetch<SearchResponse>("/api/restaurants?limit=10&sort=rating")
      .then((res) => {
        if (!cancelled) setRestaurants(res.results);
      })
      .catch((err) => {
        if (!cancelled) setPickerError(describeError(err));
      });
    return () => {
      cancelled = true;
    };
  }, [pickerNeeded, restaurants]);

  async function join() {
    const view = await run("join", () =>
      apiPost<GroupView>(`/api/group/${encodedCode}/join`, {
        ...(displayName.trim() ? { display_name: displayName.trim() } : {}),
      }),
    );
    if (view) {
      setGroup(view);
      setMobileTab("menu");
    }
  }

  async function chooseRestaurant(id: string) {
    const view = await run("restaurant", () =>
      apiPatch<GroupView>(`/api/group/${encodedCode}`, { restaurant_id: id }),
    );
    if (view) {
      setGroup(view);
      setPicking(false);
    }
  }

  async function addDish(dish: MenuDishDTO) {
    const view = await run(`add:${dish.dish_id}`, () =>
      apiPost<GroupView>(`/api/group/${encodedCode}/items`, { dish_id: dish.dish_id, quantity: 1 }),
    );
    if (view) {
      setGroup(view);
      setRecentlyAdded(dish.dish_id);
      if (addTimerRef.current) clearTimeout(addTimerRef.current);
      addTimerRef.current = setTimeout(() => setRecentlyAdded((cur) => (cur === dish.dish_id ? null : cur)), 1400);
    }
  }

  async function changeQty(item: GroupItemView, nextQuantity: number) {
    if (nextQuantity <= 0) {
      await removeItem(item.item_id);
      return;
    }
    const view = await run(`item:${item.item_id}`, () =>
      apiPatch<GroupView>(`/api/group/${encodedCode}/items/${encodeURIComponent(item.item_id)}`, {
        quantity: nextQuantity,
      }),
    );
    if (view) setGroup(view);
  }

  async function removeItem(itemId: string) {
    const view = await run(`remove:${itemId}`, () =>
      apiDelete<GroupView>(`/api/group/${encodedCode}/items/${encodeURIComponent(itemId)}`),
    );
    if (view) setGroup(view);
  }

  async function lockAndPreview() {
    setBusy("lock");
    setError(null);
    try {
      const locked = await apiPost<GroupView>(`/api/group/${encodedCode}/lock`);
      setGroup(locked);
      setBusy("preview");
      try {
        const result = await apiPost<GroupPreviewResult>(`/api/group/${encodedCode}/preview`);
        setPreview(result);
        setNeedsHigh(false);
        setConfirmHigh(false);
        setMobileTab("menu");
      } catch (err) {
        setError(describeError(err));
      }
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(null);
    }
  }

  async function reviewCheckout() {
    setBusy("preview");
    setError(null);
    try {
      const result = await apiPost<GroupPreviewResult>(`/api/group/${encodedCode}/preview`);
      setPreview(result);
      setNeedsHigh(false);
      setConfirmHigh(false);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(null);
    }
  }

  async function placeOrder() {
    if (!preview) return;
    const high = preview.flags.requires_high_value_confirmation || needsHigh;
    if (high && !confirmHigh) {
      setNeedsHigh(true);
      setError("This total is above ₹2,000. Tick the box to confirm the amount before placing.");
      return;
    }
    setBusy("place");
    setError(null);
    try {
      // Server-enforced two-step handshake for >₹2,000 group orders. The
      // checkbox above is the host's explicit second confirmation.
      let order: OrderDTO | null = null;
      if (high) {
        try {
          order = await apiPost<OrderDTO>(`/api/group/${encodedCode}/place`, {
            confirmation_id: preview.confirmation_id,
          });
        } catch (err) {
          if (!(err instanceof ApiRequestError && err.code === "HIGH_VALUE_CONFIRMATION_REQUIRED")) throw err;
        }
      }
      if (!order) {
        order = await apiPost<OrderDTO>(`/api/group/${encodedCode}/place`, {
          confirmation_id: preview.confirmation_id,
          ...(high ? { confirm_high_value: true } : {}),
        });
      }
      setGroup((prev) => ({ ...prev, status: "ORDERED", order_id: order.order_id }));
      router.push(`/orders/${encodeURIComponent(order.order_id)}`);
    } catch (err) {
      if (err instanceof ApiRequestError) {
        if (err.code === "HIGH_VALUE_CONFIRMATION_REQUIRED") setNeedsHigh(true);
        if (
          ["CONFIRMATION_STALE", "CONFIRMATION_EXPIRED", "CONFIRMATION_NOT_ACTIVE", "CONFIRMATION_ALREADY_USED", "CONFIRMATION_NOT_FOUND"].includes(
            err.code,
          )
        ) {
          setPreview(null);
        }
      }
      setError(describeError(err));
    } finally {
      setBusy(null);
    }
  }

  async function cancelGroup() {
    if (cancelStep === 0) {
      setCancelStep(1);
      return;
    }
    const view = await run("cancel", () => apiPost<GroupView>(`/api/group/${encodedCode}/cancel`));
    if (view) {
      setGroup(view);
      setPreview(null);
      setCancelStep(0);
    }
  }

  async function copyShare() {
    try {
      await navigator.clipboard.writeText(`${origin || ""}/group/${code}`);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  }

  const isHost = group.viewer.is_host;
  const isMember = group.viewer.is_member;
  const myMemberId = group.viewer.member_id;
  const open = group.status === "OPEN";
  const locked = group.status === "LOCKED";
  const canAdd = group.can_add_items && isMember;
  const itemCount = group.items.reduce((sum, i) => sum + i.quantity, 0);
  const hostMember = group.members.find((m) => m.role === "host");
  const blockedCount = menu?.incompatible_count ?? 0;
  const compatibleDishes = menu?.dishes.filter((d) => d.compatible) ?? [];
  const blockedDishes = menu?.dishes.filter((d) => !d.compatible) ?? [];
  const anyBusy = busy !== null;

  const mainTabLabel = open ? "Menu" : locked ? "Checkout" : "Status";

  const picker = (
    <section className="slip p-5">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="font-display text-2xl font-semibold">
          {group.restaurant ? "Change restaurant" : "Pick a restaurant"}
        </h2>
        {group.restaurant ? (
          <button type="button" onClick={() => setPicking(false)} disabled={anyBusy} className="btn-ghost btn-sm ml-auto">
            Keep {group.restaurant.name}
          </button>
        ) : null}
      </div>
      <p className="mt-1 text-sm text-ink-soft">
        Only open kitchens in your city are listed. Everyone can add dishes once a restaurant is chosen.
      </p>
      {pickerError ? <p className="mt-2 text-sm text-chilli">{pickerError}</p> : null}
      {restaurants === null && !pickerError ? <p className="mt-4 text-sm text-ink-soft">Finding open kitchens…</p> : null}
      {restaurants !== null && restaurants.length === 0 ? (
        <p className="mt-4 text-sm text-ink-soft">No open restaurants right now. Try again in a little while.</p>
      ) : null}
      {restaurants ? (
        <ul className="mt-4 divide-y divide-ink/10 border-y border-ink/15">
          {restaurants.map((r) => {
            const current = group.restaurant?.restaurant_id === r.restaurant_id;
            return (
              <li key={r.restaurant_id} className="flex flex-wrap items-center gap-3 py-3">
                <div className="min-w-0">
                  <p className="font-semibold">
                    {r.name}
                    {current ? <span className="chip-marigold ml-2 align-middle">Current</span> : null}
                  </p>
                  <p className="mt-0.5 text-xs text-ink-soft">
                    {r.cuisine} · ★ {r.rating} · {r.eta_minutes} min · delivery{" "}
                    {r.delivery_fee_paise === 0 ? "free" : rupeesFromPaise(r.delivery_fee_paise)}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void chooseRestaurant(r.restaurant_id)}
                  disabled={anyBusy}
                  className={`${current ? "btn-outline" : "btn-primary"} btn-sm ml-auto`}
                >
                  {busy === "restaurant" ? "Saving…" : current ? "Keep" : "Choose"}
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );

  const menuSection = group.restaurant ? (
    <section className="slip p-5">
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-display text-2xl font-semibold">{group.restaurant.name}</h2>
            {group.restaurant.is_open ? (
              <span className="chip-pista">Open now</span>
            ) : (
              <span className="chip-chilli">Closed</span>
            )}
          </div>
          <p className="mt-0.5 text-sm text-ink-soft">
            {group.restaurant.cuisine} · {group.restaurant.city} · delivery{" "}
            {group.restaurant.delivery_fee_paise === 0 ? "free" : rupeesFromPaise(group.restaurant.delivery_fee_paise)}
          </p>
        </div>
        {isHost && open && group.items.length === 0 && !picking ? (
          <button type="button" onClick={() => setPicking(true)} disabled={anyBusy} className="btn-ghost btn-sm ml-auto">
            Change restaurant
          </button>
        ) : null}
      </div>

      {isHost && open && group.items.length === 0 && picking ? (
        <div className="mt-4">{picker}</div>
      ) : null}

      {!isHost && open && group.items.length === 0 && !picking ? (
        <p className="mt-3 rounded-md border border-ink/15 bg-paper-deep/40 px-3 py-2 text-sm text-ink-soft">
          The host is still picking a restaurant. Dishes will appear here as soon as they choose one.
        </p>
      ) : null}

      {open && !isMember ? (
        <p className="mt-3 rounded-md border border-marigold/60 bg-marigold/10 px-3 py-2 text-sm">
          Join this group to add dishes under your own name.
        </p>
      ) : null}

      {open && isMember && group.restaurant && !group.restaurant.is_open ? (
        <p className="mt-3 rounded-md border border-chilli/30 bg-chilli/[0.06] px-3 py-2 text-sm text-chilli">
          This kitchen is closed right now, so dishes can&apos;t be added. Pick another restaurant if the slip is still
          empty.
        </p>
      ) : null}

      {open && isMember && group.restaurant.is_open ? (
        <>
          {menuLoading ? <p className="mt-4 text-sm text-ink-soft">Reading the menu and checking your profile…</p> : null}
          {menuError ? (
            <div className="mt-4 flex flex-wrap items-center gap-2 rounded-md border border-chilli/30 bg-chilli/[0.06] px-3 py-2 text-sm text-chilli">
              <span>{menuError}</span>
              <button type="button" onClick={() => setMenuNonce((n) => n + 1)} className="btn-outline btn-sm ml-auto">
                Try again
              </button>
            </div>
          ) : null}
          {menu && !menuLoading ? (
            <>
              {compatibleDishes.length === 0 ? (
                <p className="mt-4 text-sm text-ink-soft">
                  Nothing on this menu fits your diet and allergies. {blockedCount > 0 ? "The blocked dishes are listed below." : ""}
                </p>
              ) : (
                <ul className="mt-4 divide-y divide-ink/10 border-t border-ink/15">
                  {compatibleDishes.map((dish) => {
                    const adding = busy === `add:${dish.dish_id}`;
                    return (
                      <li key={dish.dish_id} className="flex flex-wrap items-start gap-3 py-3.5">
                        <VegMark type={dish.veg_type} />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                            <p className="font-semibold leading-snug">{dish.name}</p>
                            {dish.jain_friendly ? <span className="chip-pista">Jain</span> : null}
                          </div>
                          <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-ink-soft">
                            <span className="text-sm font-semibold text-ink tabular-nums">
                              {rupeesFromPaise(dish.price_paise)}
                            </span>
                            <span className="inline-flex items-center gap-1">
                              <SpiceDots level={dish.spice_level} /> spice {dish.spice_level}/5
                            </span>
                            <span>★ {dish.rating}</span>
                            <span>{dish.prep_minutes} min prep</span>
                          </p>
                          {dish.allergens.length > 0 ? (
                            <p className="mt-0.5 text-[11px] text-ink-soft">
                              Contains: {dish.allergens.map(allergenLabel).join(", ")}
                            </p>
                          ) : null}
                        </div>
                        <button
                          type="button"
                          onClick={() => void addDish(dish)}
                          disabled={anyBusy || !canAdd}
                          className={`btn-sm shrink-0 ${recentlyAdded === dish.dish_id ? "btn-outline" : "btn-marigold"}`}
                          aria-label={`Add ${dish.name} to the group slip`}
                        >
                          {adding ? "Adding…" : recentlyAdded === dish.dish_id ? "Added" : "+ Add"}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}

              {blockedCount > 0 ? (
                <details className="mt-4 rounded-md border border-ink/15 bg-paper-deep/30 px-3 py-2">
                  <summary className="cursor-pointer select-none text-sm font-medium text-ink-soft">
                    Blocked for your profile ({blockedCount}) — view
                  </summary>
                  <ul className="mt-2 divide-y divide-ink/10">
                    {blockedDishes.map((dish) => (
                      <li key={dish.dish_id} className="flex flex-wrap items-start gap-2 py-2 opacity-70">
                        <VegMark type={dish.veg_type} />
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-medium leading-snug line-through decoration-ink/30">{dish.name}</p>
                          <p className="mt-0.5 text-xs text-ink-soft">{rupeesFromPaise(dish.price_paise)}</p>
                        </div>
                        <div className="flex flex-wrap gap-1">
                          {!dish.diet_ok ? (
                            <span className="chip-chilli">Not {DIET_LABEL[menu.profile.diet] ?? menu.profile.diet}</span>
                          ) : null}
                          {dish.allergen_conflicts.map((allergen) => (
                            <span key={allergen} className="chip-chilli">
                              {allergenLabel(allergen)}
                            </span>
                          ))}
                        </div>
                      </li>
                    ))}
                  </ul>
                  <p className="mt-1 text-[11px] leading-relaxed text-ink-soft">
                    These are hidden from Add because they conflict with <strong>your</strong> profile. Other members&apos; items
                    are checked against theirs separately.
                  </p>
                </details>
              ) : null}
            </>
          ) : null}
        </>
      ) : null}
    </section>
  ) : null;

  const checkoutSection = locked ? (
    <section className="slip p-5">
      <div className="flex flex-wrap items-center gap-2">
        <span className="chip-marigold">Locked</span>
        <h2 className="font-display text-2xl font-semibold">Checkout</h2>
      </div>
      {isHost ? (
        preview ? (
          <>
            <p className="mt-1 text-sm text-ink-soft">
              Everything is re-checked against each member&apos;s profile when the order is placed. Confirmation is valid
              for {Math.max(1, Math.round(preview.expires_in_seconds / 60))} min.
            </p>
            <dl className="mt-4 space-y-1.5 border-y border-ink/15 py-3 text-sm">
              <div className="flex justify-between">
                <dt className="text-ink-soft">Items</dt>
                <dd className="tabular-nums">{rupeesFromPaise(preview.pricing.subtotalPaise)}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-ink-soft">Tax (5%)</dt>
                <dd className="tabular-nums">{rupeesFromPaise(preview.pricing.taxPaise)}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-ink-soft">Delivery</dt>
                <dd className="tabular-nums">
                  {preview.pricing.deliveryFeePaise === 0 ? "Free" : rupeesFromPaise(preview.pricing.deliveryFeePaise)}
                </dd>
              </div>
              <div className="flex justify-between border-t border-ink/15 pt-1.5 text-lg font-semibold">
                <dt>Total</dt>
                <dd className="tabular-nums">{rupeesFromPaise(preview.pricing.totalPaise)}</dd>
              </div>
            </dl>
            <div className="mt-2 flex flex-wrap gap-1.5">
              <span className="chip">{preview.eta_minutes} min ETA</span>
              {preview.flags.over_budget ? (
                <span className="chip-chilli">Your share is over budget</span>
              ) : (
                <span className="chip-pista">Your share is within budget</span>
              )}
              {preview.flags.requires_high_value_confirmation ? <span className="chip-marigold">Above ₹2,000</span> : null}
            </div>
            {preview.flags.requires_high_value_confirmation || needsHigh ? (
              <label className="mt-3 flex items-start gap-2 rounded-md border border-marigold/70 bg-marigold/10 px-3 py-2 text-sm">
                <input
                  type="checkbox"
                  checked={confirmHigh}
                  onChange={(e) => setConfirmHigh(e.target.checked)}
                  className="mt-0.5 size-4 accent-[#14382c]"
                />
                <span>
                  I confirm this group total of <strong>{rupeesFromPaise(preview.pricing.totalPaise)}</strong>, above ₹2,000.
                </span>
              </label>
            ) : null}
            <div className="mt-4 flex flex-wrap gap-2">
              <button type="button" onClick={() => void placeOrder()} disabled={anyBusy} className="btn-primary">
                {busy === "place" ? "Placing…" : "Place group order"}
              </button>
              <button type="button" onClick={() => void reviewCheckout()} disabled={anyBusy} className="btn-outline">
                {busy === "preview" ? "Refreshing…" : "Refresh preview"}
              </button>
            </div>
            <p className="mt-2 text-[11px] leading-relaxed text-ink-soft">
              One order will be placed in your name for {group.restaurant?.name ?? "the restaurant"}, with each item labelled
              for its member.
            </p>
          </>
        ) : (
          <>
            <p className="mt-1 text-sm text-ink-soft">
              Each member&apos;s items are re-checked against their diet, allergies, budget and live prices. Preview to get a
              confirmation before placing.
            </p>
            <button type="button" onClick={() => void reviewCheckout()} disabled={anyBusy} className="btn-primary mt-4">
              {busy === "preview" ? "Checking…" : "Review checkout"}
            </button>
          </>
        )
      ) : (
        <>
          <p className="mt-1 text-sm text-ink-soft">
            {hostMember?.display_name ?? "The host"} locked the slip and will place the order. This page updates on its own.
          </p>
          <div className="mt-4 h-1.5 overflow-hidden rounded-full bg-ink/10">
            <div className="h-full w-1/2 animate-pulse rounded-full bg-marigold" />
          </div>
        </>
      )}
    </section>
  ) : null;

  const orderedSection =
    group.status === "ORDERED" ? (
      <section className="slip p-5">
        <span className="chip-pista">Ordered</span>
        <h2 className="mt-2 font-display text-3xl font-semibold">The order is in.</h2>
        <p className="mt-1 text-sm text-ink-soft">
          {group.order_id ? `Order ${group.order_id} was placed by ${hostMember?.display_name ?? "the host"}.` : "The order was placed."}
        </p>
        <div className="mt-4 flex flex-wrap gap-2">
          {group.order_id ? (
            <Link href={`/orders/${encodeURIComponent(group.order_id)}`} className="btn-primary">
              Track order
            </Link>
          ) : null}
          <Link href="/group" className="btn-outline">
            All group orders
          </Link>
        </div>
      </section>
    ) : null;

  const cancelledSection =
    group.status === "CANCELLED" ? (
      <section className="slip p-5">
        <span className="chip-chilli">Closed</span>
        <h2 className="mt-2 font-display text-3xl font-semibold">This group order was cancelled.</h2>
        <p className="mt-1 text-sm text-ink-soft">
          {group.is_expired
            ? "It expired before checkout — group orders stay open for about 2 hours."
            : "Nothing was placed or charged. Start a fresh one whenever you like."}
        </p>
        <Link href="/group" className="btn-primary mt-4">
          Start a new group order
        </Link>
      </section>
    ) : null;

  const slipAside = (
    <>
      {open || locked ? (
        <section className="slip-soft p-4">
          <div className="flex items-center gap-2">
            <h2 className="font-display text-lg font-semibold">Invite people</h2>
            <span className="ml-auto text-xs text-ink-soft">{group.members.length}/12 joined</span>
          </div>
          <div className="mt-2 flex gap-2">
            <input
              readOnly
              value={origin ? `${origin}/group/${code}` : `/group/${code}`}
              onFocus={(e) => e.currentTarget.select()}
              className="field min-w-0 flex-1 text-xs"
              aria-label="Share link"
            />
            <button type="button" onClick={() => void copyShare()} className="btn-outline btn-sm shrink-0">
              {copied ? "Copied" : "Copy"}
            </button>
          </div>
          <p className="mt-1.5 text-[11px] text-ink-soft">
            Share code <span className="font-semibold text-ink">{code}</span> · closes {formatIstDateTime(group.expires_at)}
          </p>
        </section>
      ) : null}

      <section className="slip-soft p-4">
        <h2 className="font-display text-lg font-semibold">People</h2>
        <ul className="mt-2 space-y-2.5">
          {group.members.map((member) => (
            <li key={member.member_id} className="flex items-start gap-2.5">
              <span className="grid size-8 shrink-0 place-items-center rounded-full border-[1.5px] border-ink/50 bg-paper text-xs font-bold">
                {initials(member.display_name)}
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold leading-tight">
                  {member.display_name}
                  {member.is_you ? <span className="ml-1 font-normal text-ink-soft">(you)</span> : null}
                </p>
                <p className="mt-0.5 flex flex-wrap items-center gap-1 text-[11px] text-ink-soft">
                  {member.role === "host" ? <span className="chip-marigold">Host</span> : null}
                  <span>
                    {member.item_count} item{member.item_count === 1 ? "" : "s"} · {rupeesFromPaise(member.subtotal_paise)}
                  </span>
                </p>
                {member.over_budget || member.is_you ? (
                  <p className="mt-0.5 flex flex-wrap gap-1">
                    {member.over_budget ? (
                      <span className="chip-chilli">
                        Over budget
                        {member.is_you && member.over_budget_by_paise
                          ? ` by ${rupeesFromPaise(member.over_budget_by_paise)}`
                          : ""}
                      </span>
                    ) : null}
                    {member.is_you && member.budget_paise !== null ? (
                      <span className="chip">
                        Budget {rupeesFromPaise(member.budget_paise)}
                        {member.over_budget ? "" : ` · ${rupeesFromPaise(Math.max(0, member.budget_paise - member.subtotal_paise))} left`}
                      </span>
                    ) : null}
                  </p>
                ) : null}
              </div>
              {member.is_you && member.role !== "host" ? <span className="text-[11px] text-ink-soft">member</span> : null}
            </li>
          ))}
        </ul>
      </section>

      <section className="slip-soft p-4">
        <div className="flex items-baseline gap-2">
          <h2 className="font-display text-lg font-semibold">On the slip</h2>
          <span className="ml-auto text-xs text-ink-soft">
            {itemCount} item{itemCount === 1 ? "" : "s"}
          </span>
        </div>
        {group.items.length === 0 ? (
          <p className="mt-2 text-sm text-ink-soft">
            Nothing yet. {open ? "Pick a dish from the menu and it lands here." : ""}
          </p>
        ) : (
          <ul className="mt-2 divide-y divide-ink/10">
            {group.items.map((item) => {
              const mine = item.member_id === myMemberId;
              const showControls = open && canAdd && (mine || isHost);
              const rowBusy = busy === `item:${item.item_id}` || busy === `remove:${item.item_id}`;
              return (
                <li key={item.item_id} className="py-2.5">
                  <div className="flex items-start gap-2">
                    <VegMark type={item.veg_type} />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium leading-snug">{item.name}</p>
                      <p className="mt-0.5 text-[11px] text-ink-soft">
                        {item.member_name}
                        {mine ? " (you)" : ""} · {rupeesFromPaise(item.unit_price_paise)} each
                      </p>
                    </div>
                    <p className="text-sm font-semibold tabular-nums">{rupeesFromPaise(item.line_total_paise)}</p>
                  </div>
                  {showControls ? (
                    <div className="mt-1.5 flex items-center gap-1.5 pl-5">
                      {mine ? (
                        <>
                          <button
                            type="button"
                            onClick={() => void changeQty(item, item.quantity - 1)}
                            disabled={anyBusy}
                            className="grid size-7 place-items-center rounded border-[1.5px] border-ink/30 text-sm font-semibold hover:border-ink disabled:opacity-40"
                            aria-label={`Reduce ${item.name}`}
                          >
                            −
                          </button>
                          <span className="w-5 text-center text-sm font-semibold tabular-nums">{item.quantity}</span>
                          <button
                            type="button"
                            onClick={() => void changeQty(item, item.quantity + 1)}
                            disabled={anyBusy || item.quantity >= 20}
                            className="grid size-7 place-items-center rounded border-[1.5px] border-ink/30 text-sm font-semibold hover:border-ink disabled:opacity-40"
                            aria-label={`Add another ${item.name}`}
                          >
                            +
                          </button>
                          <button
                            type="button"
                            onClick={() => void removeItem(item.item_id)}
                            disabled={anyBusy}
                            className="ml-auto text-[11px] font-medium text-ink-soft underline-offset-2 hover:text-chilli hover:underline disabled:opacity-40"
                          >
                            Remove
                          </button>
                        </>
                      ) : (
                        <>
                          <span className="text-xs text-ink-soft">qty {item.quantity}</span>
                          <button
                            type="button"
                            onClick={() => void removeItem(item.item_id)}
                            disabled={anyBusy}
                            className="ml-auto text-[11px] font-medium text-ink-soft underline-offset-2 hover:text-chilli hover:underline disabled:opacity-40"
                            title="Hosts can remove any item until the slip is locked"
                          >
                            Host remove
                          </button>
                        </>
                      )}
                      {rowBusy ? <span className="text-[11px] text-ink-soft">updating…</span> : null}
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}

        {group.pricing && itemCount > 0 ? (
          <dl className="mt-2 space-y-1 border-t border-ink/15 pt-2.5 text-sm">
            <div className="flex justify-between">
              <dt className="text-ink-soft">Subtotal</dt>
              <dd className="tabular-nums">{rupeesFromPaise(group.pricing.subtotalPaise)}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-ink-soft">Tax (5%)</dt>
              <dd className="tabular-nums">{rupeesFromPaise(group.pricing.taxPaise)}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-ink-soft">Delivery</dt>
              <dd className="tabular-nums">
                {group.pricing.deliveryFeePaise === 0 ? "Free" : rupeesFromPaise(group.pricing.deliveryFeePaise)}
              </dd>
            </div>
            <div className="flex justify-between border-t border-ink/15 pt-1.5 text-base font-semibold">
              <dt>Total</dt>
              <dd className="tabular-nums">{rupeesFromPaise(group.pricing.totalPaise)}</dd>
            </div>
          </dl>
        ) : null}

        {open && isHost ? (
          <div className="mt-4 border-t border-ink/15 pt-3">
            <button
              type="button"
              onClick={() => void lockAndPreview()}
              disabled={anyBusy || itemCount === 0 || !group.restaurant}
              className="btn-primary w-full"
            >
              {busy === "lock" || busy === "preview" ? "Locking the slip…" : "Lock & review checkout"}
            </button>
            <p className="mt-1.5 text-[11px] leading-relaxed text-ink-soft">
              {itemCount === 0
                ? "Add at least one dish before locking."
                : "Locking closes the slip to new items and members. You can still cancel before placing."}
            </p>
          </div>
        ) : null}

        {open && !isHost && isMember ? (
          <p className="mt-3 border-t border-ink/15 pt-2.5 text-[11px] leading-relaxed text-ink-soft">
            Add or change your dishes any time before the host locks the slip.
          </p>
        ) : null}

        {(open || locked) && isHost ? (
          <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-ink/15 pt-3">
            {cancelStep === 1 ? (
              <>
                <span className="text-xs text-ink-soft">Cancel the whole group?</span>
                <button type="button" onClick={() => setCancelStep(0)} disabled={anyBusy} className="btn-ghost btn-sm ml-auto">
                  Keep it
                </button>
                <button type="button" onClick={() => void cancelGroup()} disabled={anyBusy} className="btn-danger btn-sm">
                  {busy === "cancel" ? "Cancelling…" : "Yes, cancel group"}
                </button>
              </>
            ) : (
              <button type="button" onClick={() => setCancelStep(1)} disabled={anyBusy} className="btn-danger btn-sm">
                Cancel group order
              </button>
            )}
          </div>
        ) : null}
      </section>
    </>
  );

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-7 sm:px-6">
      <Link href="/group" className="text-sm font-medium text-ink-soft hover:text-ink">
        ← All group orders
      </Link>

      <div className="mt-3 flex flex-wrap items-start gap-3">
        <div className="min-w-0">
          <p className="text-sm text-ink-soft">Group order</p>
          <h1 className="font-display text-3xl font-semibold tracking-tight sm:text-4xl">
            {group.restaurant?.name ?? (open ? "Pick a restaurant" : group.status === "ORDERED" ? "Group order placed" : "Group order")}
          </h1>
          <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-ink-soft">
            <span className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold ${GROUP_STATUS_CHIP[group.status] ?? "chip"}`}>
              {groupStatusLabel(group.status)}
            </span>
            <span>
              {group.members.length} member{group.members.length === 1 ? "" : "s"} · {itemCount} item{itemCount === 1 ? "" : "s"}
            </span>
            {group.pricing && itemCount > 0 ? <span>· {rupeesFromPaise(group.pricing.totalPaise)}</span> : null}
          </p>
        </div>
        {group.order_id ? (
          <Link href={`/orders/${encodeURIComponent(group.order_id)}`} className="btn-marigold ml-auto">
            Track order
          </Link>
        ) : null}
      </div>

      {error ? (
        <div
          className="mt-4 flex flex-wrap items-start gap-2 rounded-md border border-chilli/35 bg-chilli/[0.06] px-3 py-2 text-sm text-chilli"
          role="alert"
        >
          <span className="min-w-0 flex-1">{error}</span>
          <button type="button" onClick={() => setError(null)} className="font-semibold underline underline-offset-2">
            Dismiss
          </button>
        </div>
      ) : null}

      {!isMember && open ? (
        <section className="slip mt-5 p-5">
          <span className="chip-marigold">You&apos;re invited</span>
          <h2 className="mt-2 font-display text-2xl font-semibold">Join this group order</h2>
          <p className="mt-1 max-w-2xl text-sm leading-relaxed text-ink-soft">
            Add dishes under your own name. Your diet, allergies and budget are checked against you alone — the host pays
            and places one order.
          </p>
          <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-end">
            <div className="sm:max-w-xs sm:flex-1">
              <label className="field-label" htmlFor="join-display-name">
                Display name for the slip
              </label>
              <input
                id="join-display-name"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                maxLength={40}
                className="field"
                placeholder="e.g. Asha"
              />
            </div>
            <button type="button" onClick={() => void join()} disabled={anyBusy} className="btn-primary shrink-0">
              {busy === "join" ? "Joining…" : "Join group"}
            </button>
          </div>
        </section>
      ) : null}

      {!isMember && !open ? (
        <p className="mt-4 rounded-md border border-ink/20 bg-paper-deep/40 px-3 py-2 text-sm text-ink-soft">
          This group is {groupStatusLabel(group.status).toLowerCase()} and isn&apos;t accepting new members.
        </p>
      ) : null}

      <div className="mb-4 mt-6 flex gap-1 rounded-md border-[1.5px] border-ink/25 p-1 lg:hidden" role="tablist" aria-label="Group order sections">
        <button
          type="button"
          role="tab"
          aria-selected={mobileTab === "menu"}
          onClick={() => setMobileTab("menu")}
          className={`flex-1 rounded px-3 py-1.5 text-sm font-semibold transition-colors ${
            mobileTab === "menu" ? "bg-ink text-paper" : "text-ink-soft hover:text-ink"
          }`}
        >
          {mainTabLabel}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mobileTab === "slip"}
          onClick={() => setMobileTab("slip")}
          className={`flex-1 rounded px-3 py-1.5 text-sm font-semibold transition-colors ${
            mobileTab === "slip" ? "bg-ink text-paper" : "text-ink-soft hover:text-ink"
          }`}
        >
          Slip{itemCount > 0 ? ` (${itemCount})` : ""}
        </button>
      </div>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_360px]">
        <section className={`${mobileTab === "menu" ? "block" : "hidden"} min-w-0 space-y-5 lg:block`}>
          {checkoutSection}
          {orderedSection}
          {cancelledSection}
          {open ? (
            <>
              {!group.restaurant && !isHost ? (
                <section className="slip p-5">
                  <h2 className="font-display text-2xl font-semibold">Hatching a plan</h2>
                  <p className="mt-1 text-sm text-ink-soft">
                    The host hasn&apos;t picked a restaurant yet. When they do, the menu shows up here. You can already join
                    and set your display name.
                  </p>
                </section>
              ) : null}
              {!group.restaurant && isHost ? picker : null}
              {menuSection}
            </>
          ) : null}
        </section>

        <aside className={`${mobileTab === "slip" ? "block" : "hidden"} space-y-5 lg:block`}>{slipAside}</aside>
      </div>
    </div>
  );
}
