import type { PricingBreakdown } from "@/lib/db/schema";

export const TAX_RATE_BPS = 500; // 5% GST (basis points)
export const DEFAULT_DELIVERY_FEE_PAISE = 2000; // ₹20
export const FREE_DELIVERY_THRESHOLD_PAISE = 50000; // free delivery at/above ₹500
export const HIGH_VALUE_THRESHOLD_PAISE = 200000; // > ₹2,000 requires second confirmation

export function rupeesToPaise(rupees: number): number {
  return Math.round(rupees * 100);
}

export function paiseToRupees(paise: number): number {
  return paise / 100;
}

export function formatINR(paise: number): string {
  const rupees = paise / 100;
  const hasFraction = Math.round(paise) % 100 !== 0;
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    minimumFractionDigits: hasFraction ? 2 : 0,
    maximumFractionDigits: hasFraction ? 2 : 0,
  }).format(rupees);
}

export type PricedItem = { pricePaise: number; quantity: number };

export type PriceCartInput = {
  items: PricedItem[];
  /** Restaurant delivery fee in paise (defaults to ₹20). */
  deliveryFeePaise?: number;
  packagingFeePaise?: number;
  discountPaise?: number;
  /** Override for tests. */
  freeDeliveryThresholdPaise?: number;
};

/**
 * Single source of truth for order pricing.
 * subtotal = Σ price × qty
 * tax      = round(5% of subtotal)
 * delivery = restaurant delivery fee, waived at/above ₹500 subtotal
 * total    = subtotal + tax + delivery + packaging − discount
 */
export function priceCart(input: PriceCartInput): PricingBreakdown {
  const items = input.items ?? [];
  if (items.length === 0) {
    return {
      subtotalPaise: 0,
      taxPaise: 0,
      deliveryFeePaise: 0,
      packagingFeePaise: 0,
      discountPaise: 0,
      totalPaise: 0,
    };
  }
  const subtotalPaise = items.reduce((sum, it) => sum + it.pricePaise * it.quantity, 0);
  const taxPaise = Math.round((subtotalPaise * TAX_RATE_BPS) / 10000);
  const threshold = input.freeDeliveryThresholdPaise ?? FREE_DELIVERY_THRESHOLD_PAISE;
  const baseDelivery = input.deliveryFeePaise ?? DEFAULT_DELIVERY_FEE_PAISE;
  const deliveryFeePaise = subtotalPaise >= threshold ? 0 : baseDelivery;
  const packagingFeePaise = input.packagingFeePaise ?? 0;
  const discountPaise = Math.min(input.discountPaise ?? 0, subtotalPaise + taxPaise + deliveryFeePaise + packagingFeePaise);
  const totalPaise = subtotalPaise + taxPaise + deliveryFeePaise + packagingFeePaise - discountPaise;
  return {
    subtotalPaise,
    taxPaise,
    deliveryFeePaise,
    packagingFeePaise,
    discountPaise,
    totalPaise,
  };
}

export function requiresHighValueConfirmation(totalPaise: number): boolean {
  return totalPaise > HIGH_VALUE_THRESHOLD_PAISE;
}
