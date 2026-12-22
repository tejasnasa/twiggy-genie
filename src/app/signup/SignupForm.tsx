"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { apiPost, describeError } from "@/lib/client/api";
import { ALLERGEN_OPTIONS, CITIES } from "@/lib/client/format";

const DIETS = [
  { value: "veg", label: "Vegetarian", note: "No meat, fish or egg" },
  { value: "jain", label: "Jain", note: "Vegetarian, no root vegetables" },
  { value: "nonveg", label: "Non-vegetarian", note: "Everything on the table" },
] as const;

export function SignupForm({ next }: { next: string }) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [city, setCity] = useState<string>("Bengaluru");
  const [diet, setDiet] = useState<string>("nonveg");
  const [allergens, setAllergens] = useState<string[]>([]);
  const [budget, setBudget] = useState("500");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function toggleAllergen(value: string) {
    setAllergens((prev) => (prev.includes(value) ? prev.filter((a) => a !== value) : [...prev, value]));
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await apiPost("/api/auth/signup", {
        name,
        email,
        password,
        city,
        diet,
        allergens,
        budget: Number(budget),
      });
      router.push(next);
      router.refresh();
    } catch (err) {
      setError(describeError(err));
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      {error ? (
        <p className="rounded-md border border-chilli/35 bg-chilli/[0.06] px-3 py-2 text-sm text-chilli" role="alert">
          {error}
        </p>
      ) : null}
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className="field-label" htmlFor="name">
            Name
          </label>
          <input
            id="name"
            autoComplete="name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="field"
            placeholder="Asha"
          />
        </div>
        <div>
          <label className="field-label" htmlFor="city">
            City
          </label>
          <select id="city" value={city} onChange={(e) => setCity(e.target.value)} className="field">
            {CITIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </div>
      </div>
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
          autoComplete="new-password"
          required
          minLength={8}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          className="field"
          placeholder="At least 8 characters"
        />
      </div>

      <fieldset>
        <legend className="field-label">Diet</legend>
        <div className="grid gap-2 sm:grid-cols-3">
          {DIETS.map((option) => {
            const active = diet === option.value;
            return (
              <label
                key={option.value}
                className={`cursor-pointer rounded-md border-[1.5px] px-2.5 py-2 text-xs transition-colors ${
                  active ? "border-ink bg-marigold/25" : "border-ink/25 bg-white/40 hover:border-ink/50"
                }`}
              >
                <input
                  type="radio"
                  name="diet"
                  value={option.value}
                  checked={active}
                  onChange={() => setDiet(option.value)}
                  className="sr-only"
                />
                <span className="block text-sm font-semibold">{option.label}</span>
                <span className="mt-0.5 block leading-snug text-ink-soft">{option.note}</span>
              </label>
            );
          })}
        </div>
      </fieldset>

      <fieldset>
        <legend className="field-label">Allergies to block</legend>
        <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 sm:grid-cols-3">
          {ALLERGEN_OPTIONS.map((option) => (
            <label key={option.value} className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={allergens.includes(option.value)}
                onChange={() => toggleAllergen(option.value)}
                className="size-4 accent-[#14382c]"
              />
              {option.label}
            </label>
          ))}
        </div>
        <p className="mt-1 text-[11px] text-ink-soft">These are enforced in code on every add-to-cart, preview and order.</p>
      </fieldset>

      <div>
        <label className="field-label" htmlFor="budget">
          Typical budget per order (₹)
        </label>
        <input
          id="budget"
          type="number"
          min={50}
          step={50}
          required
          value={budget}
          onChange={(e) => setBudget(e.target.value)}
          className="field"
        />
      </div>

      <button type="submit" disabled={busy} className="btn-primary w-full">
        {busy ? "Creating your table…" : "Create account"}
      </button>
    </form>
  );
}
