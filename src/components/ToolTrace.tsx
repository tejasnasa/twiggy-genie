import type { ChatToolPart } from "@/lib/client/stream";

const TOOL_LABEL: Record<string, string> = {
  search_restaurants: "Search restaurants",
  get_menu: "Read menu",
  add_to_cart: "Add to cart",
  view_cart: "View cart",
  update_cart_item: "Update cart",
  remove_from_cart: "Remove from cart",
  clear_cart: "Clear cart",
  preview_order: "Preview order",
  place_order: "Place order",
  track_order: "Track order",
  cancel_order: "Cancel order",
  get_suggestions: "Food ideas",
  get_order_history: "Order history",
  create_group_order: "Create group order",
  get_group_order: "Group order",
  list_groups: "Group orders",
};

function shortValue(value: unknown): string {
  if (typeof value === "string") return value.length > 42 ? `${value.slice(0, 42)}…` : value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return `${value.length} item${value.length === 1 ? "" : "s"}`;
  if (value && typeof value === "object") return "object";
  return "—";
}

function inputSummary(input: unknown): string | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const entries = Object.entries(input as Record<string, unknown>).filter(([, v]) => v !== undefined && v !== null && v !== "");
  if (entries.length === 0) return null;
  return entries
    .slice(0, 3)
    .map(([k, v]) => `${k.replace(/_/g, " ")} ${shortValue(v)}`)
    .join(" · ");
}

function summary(part: ChatToolPart): string {
  if (part.state === "input-streaming" || part.state === "input-available") return "Working on it…";
  if (part.state === "output-error") return part.errorText ?? "The tool call failed.";
  const out = part.output as Record<string, unknown> | undefined;
  if (!out || typeof out !== "object") return "Done";
  const error = out.error as { message?: string } | undefined;
  if (out.ok === false) return error?.message ?? "The request was blocked.";
  const pricing = out.pricing as { total?: number } | undefined;
  switch (part.toolName) {
    case "search_restaurants": {
      const results = Array.isArray(out.results) ? out.results : [];
      return results.length === 0 ? "No matches" : `${results.length} place${results.length === 1 ? "" : "s"} found`;
    }
    case "get_menu": {
      const dishes = Array.isArray(out.dishes) ? out.dishes : [];
      return `${dishes.length} dish${dishes.length === 1 ? "" : "es"} on the menu`;
    }
    case "view_cart":
    case "add_to_cart":
    case "update_cart_item":
    case "remove_from_cart":
    case "clear_cart": {
      const count = typeof out.item_count === "number" ? out.item_count : null;
      if (out.empty === true) return "Cart is empty";
      return `${count ?? 0} item${count === 1 ? "" : "s"}${pricing?.total !== undefined ? ` · ₹${pricing.total}` : ""}`;
    }
    case "preview_order":
      return `Total ₹${pricing?.total ?? "?"} · confirmation ready`;
    case "place_order":
    case "track_order":
    case "cancel_order": {
      const status = typeof out.status === "string" ? out.status.replace(/_/g, " ").toLowerCase() : "updated";
      const id = typeof out.order_id === "string" ? out.order_id : null;
      return `${status}${id ? ` · ${id}` : ""}`;
    }
    case "get_suggestions": {
      const cards = Array.isArray(out.cards) ? out.cards : [];
      return `${cards.length} idea${cards.length === 1 ? "" : "s"} for right now`;
    }
    case "get_order_history": {
      const orders = Array.isArray(out.orders) ? out.orders : [];
      return `${orders.length} past order${orders.length === 1 ? "" : "s"}`;
    }
    default:
      return "Done";
  }
}

function duration(part: ChatToolPart): string | null {
  if (part.state === "input-streaming" || part.state === "input-available") return null;
  if (typeof part.durationMs !== "number") return null;
  return part.durationMs < 1000 ? `${part.durationMs} ms` : `${(part.durationMs / 1000).toFixed(1)} s`;
}

function StateMark({ state }: { state: ChatToolPart["state"] }) {
  if (state === "input-streaming" || state === "input-available") {
    return <span className="size-3.5 shrink-0 animate-spin rounded-full border-[1.5px] border-ink/25 border-t-ink" aria-label="Running" />;
  }
  if (state === "output-error") {
    return (
      <span className="grid size-4 shrink-0 place-items-center rounded-full bg-chilli text-[10px] font-bold text-paper" aria-label="Failed">
        !
      </span>
    );
  }
  return (
    <span className="grid size-4 shrink-0 place-items-center rounded-full bg-ink text-paper" aria-label="Done">
      <svg viewBox="0 0 12 12" className="size-2.5" fill="none" aria-hidden="true">
        <path d="m2.5 6.2 2.2 2.2 4.8-4.8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </span>
  );
}

export function ToolTrace({ part }: { part: ChatToolPart }) {
  const failed = part.state === "output-error" || (part.output as { ok?: boolean } | undefined)?.ok === false;
  const running = part.state === "input-streaming" || part.state === "input-available";
  const args = inputSummary(part.input);
  const dur = duration(part);
  const raw = JSON.stringify({ input: part.input, output: part.output, errorText: part.errorText }, null, 2) ?? "{}";
  const preview = raw.length > 7000 ? `${raw.slice(0, 7000)}\n… truncated` : raw;

  return (
    <article
      className={`rounded-slip border-[1.5px] px-3 py-2.5 text-sm ${
        failed ? "border-chilli/45 bg-chilli/[0.06]" : running ? "border-marigold/70 bg-marigold/[0.07]" : "border-ink/20 bg-paper-deep/45"
      }`}
    >
      <div className="flex items-center gap-2">
        <StateMark state={part.state} />
        <span className="font-semibold">{TOOL_LABEL[part.toolName] ?? part.toolName.replace(/_/g, " ")}</span>
        <span className="ml-auto text-[11px] tabular-nums text-ink-soft">{dur ?? (running ? "live" : "")}</span>
      </div>
      <p className={`mt-1 text-[13px] leading-snug ${failed ? "text-chilli" : "text-ink-soft"}`}>{summary(part)}</p>
      {args ? <p className="mt-0.5 truncate text-[12px] text-ink-soft/80">{args}</p> : null}
      <details className="mt-1.5 text-[12px] text-ink-soft">
        <summary className="cursor-pointer select-none font-medium text-ink-soft hover:text-ink">Details</summary>
        <pre className="mt-1.5 max-h-56 overflow-auto whitespace-pre-wrap break-words rounded border border-ink/10 bg-ink/[0.04] p-2 text-[11px] leading-snug">
          {preview}
        </pre>
      </details>
    </article>
  );
}
