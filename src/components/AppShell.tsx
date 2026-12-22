"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { Brand } from "./Brand";
import { apiPost, describeError } from "@/lib/client/api";

type AppShellUser = {
  name: string | null;
  email: string | null;
};

const NAV = [
  { href: "/chat", label: "Genie" },
  { href: "/orders", label: "Orders" },
  { href: "/group", label: "Groups" },
  { href: "/profile", label: "Profile" },
];

export function AppShell({ user, children }: { user: AppShellUser; children: React.ReactNode }) {
  const pathname = usePathname();
  const [loggingOut, setLoggingOut] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isActive = (href: string) => pathname === href || pathname.startsWith(`${href}/`);

  async function logout() {
    setLoggingOut(true);
    setError(null);
    try {
      await apiPost("/api/auth/logout");
      window.location.href = "/";
    } catch (err) {
      setError(describeError(err));
      setLoggingOut(false);
    }
  }

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="sticky top-0 z-30 border-b-[1.5px] border-ink bg-paper/95 backdrop-blur">
        <div className="mx-auto flex w-full max-w-6xl items-center gap-4 px-4 py-3 sm:px-6">
          <Brand />
          <nav className="ml-auto hidden items-center gap-1 sm:flex" aria-label="Main">
            {NAV.map((item) => (
              <Link key={item.href} href={item.href} className={`nav-link ${isActive(item.href) ? "nav-link-active" : ""}`}>
                {item.label}
              </Link>
            ))}
          </nav>
          <div className="ml-auto flex items-center gap-2 sm:ml-3">
            <span className="hidden max-w-[150px] truncate text-sm text-ink-soft md:block" title={user.email ?? undefined}>
              {user.name ?? user.email}
            </span>
            <button type="button" onClick={logout} disabled={loggingOut} className="btn-outline btn-sm">
              {loggingOut ? "Logging out…" : "Log out"}
            </button>
          </div>
        </div>
        <nav className="flex gap-1 overflow-x-auto border-t border-ink/15 px-3 py-1.5 sm:hidden" aria-label="Main mobile">
          {NAV.map((item) => (
            <Link key={item.href} href={item.href} className={`nav-link whitespace-nowrap ${isActive(item.href) ? "nav-link-active" : ""}`}>
              {item.label}
            </Link>
          ))}
        </nav>
        {error ? (
          <div className="mx-auto w-full max-w-6xl px-4 pb-2 text-sm text-chilli sm:px-6" role="alert">
            {error}
          </div>
        ) : null}
      </header>
      <main className="flex-1">{children}</main>
    </div>
  );
}
