const INR_PLAIN = new Intl.NumberFormat("en-IN", {
  minimumFractionDigits: 0,
  maximumFractionDigits: 2,
});

/** Format paise or rupees into a compact ₹ string. */
export function rupees(value: number, opts: { paise?: boolean } = {}): string {
  const amount = opts.paise ? value / 100 : value;
  return `₹${INR_PLAIN.format(Math.round(amount * 100) / 100)}`;
}

export function rupeesFromPaise(paise: number): string {
  return rupees(paise, { paise: true });
}

export function formatIstDateTime(value: string | Date): string {
  const d = typeof value === "string" ? new Date(value) : value;
  return new Intl.DateTimeFormat("en-IN", {
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
    timeZone: "Asia/Kolkata",
  }).format(d);
}

export function formatIstTime(value: string | Date): string {
  const d = typeof value === "string" ? new Date(value) : value;
  return new Intl.DateTimeFormat("en-IN", {
    hour: "numeric",
    minute: "2-digit",
    timeZone: "Asia/Kolkata",
  }).format(d);
}

export function bucketLabel(bucket: string): string {
  switch (bucket) {
    case "breakfast":
      return "Breakfast";
    case "lunch":
      return "Lunch";
    case "snacks":
    case "evening_snacks":
      return "Evening snacks";
    case "dinner":
      return "Dinner";
    case "late_night":
      return "Late night";
    default:
      return bucket.replace(/_/g, " ");
  }
}

export const ORDER_STATUS_LABEL: Record<string, string> = {
  PLACED: "Placed",
  ACCEPTED: "Accepted",
  PREPARING: "Preparing",
  OUT_FOR_DELIVERY: "Out for delivery",
  DELIVERED: "Delivered",
  CANCELLED: "Cancelled",
};

export function orderStatusClass(status: string): string {
  switch (status) {
    case "DELIVERED":
      return "border-ink/25 bg-pista text-ink";
    case "CANCELLED":
      return "border-chilli/40 bg-chilli/10 text-chilli";
    case "OUT_FOR_DELIVERY":
      return "border-marigold bg-marigold/25 text-ink";
    case "PREPARING":
      return "border-sky/40 bg-sky/10 text-sky";
    case "ACCEPTED":
      return "border-ink/25 bg-paper-deep text-ink";
    default:
      return "border-ink/25 bg-paper text-ink";
  }
}

export const DIET_LABEL: Record<string, string> = {
  veg: "Vegetarian",
  jain: "Jain",
  nonveg: "Non-vegetarian",
};

export const ALLERGEN_OPTIONS = [
  { value: "peanut", label: "Peanuts" },
  { value: "dairy", label: "Dairy" },
  { value: "gluten", label: "Gluten" },
  { value: "egg", label: "Egg" },
  { value: "soy", label: "Soy" },
  { value: "tree_nut", label: "Tree nuts" },
  { value: "shellfish", label: "Shellfish" },
  { value: "fish", label: "Fish" },
  { value: "sesame", label: "Sesame" },
] as const;

export const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"] as const;

export function allergenLabel(value: string): string {
  return ALLERGEN_OPTIONS.find((a) => a.value === value)?.label ?? value.replace(/_/g, " ");
}

export function timeAgo(value: string | Date): string {
  const d = typeof value === "string" ? new Date(value) : value;
  const seconds = Math.max(0, Math.round((Date.now() - d.getTime()) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return formatIstDateTime(d);
}

export function initials(name: string | null | undefined): string {
  const parts = (name ?? "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  return (parts[0]![0]! + (parts.length > 1 ? parts[parts.length - 1]![0]! : "")).toUpperCase();
}
