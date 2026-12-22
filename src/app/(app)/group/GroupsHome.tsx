"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import type { GroupView } from "@/lib/commerce/groups";
import type { SearchResponse } from "@/lib/commerce/catalog";
import { apiFetch, apiPost, describeError } from "@/lib/client/api";
import { formatIstDateTime, rupeesFromPaise } from "@/lib/client/format";

const STATUS_CHIP: Record<string, string> = {
  OPEN: "chip-pista",
  LOCKED: "chip-marigold",
  ORDERED: "chip",
  CANCELLED: "chip-chilli",
};

function statusLabel(status: string): string {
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

export function GroupsHome({ initialGroups }: { initialGroups: GroupView[] }) {
  const router = useRouter();
  const [restaurants, setRestaurants] = useState<SearchResponse["results"]>([]);
  const [restaurantId, setRestaurantId] = useState("");
  const [restaurantError, setRestaurantError] = useState<string | null>(null);
  const [joinCode, setJoinCode] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);

  useEffect(() => {
    apiFetch<SearchResponse>("/api/restaurants?limit=10&sort=rating")
      .then((res) => setRestaurants(res.results))
      .catch((err) => setRestaurantError(describeError(err)));
  }, []);

  async function createGroup() {
    setBusy("create");
    setError(null);
    try {
      const view = await apiPost<GroupView & { share_path: string }>("/api/group", {
        ...(restaurantId ? { restaurant_id: restaurantId } : {}),
      });
      router.push(`/group/${encodeURIComponent(view.share_code)}`);
    } catch (err) {
      setError(describeError(err));
      setBusy(null);
    }
  }

  function joinGroup(event: React.FormEvent) {
    event.preventDefault();
    const code = joinCode.trim();
    if (!code) return;
    router.push(`/group/${encodeURIComponent(code)}`);
  }

  async function copyLink(code: string) {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/group/${code}`);
      setCopiedCode(code);
      window.setTimeout(() => setCopiedCode((c) => (c === code ? null : c)), 1600);
    } catch {
      // clipboard blocked; user can copy the URL manually
    }
  }

  const grouped = (status: string) => initialGroups.filter((g) => g.status === status);

  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-7 sm:px-6">
      <p className="text-sm text-ink-soft">One slip, many plates</p>
      <h1 className="font-display text-4xl font-semibold tracking-tight">Group orders</h1>
      <p className="mt-1 max-w-2xl text-sm leading-relaxed text-ink-soft">
        Start a shared order, send the link, and everyone adds dishes under their own name. Each person&apos;s diet,
        allergies and budget are checked in code. The host locks the slip and places one order.
      </p>

      {error ? (
        <p className="mt-4 rounded-md border border-chilli/35 bg-chilli/[0.06] px-3 py-2 text-sm text-chilli" role="alert">
          {error}
        </p>
      ) : null}

      <div className="mt-6 grid gap-5 md:grid-cols-2">
        <section className="slip p-5">
          <span className="chip-marigold">Host</span>
          <h2 className="mt-2 font-display text-2xl font-semibold">Start a group order</h2>
          <p className="mt-1 text-sm text-ink-soft">
            Pick a restaurant now, or leave it open and choose once everyone has joined.
          </p>
          <label className="field-label mt-4" htmlFor="group-restaurant">
            Restaurant
          </label>
          <select
            id="group-restaurant"
            value={restaurantId}
            onChange={(e) => setRestaurantId(e.target.value)}
            className="field"
          >
            <option value="">Decide later (open group)</option>
            {restaurants.map((r) => (
              <option key={r.restaurant_id} value={r.restaurant_id}>
                {r.name} · {r.cuisine} · ★ {r.rating}
              </option>
            ))}
          </select>
          {restaurantError ? <p className="mt-1 text-xs text-chilli">{restaurantError}</p> : null}
          <button type="button" onClick={() => void createGroup()} disabled={busy === "create"} className="btn-primary mt-4">
            {busy === "create" ? "Opening the table…" : "Start group order"}
          </button>
          <p className="mt-2 text-[11px] leading-relaxed text-ink-soft">
            You&apos;ll get a share link. Groups stay open for about 2 hours and allow up to 12 people.
          </p>
        </section>

        <section className="slip-soft p-5">
          <span className="chip">Guest</span>
          <h2 className="mt-2 font-display text-2xl font-semibold">Join with a link or code</h2>
          <p className="mt-1 text-sm text-ink-soft">
            Open the link a host sent you, or paste the share code from the link here.
          </p>
          <form onSubmit={joinGroup} className="mt-4 flex flex-col gap-2 sm:flex-row">
            <label className="sr-only" htmlFor="join-code">
              Share code
            </label>
            <input
              id="join-code"
              value={joinCode}
              onChange={(e) => setJoinCode(e.target.value)}
              className="field flex-1"
              placeholder="Share code"
              autoComplete="off"
              spellCheck={false}
            />
            <button type="submit" disabled={!joinCode.trim()} className="btn-outline shrink-0">
              Open group
            </button>
          </form>
          <p className="mt-2 text-[11px] leading-relaxed text-ink-soft">
            Codes are case-sensitive. Joining is open while the host is still collecting items.
          </p>
        </section>
      </div>

      <section className="mt-9">
        <div className="flex items-baseline gap-2">
          <h2 className="font-display text-2xl font-semibold">Your group orders</h2>
          <span className="text-xs text-ink-soft">{initialGroups.length} total</span>
        </div>
        {initialGroups.length === 0 ? (
          <div className="slip-soft mt-3 px-5 py-8 text-center text-sm text-ink-soft">
            Nothing yet. Start one above, or open a link a friend shared with you.
          </div>
        ) : (
          <div className="mt-3 space-y-6">
            {(["OPEN", "LOCKED", "ORDERED", "CANCELLED"] as const).map((status) => {
              const list = grouped(status);
              if (list.length === 0) return null;
              return (
                <div key={status}>
                  <h3 className="text-xs font-semibold text-ink-soft">{statusLabel(status)}</h3>
                  <ul className="mt-2 grid gap-3 sm:grid-cols-2">
                    {list.map((g) => {
                      const itemCount = g.items.reduce((sum, i) => sum + i.quantity, 0);
                      return (
                        <li key={g.group_id} className="slip flex flex-col p-4">
                          <div className="flex flex-wrap items-center gap-2">
                            <p className="font-semibold">{g.restaurant?.name ?? "Restaurant not picked yet"}</p>
                            <span className={`${STATUS_CHIP[g.status] ?? "chip"} ml-auto`}>{statusLabel(g.status)}</span>
                          </div>
                          <p className="mt-1 text-sm text-ink-soft">
                            {g.members.length} member{g.members.length === 1 ? "" : "s"} · {itemCount} item
                            {itemCount === 1 ? "" : "s"}
                            {g.pricing && itemCount > 0 ? ` · ${rupeesFromPaise(g.pricing.totalPaise)}` : ""}
                          </p>
                          <p className="mt-0.5 text-xs text-ink-soft">
                            {g.viewer.is_host ? "You're hosting" : "You're a member"} · started{" "}
                            {formatIstDateTime(g.created_at)}
                          </p>
                          <div className="mt-3 flex flex-wrap gap-2">
                            <Link href={`/group/${encodeURIComponent(g.share_code)}`} className="btn-primary btn-sm">
                              {g.status === "ORDERED" ? "View" : "Open group"}
                            </Link>
                            {g.order_id ? (
                              <Link href={`/orders/${g.order_id}`} className="btn-outline btn-sm">
                                Track order
                              </Link>
                            ) : null}
                            <button type="button" onClick={() => void copyLink(g.share_code)} className="btn-ghost btn-sm">
                              {copiedCode === g.share_code ? "Link copied" : "Copy link"}
                            </button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
