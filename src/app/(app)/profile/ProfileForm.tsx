"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { apiPatch, describeError } from "@/lib/client/api";
import { ALLERGEN_OPTIONS, CITIES } from "@/lib/client/format";

const DIETS = [
  { value: "veg", label: "Vegetarian", note: "No meat, fish or egg" },
  { value: "jain", label: "Jain", note: "Vegetarian, no root vegetables" },
  { value: "nonveg", label: "Non-vegetarian", note: "Everything" },
] as const;

export function ProfileForm({
  initial,
}: {
  initial: { diet: string; allergens: string[]; city: string; budget: number };
}) {
  const router = useRouter();
  const [diet, setDiet] = useState(initial.diet);
  const [allergens, setAllergens] = useState<string[]>(initial.allergens);
  const [city, setCity] = useState(initial.city);
  const [budget, setBudget] = useState(String(initial.budget));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  function toggleAllergen(value: string) {
    setAllergens((prev) => (prev.includes(value) ? prev.filter((a) => a !== value) : [...prev, value]));
    setSaved(false);
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      await apiPatch("/api/profile", {
        diet,
        allergens,
        city,
        budget: Number(budget),
      });
      setSaved(true);
      router.refresh();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="mt-4 space-y-4">
      {error ? (
        <p className="rounded-md border border-chilli/35 bg-chilli/[0.06] px-3 py-2 text-sm text-chilli" role="alert">
          {error}
        </p>
      ) : null}
      {saved ? (
        <p className="rounded-md border border-ink/25 bg-pista px-3 py-2 text-sm text-ink" role="status">
          Saved. Genie will use this from your next message.
        </p>
      ) : null}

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
                  onChange={() => {
                    setDiet(option.value);
                    setSaved(false);
                  }}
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
      </fieldset>

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className="field-label" htmlFor="profile-city">
            City
          </label>
          <select
            id="profile-city"
            value={city}
            onChange={(e) => {
              setCity(e.target.value);
              setSaved(false);
            }}
            className="field"
          >
            {CITIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="field-label" htmlFor="profile-budget">
            Budget per order (₹)
          </label>
          <input
            id="profile-budget"
            type="number"
            min={50}
            step={50}
            required
            value={budget}
            onChange={(e) => {
              setBudget(e.target.value);
              setSaved(false);
            }}
            className="field"
          />
        </div>
      </div>

      <button type="submit" disabled={busy} className="btn-primary">
        {busy ? "Saving…" : "Save profile"}
      </button>
    </form>
  );
}
