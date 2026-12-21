import type { OrderStatus } from "./types";
import { ORDER_STATUS_FLOW } from "./types";

export type SimOrderTiming = {
  status: string;
  placedAt: Date;
  etaMinutes: number;
};

export type TimelinePoint = { status: OrderStatus; at: Date };

function speed(): number {
  const v = Number(process.env.ORDER_SIM_SPEED ?? 1);
  return Number.isFinite(v) && v > 0 ? v : 1;
}

/** Offset in simulated seconds from placedAt for each status. */
export function statusOffsets(etaMinutes: number): Record<OrderStatus, number> {
  const etaSec = Math.max(60, etaMinutes * 60);
  const accepted = Math.min(30, etaSec * 0.05);
  const preparing = Math.min(120, etaSec * 0.2);
  const outForDelivery = Math.max(preparing, etaSec * 0.6);
  return {
    PLACED: 0,
    ACCEPTED: accepted,
    PREPARING: preparing,
    OUT_FOR_DELIVERY: outForDelivery,
    DELIVERED: etaSec,
    CANCELLED: 0,
  };
}

/**
 * Deterministic, monotonic order lifecycle driven by elapsed time.
 * ORDER_SIM_SPEED accelerates the simulator clock (default 1).
 */
export function simulateOrder(
  order: SimOrderTiming,
  now: Date = new Date(),
  opts: { speed?: number } = {},
): {
  status: OrderStatus;
  timeline: TimelinePoint[];
  /** Statuses reached since the stored status (in order), excluding stored one. */
  newlyReached: OrderStatus[];
} {
  const k = opts.speed ?? speed();
  const offsets = statusOffsets(order.etaMinutes);
  const placedMs = order.placedAt.getTime();
  const elapsedSimSec = Math.max(0, ((now.getTime() - placedMs) / 1000) * k);

  const timeline: TimelinePoint[] = ORDER_STATUS_FLOW.map((status) => ({
    status,
    at: new Date(placedMs + (offsets[status] * 1000) / k),
  }));

  if (order.status === "CANCELLED") {
    return { status: "CANCELLED", timeline, newlyReached: [] };
  }

  let computed: OrderStatus = "PLACED";
  for (const status of ORDER_STATUS_FLOW) {
    if (elapsedSimSec >= offsets[status]) computed = status;
  }

  const storedIdx = ORDER_STATUS_FLOW.indexOf(order.status as OrderStatus);
  const computedIdx = ORDER_STATUS_FLOW.indexOf(computed);
  // Monotonic: never move backwards even if clock skew or stored state is ahead.
  const finalIdx = Math.max(storedIdx, computedIdx);
  const status = ORDER_STATUS_FLOW[finalIdx] ?? "PLACED";
  const newlyReached =
    finalIdx > storedIdx && storedIdx >= 0 ? ORDER_STATUS_FLOW.slice(storedIdx + 1, finalIdx + 1) : [];

  return { status, timeline, newlyReached };
}

export function canCancelStatus(status: string): boolean {
  return status === "PLACED" || status === "ACCEPTED";
}
