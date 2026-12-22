"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { OrderDTO } from "@/lib/commerce/orders";
import { apiPost, describeError } from "@/lib/client/api";
import { ORDER_STATUS_LABEL, formatIstDateTime, orderStatusClass, rupeesFromPaise } from "@/lib/client/format";

const FLOW = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"] as const;

function remainingMinutes(order: OrderDTO): number | null {
  if (order.status === "DELIVERED" || order.status === "CANCELLED") return null;
  const placed = new Date(order.placed_at).getTime();
  const eta = placed + order.eta_minutes * 60_000;
  return Math.max(0, Math.ceil((eta - Date.now()) / 60_000));
}

export function OrderTracker({ initial, compact = false }: { initial: OrderDTO; compact?: boolean }) {
  const [order, setOrder] = useState<OrderDTO>(initial);
  const [cancelStep, setCancelStep] = useState<0 | 1>(0);
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [live, setLive] = useState(false);

  useEffect(() => {
    setOrder(initial);
  }, [initial]);

  useEffect(() => {
    if (order.status === "DELIVERED" || order.status === "CANCELLED") return;
    if (typeof window === "undefined" || !("EventSource" in window)) return;
    const es = new EventSource(`/api/orders/${encodeURIComponent(order.order_id)}/stream`);
    es.addEventListener("order", (event) => {
      try {
        setOrder(JSON.parse((event as MessageEvent).data) as OrderDTO);
        setLive(true);
      } catch {
        // ignore malformed event
      }
    });
    es.addEventListener("done", () => {
      setLive(false);
      es.close();
    });
    es.onerror = () => setLive(false);
    return () => {
      es.close();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order.order_id, order.status === "DELIVERED" || order.status === "CANCELLED"]);

  async function cancel() {
    if (cancelStep === 0) {
      setCancelStep(1);
      return;
    }
    setCancelling(true);
    setError(null);
    try {
      const updated = await apiPost<OrderDTO>(`/api/orders/${encodeURIComponent(order.order_id)}/cancel`, {
        confirm_cancel: true,
      });
      setOrder(updated);
      setCancelStep(0);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setCancelling(false);
    }
  }

  const cancelled = order.status === "CANCELLED";
  const currentIndex = FLOW.indexOf(order.status as (typeof FLOW)[number]);
  const remaining = remainingMinutes(order);

  if (compact) {
    return (
      <div className="slip-soft overflow-hidden">
        <div className="flex flex-wrap items-center gap-2 border-b border-ink/15 bg-paper-deep/50 px-3 py-2">
          <span className="min-w-0 break-all text-xs font-semibold text-ink-soft">Order {order.order_id}</span>
          <span className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${orderStatusClass(order.status)}`}>
            {ORDER_STATUS_LABEL[order.status] ?? order.status}
          </span>
          {live ? <span className="ml-auto text-[11px] text-ink-soft">live updates</span> : null}
        </div>
        <div className="px-3 py-2.5">
          <div className="flex items-center gap-1" aria-hidden="true">
            {FLOW.map((step, i) => {
              const done = currentIndex >= i && !cancelled;
              return (
                <span
                  key={step}
                  className={`h-1.5 flex-1 rounded-full ${done ? (i === currentIndex ? "bg-marigold" : "bg-ink") : "bg-ink/15"}`}
                />
              );
            })}
          </div>
          <div className="mt-2 flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm">
            <span className="font-semibold">
              {cancelled ? "Order cancelled" : ORDER_STATUS_LABEL[order.status] ?? order.status}
            </span>
            {remaining !== null ? <span className="text-ink-soft">about {remaining} min to go</span> : null}
            <span className="ml-auto text-ink-soft">{rupeesFromPaise(order.pricing.totalPaise)}</span>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Link href={`/orders/${order.order_id}`} className="btn-outline btn-sm">
              Track order
            </Link>
            {order.can_cancel ? (
              <button type="button" onClick={cancel} disabled={cancelling} className="btn-danger btn-sm">
                {cancelling ? "Cancelling…" : cancelStep === 1 ? "Yes, cancel it" : "Cancel order"}
              </button>
            ) : null}
            {cancelStep === 1 ? (
              <button type="button" onClick={() => setCancelStep(0)} className="btn-ghost btn-sm">
                Keep it
              </button>
            ) : null}
          </div>
          {error ? <p className="mt-1 text-xs text-chilli">{error}</p> : null}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <section className="slip p-5">
        <div className="flex flex-wrap items-start gap-3">
          <div>
            <p className="text-sm text-ink-soft">Order</p>
            <h1 className="break-all font-display text-2xl font-semibold tracking-tight">{order.order_id}</h1>
          </div>
          <span className={`ml-auto rounded-full border px-3 py-1 text-sm font-semibold ${orderStatusClass(order.status)}`}>
            {ORDER_STATUS_LABEL[order.status] ?? order.status}
          </span>
        </div>
        <p className="mt-2 text-sm text-ink-soft">
          {order.restaurant?.name ?? "Restaurant"} · placed {formatIstDateTime(order.placed_at)}
          {remaining !== null ? ` · about ${remaining} min to go` : ""}
        </p>
        {live ? <p className="mt-1 text-xs text-ink-soft">Live updates are on.</p> : null}
        {cancelled ? (
          <div className="mt-3 rounded-md border border-chilli/30 bg-chilli/[0.06] px-3 py-2 text-sm text-chilli">
            Cancelled{order.cancel_reason ? `: ${order.cancel_reason}` : "."}
          </div>
        ) : (
          <ol className="mt-5 space-y-0">
            {FLOW.map((step, i) => {
              const done = currentIndex >= i;
              const active = currentIndex === i;
              return (
                <li key={step} className="flex gap-3">
                  <div className="flex flex-col items-center">
                    <span
                      className={`grid size-6 shrink-0 place-items-center rounded-full border-[1.5px] text-[10px] font-bold ${
                        done ? (active ? "border-ink bg-marigold text-ink" : "border-ink bg-ink text-paper") : "border-ink/25 bg-paper text-ink-soft"
                      }`}
                    >
                      {done ? "✓" : i + 1}
                    </span>
                    {i < FLOW.length - 1 ? <span className={`my-1 w-[1.5px] flex-1 ${done ? "bg-ink/60" : "bg-ink/15"}`} style={{ minHeight: 22 }} /> : null}
                  </div>
                  <div className={`pb-4 ${active ? "text-ink" : done ? "text-ink" : "text-ink-soft"}`}>
                    <p className={`text-sm ${active ? "font-semibold" : ""}`}>{ORDER_STATUS_LABEL[step] ?? step}</p>
                    {order.status_timestamps[step] ? (
                      <p className="text-xs text-ink-soft">{formatIstDateTime(order.status_timestamps[step]!)}</p>
                    ) : active ? (
                      <p className="text-xs text-ink-soft">Happening now</p>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ol>
        )}
        {order.can_cancel ? (
          <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-ink/15 pt-4">
            <p className="text-xs text-ink-soft">{order.cancel_window_note}</p>
            <div className="ml-auto flex gap-2">
              {cancelStep === 1 ? (
                <button type="button" onClick={() => setCancelStep(0)} className="btn-ghost btn-sm">
                  Keep order
                </button>
              ) : null}
              <button type="button" onClick={cancel} disabled={cancelling} className="btn-danger btn-sm">
                {cancelling ? "Cancelling…" : cancelStep === 1 ? "Yes, cancel this order" : "Cancel order"}
              </button>
            </div>
          </div>
        ) : null}
        {error ? <p className="mt-2 text-sm text-chilli">{error}</p> : null}
      </section>

      <section className="slip p-5">
        <h2 className="font-display text-xl font-semibold">Your items</h2>
        <ul className="mt-3 divide-y divide-ink/10">
          {order.items.map((item) => (
            <li key={`${item.dish_id}-${item.member_label ?? ""}`} className="flex items-baseline gap-3 py-2">
              <span className="text-sm font-semibold tabular-nums">{item.quantity}×</span>
              <div className="min-w-0">
                <p className="text-sm font-medium">{item.name}</p>
                <p className="text-xs text-ink-soft">
                  {item.veg_type === "nonveg" ? "Non-veg" : item.veg_type === "egg" ? "Contains egg" : "Veg"}
                  {item.member_label ? ` · for ${item.member_label}` : ""}
                  {item.allergens.length > 0 ? ` · ${item.allergens.join(", ")}` : ""}
                </p>
              </div>
              <span className="ml-auto text-sm tabular-nums text-ink-soft">{rupeesFromPaise(item.line_total_paise)}</span>
            </li>
          ))}
        </ul>
        <dl className="mt-3 space-y-1 border-t border-ink/15 pt-3 text-sm">
          <div className="flex justify-between">
            <dt className="text-ink-soft">Subtotal</dt>
            <dd className="tabular-nums">{rupeesFromPaise(order.pricing.subtotalPaise)}</dd>
          </div>
          <div className="flex justify-between">
            <dt className="text-ink-soft">Tax (5%)</dt>
            <dd className="tabular-nums">{rupeesFromPaise(order.pricing.taxPaise)}</dd>
          </div>
          <div className="flex justify-between">
            <dt className="text-ink-soft">Delivery</dt>
            <dd className="tabular-nums">
              {order.pricing.deliveryFeePaise === 0 ? "Free" : rupeesFromPaise(order.pricing.deliveryFeePaise)}
            </dd>
          </div>
          <div className="flex justify-between border-t border-ink/15 pt-1.5 text-base font-semibold">
            <dt>Total</dt>
            <dd className="tabular-nums">{rupeesFromPaise(order.pricing.totalPaise)}</dd>
          </div>
        </dl>
        <div className="mt-4 flex flex-wrap gap-2">
          <Link href="/orders" className="btn-outline btn-sm">
            All orders
          </Link>
          <Link href="/chat" className="btn-primary btn-sm">
            Back to Genie
          </Link>
        </div>
      </section>
    </div>
  );
}
