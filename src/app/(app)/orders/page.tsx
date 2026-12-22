import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getWebSession } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { listOrderSummaries } from "@/lib/commerce/orders";
import { ORDER_STATUS_LABEL, formatIstDateTime, orderStatusClass, rupeesFromPaise } from "@/lib/client/format";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Orders" };

export default async function OrdersPage() {
  const session = await getWebSession();
  if (!session) redirect("/login?next=/orders");
  const { db } = await getDb();
  const orders = await listOrderSummaries(db, session.userId, 25);

  return (
    <div className="mx-auto w-full max-w-4xl px-4 py-7 sm:px-6">
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <p className="text-sm text-ink-soft">Kitchen ledger</p>
          <h1 className="font-display text-4xl font-semibold tracking-tight">Your orders</h1>
        </div>
        <Link href="/chat" className="btn-marigold ml-auto">
          Order something
        </Link>
      </div>

      {orders.length === 0 ? (
        <div className="slip mt-6 flex flex-col items-center px-6 py-14 text-center">
          <span className="grid size-12 place-items-center rounded-full border-[1.5px] border-dashed border-ink/40 text-2xl" aria-hidden="true">
            ✦
          </span>
          <h2 className="mt-3 font-display text-2xl font-semibold">No orders yet</h2>
          <p className="mt-1 max-w-sm text-sm text-ink-soft">
            Ask Genie for a dish, or connect your own assistant to the MCP endpoint. Every order lands here with a live
            tracker.
          </p>
          <Link href="/chat" className="btn-primary mt-4">
            Open Genie
          </Link>
        </div>
      ) : (
        <ul className="mt-6 space-y-3">
          {orders.map((order) => (
            <li key={order.order_id}>
              <Link
                href={`/orders/${order.order_id}`}
                className="slip group flex flex-wrap items-center gap-3 p-4 transition-transform hover:-translate-y-0.5"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="font-display text-xl font-semibold leading-none">{order.restaurant?.name ?? "Order"}</p>
                    <span className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${orderStatusClass(order.status)}`}>
                      {ORDER_STATUS_LABEL[order.status] ?? order.status}
                    </span>
                  </div>
                  <p className="mt-1.5 break-all text-sm text-ink-soft">
                    {formatIstDateTime(order.placed_at)} · {order.eta_minutes} min ETA · {order.order_id}
                  </p>
                </div>
                <div className="ml-auto text-right">
                  <p className="font-semibold tabular-nums">{rupeesFromPaise(order.total_paise)}</p>
                  <p className="text-xs text-ink-soft group-hover:text-ink">
                    {order.can_cancel ? "Cancel window open" : order.status === "CANCELLED" ? "Cancelled" : "View tracker"}
                  </p>
                </div>
                <span className="text-ink-soft transition-transform group-hover:translate-x-0.5" aria-hidden="true">
                  →
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
