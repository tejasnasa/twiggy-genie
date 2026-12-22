"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { apiPost, describeError } from "@/lib/client/api";

export function LoginForm({ next }: { next: string }) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await apiPost("/api/auth/login", { email, password });
      router.push(next);
      router.refresh();
    } catch (err) {
      setError(describeError(err));
      setBusy(false);
    }
  }

  function fillDemo() {
    setEmail("demo@twiggy.test");
    setPassword("demo1234");
    setError(null);
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      {error ? (
        <p className="rounded-md border border-chilli/35 bg-chilli/[0.06] px-3 py-2 text-sm text-chilli" role="alert">
          {error}
        </p>
      ) : null}
      <div>
        <label className="field-label" htmlFor="email">
          Email
        </label>
        <input
          id="email"
          type="email"
          autoComplete="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          className="field"
          placeholder="you@example.com"
        />
      </div>
      <div>
        <label className="field-label" htmlFor="password">
          Password
        </label>
        <input
          id="password"
          type="password"
          autoComplete="current-password"
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          className="field"
          placeholder="Your password"
        />
      </div>
      <button type="submit" disabled={busy} className="btn-primary w-full">
        {busy ? "Logging in…" : "Log in"}
      </button>
      <button type="button" onClick={fillDemo} className="btn-outline w-full" disabled={busy}>
        Use demo login
      </button>
      <p className="text-xs leading-relaxed text-ink-soft">
        Demo account: <span className="font-medium text-ink">demo@twiggy.test</span> /{" "}
        <span className="font-medium text-ink">demo1234</span>. It has past orders and a usual.
      </p>
    </form>
  );
}
