"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { CartView } from "@/lib/commerce/cart";
import type { OrderDTO, PreviewResult } from "@/lib/commerce/orders";
import { apiDelete, apiPatch, apiPost, ApiRequestError, describeError } from "@/lib/client/api";
import { rupeesFromPaise } from "@/lib/client/format";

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

export function CartPanel({
  cart,
  loading,
  error,
  lastOrder,
  onCartUpdated,
  onRefresh,
  onPlaced,
  onClose,
}: {
  cart: CartView | null;
  loading: boolean;
  error?: string | null;
  lastOrder?: OrderDTO | null;
  onCartUpdated: (cart: CartView) => void;
  onRefresh: () => void;
  onPlaced: (order: OrderDTO) => void;
  onClose?: () => void;
}) {
  const [busyDish, setBusyDish] = useState<string | null>(null);
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [confirmHigh, setConfirmHigh] = useState(false);
  const [needsHigh, setNeedsHigh] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [placing, setPlacing] = useState(false);
  const [panelError, setPanelError] = useState<string | null>(null);

  const itemCount = cart?.item_count ?? 0;
  const totalPaise = cart?.pricing.totalPaise ?? 0;

  useEffect(() => {
    setPreview(null);
    setNeedsHigh(false);
    setConfirmHigh(false);
  }, [itemCount, totalPaise]);

  async function changeQty(dishId: string, quantity: number) {
    if (!cart) return;
    setBusyDish(dishId);
    setPanelError(null);
    try {
      const updated =
        quantity <= 0
          ? await apiDelete<CartView>(`/api/cart/items/${encodeURIComponent(dishId)}`)
          : await apiPatch<CartView>(`/api/cart/items/${encodeURIComponent(dishId)}`, { quantity });
      onCartUpdated(updated);
    } catch (err) {
      setPanelError(describeError(err));
    } finally {
      setBusyDish(null);
    }
  }

  async function review() {
    setPreviewing(true);
    setPanelError(null);
    setNeedsHigh(false);
    setConfirmHigh(false);
    try {
      const result = await apiPost<PreviewResult>("/api/orders/preview", {});
      setPreview(result);
    } catch (err) {
      setPanelError(describeError(err));
    } finally {
      setPreviewing(false);
    }
  }

  async function place() {
    if (!preview) return;
    const high = preview.flags.requires_high_value_confirmation || needsHigh;
    if (high && !confirmHigh) {
      setNeedsHigh(true);
      setPanelError("This total is above ₹2,000. Tick the box to confirm the amount before placing.");
      return;
    }
    setPlacing(true);
    setPanelError(null);
    try {
      // High-value orders are a server-enforced two-step handshake. The checkbox
      // above is the user's explicit second confirmation; register the gate
      // first (expected HIGH_VALUE_CONFIRMATION_REQUIRED), then place.
      let order: OrderDTO | null = null;
      if (high) {
        try {
          order = await apiPost<OrderDTO>("/api/orders", { confirmation_id: preview.confirmation_id });
        } catch (err) {
          if (!(err instanceof ApiRequestError && err.code === "HIGH_VALUE_CONFIRMATION_REQUIRED")) throw err;
        }
      }
      if (!order) {
        order = await apiPost<OrderDTO>("/api/orders", {
          confirmation_id: preview.confirmation_id,
          ...(high ? { confirm_high_value: true } : {}),
        });
      }
      setPreview(null);
      setNeedsHigh(false);
      setConfirmHigh(false);
      onPlaced(order);
    } catch (err) {
      if (err instanceof ApiRequestError && err.code === "HIGH_VALUE_CONFIRMATION_REQUIRED") {
        setNeedsHigh(true);
      }
      setPanelError(describeError(err));
    } finally {
      setPlacing(false);
    }
  }

  const empty = !cart || cart.empty;

  return (
    <aside className="flex h-full flex-col bg-paper">
      <div className="flex items-center gap-2 border-b-[1.5px] border-ink px-4 py-3">
        <div>
          <h2 className="font-display text-xl font-semibold leading-none">Order slip</h2>
          <p className="mt-1 text-xs text-ink-soft">
            {loading ? "Checking your cart…" : empty ? "Nothing on it yet" : `${itemCount} item${itemCount === 1 ? "" : "s"}`}
          </p>
        </div>
        <button
          type="button"
          onClick={onRefresh}
          className="btn-ghost btn-sm ml-auto"
          aria-label="Refresh cart"
          title="Refresh cart"
        >
          Refresh
        </button>
        {onClose ? (
          <button type="button" onClick={onClose} className="btn-ghost btn-sm lg:hidden" aria-label="Close cart">
            Close
          </button>
        ) : null}
      </div>

      <div className="scroll-slim min-h-0 flex-1 overflow-y-auto px-4 py-4">
        {error ? <p className="mb-3 rounded-md border border-chilli/30 bg-chilli/[0.06] px-3 py-2 text-sm text-chilli">{error}</p> : null}
        {panelError ? (
          <p className="mb-3 rounded-md border border-chilli/30 bg-chilli/[0.06] px-3 py-2 text-sm text-chilli" role="alert">
            {panelError}
          </p>
        ) : null}

        {empty ? (
          <div className="flex h-full min-h-[240px] flex-col items-center justify-center px-4 text-center">
            {lastOrder ? (
              <>
                <span className="chip-pista">Order placed</span>
                <p className="mt-3 max-w-full break-all px-1 font-display text-[15px] font-semibold">
                  {lastOrder.order_id}
                </p>
                <p className="mt-1 text-sm text-ink-soft">
                  {lastOrder.restaurant?.name ?? "Your order"} · {rupeesFromPaise(lastOrder.pricing.totalPaise)}
                </p>
                <Link href={`/orders/${lastOrder.order_id}`} className="btn-primary btn-sm mt-4">
                  Track this order
                </Link>
              </>
            ) : (
              <>
                <div className="mb-3 grid size-12 place-items-center rounded-full border-[1.5px] border-dashed border-ink/40 text-2xl" aria-hidden="true">
                  ✦
                </div>
                <p className="font-display text-xl font-semibold">Your slip is empty.</p>
                <p className="mt-1 max-w-[240px] text-sm text-ink-soft">
                  Ask Genie for a dish, or pick an idea from the start screen. Everything lands here before you confirm.
                </p>
              </>
            )}
          </div>
        ) : (
          <>
            {cart?.restaurant ? (
              <div className="mb-3 flex items-baseline gap-2">
                <p className="font-semibold">{cart.restaurant.name}</p>
                <p className="text-xs text-ink-soft">{cart.restaurant.cuisine}</p>
                {!cart.restaurant.is_open ? <span className="chip-chilli ml-auto">Closed</span> : null}
              </div>
            ) : null}

            <ul className="divide-y divide-ink/10 border-y border-ink/15">
              {cart?.items.map((item) => (
                <li key={item.dish_id} className="py-3">
                  <div className="flex items-start gap-2">
                    <VegMark type={item.veg_type} />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium leading-snug">{item.name}</p>
                      <p className="mt-0.5 text-xs text-ink-soft">
                        {rupeesFromPaise(item.price_paise)} each
                        {item.allergens.length > 0 ? ` · ${item.allergens.join(", ")}` : ""}
                      </p>
                    </div>
                    <p className="text-sm font-semibold tabular-nums">{rupeesFromPaise(item.line_total_paise)}</p>
                  </div>
                  <div className="mt-2 flex items-center gap-1.5 pl-5">
                    <button
                      type="button"
                      onClick={() => changeQty(item.dish_id, item.quantity - 1)}
                      disabled={busyDish === item.dish_id}
                      className="grid size-7 place-items-center rounded border-[1.5px] border-ink/30 text-sm font-semibold hover:border-ink hover:bg-ink/5 disabled:opacity-40"
                      aria-label={`Reduce ${item.name}`}
                    >
                      −
                    </button>
                    <span className="w-6 text-center text-sm font-semibold tabular-nums">{item.quantity}</span>
                    <button
                      type="button"
                      onClick={() => changeQty(item.dish_id, item.quantity + 1)}
                      disabled={busyDish === item.dish_id || item.quantity >= 20}
                      className="grid size-7 place-items-center rounded border-[1.5px] border-ink/30 text-sm font-semibold hover:border-ink hover:bg-ink/5 disabled:opacity-40"
                      aria-label={`Add another ${item.name}`}
                    >
                      +
                    </button>
                    <button
                      type="button"
                      onClick={() => changeQty(item.dish_id, 0)}
                      disabled={busyDish === item.dish_id}
                      className="ml-auto text-xs font-medium text-ink-soft underline-offset-2 hover:text-chilli hover:underline disabled:opacity-40"
                    >
                      Remove
                    </button>
                  </div>
                </li>
              ))}
            </ul>

            <dl className="mt-3 space-y-1 text-sm">
              <div className="flex justify-between">
                <dt className="text-ink-soft">Subtotal</dt>
                <dd className="tabular-nums">{rupeesFromPaise(cart!.pricing.subtotalPaise)}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-ink-soft">Tax (5%)</dt>
                <dd className="tabular-nums">{rupeesFromPaise(cart!.pricing.taxPaise)}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-ink-soft">Delivery</dt>
                <dd className="tabular-nums">
                  {cart!.pricing.deliveryFeePaise === 0 ? "Free" : rupeesFromPaise(cart!.pricing.deliveryFeePaise)}
                </dd>
              </div>
              <div className="flex justify-between border-t border-ink/20 pt-1.5 text-base font-semibold">
                <dt>Total</dt>
                <dd className="tabular-nums">{rupeesFromPaise(cart!.pricing.totalPaise)}</dd>
              </div>
            </dl>

            <div className="mt-2 flex flex-wrap gap-1.5">
              {cart?.eta_minutes ? <span className="chip">{cart.eta_minutes} min ETA</span> : null}
              {cart?.budget.over_budget ? (
                <span className="chip-chilli">Over budget by {rupeesFromPaise(cart.budget.over_budget_by_paise)}</span>
              ) : cart ? (
                <span className="chip-pista">Within budget</span>
              ) : null}
              {cart?.high_value.requires_confirmation ? <span className="chip-marigold">Above ₹2,000</span> : null}
            </div>

            {cart?.warnings.length ? (
              <ul className="mt-3 space-y-1 rounded-md border border-marigold/60 bg-marigold/10 px-3 py-2 text-xs text-ink">
                {cart.warnings.map((warning) => (
                  <li key={warning}>{warning}</li>
                ))}
              </ul>
            ) : null}
          </>
        )}
      </div>

      {!empty ? (
        <div className="border-t-[1.5px] border-ink bg-paper-deep/40 px-4 py-3">
          {preview ? (
            <div className="rounded-slip border-[1.5px] border-dashed border-ink/50 bg-paper p-3">
              <div className="flex items-baseline gap-2">
                <p className="font-display text-lg font-semibold">Ready to place</p>
                <span className="ml-auto text-sm font-semibold tabular-nums">{rupeesFromPaise(preview.pricing.totalPaise)}</span>
              </div>
              <p className="mt-0.5 text-xs text-ink-soft">
                {preview.restaurant.name} · {preview.eta_minutes} min · confirmation valid for{" "}
                {Math.max(1, Math.round(preview.expires_in_seconds / 60))} min
              </p>
              {preview.flags.requires_high_value_confirmation || needsHigh ? (
                <label className="mt-2 flex items-start gap-2 rounded border border-marigold/70 bg-marigold/10 px-2.5 py-2 text-xs">
                  <input
                    type="checkbox"
                    checked={confirmHigh}
                    onChange={(e) => setConfirmHigh(e.target.checked)}
                    className="mt-0.5 size-4 accent-[#14382c]"
                  />
                  <span>
                    I confirm this total of <strong>{rupeesFromPaise(preview.pricing.totalPaise)}</strong>, above ₹2,000.
                  </span>
                </label>
              ) : null}
              <div className="mt-2 flex flex-wrap gap-2">
                <button type="button" onClick={place} disabled={placing} className="btn-primary btn-sm flex-1">
                  {placing ? "Placing…" : "Place order"}
                </button>
                <button type="button" onClick={() => setPreview(null)} disabled={placing} className="btn-ghost btn-sm">
                  Back
                </button>
              </div>
              <p className="mt-1.5 text-[11px] leading-snug text-ink-soft">
                Allergens and diet are re-checked now. Placing uses this confirmation once.
              </p>
            </div>
          ) : (
            <button type="button" onClick={review} disabled={previewing || loading} className="btn-primary w-full">
              {previewing ? "Checking…" : "Review & confirm"}
            </button>
          )}
          <p className="mt-2 text-center text-[11px] leading-snug text-ink-soft">
            Guardrails run in code. Cart changes invalidate the confirmation.
          </p>
        </div>
      ) : null}
    </aside>
  );
}
