import Link from "next/link";
import { Brand, Spark } from "./Brand";

export function AuthLayout({
  title,
  subtitle,
  children,
  footer,
}: {
  title: string;
  subtitle: string;
  children: React.ReactNode;
  footer: React.ReactNode;
}) {
  return (
    <div className="min-h-dvh bg-paper">
      <header className="border-b-[1.5px] border-ink">
        <div className="mx-auto flex w-full max-w-6xl items-center px-4 py-3 sm:px-6">
          <Brand />
          <Link href="/" className="nav-link ml-auto">
            Back home
          </Link>
        </div>
      </header>
      <div className="mx-auto grid w-full max-w-6xl gap-8 px-4 py-8 sm:px-6 lg:grid-cols-[1fr_420px] lg:gap-14 lg:py-14">
        <section className="hidden lg:block">
          <span className="chip-pista">Guardrails in code, not vibes</span>
          <h1 className="mt-4 max-w-lg font-display text-5xl font-semibold leading-[1.05] tracking-tight">
            Dinner wishes, granted.
          </h1>
          <p className="mt-4 max-w-md text-[16px] leading-relaxed text-ink-soft">
            Genie searches real kitchens, blocks your allergens before a dish reaches your cart, and asks twice before a
            high-value order. You keep the final yes.
          </p>
          <div className="ticket relative mt-10 max-w-sm -rotate-1 p-5">
            <div className="flex items-baseline gap-2 border-b border-dashed border-ink/40 pb-3">
              <span className="font-display text-lg font-semibold">Sample slip</span>
              <span className="ml-auto text-xs text-ink-soft">#twiggy-042</span>
            </div>
            <ul className="mt-3 space-y-2 text-sm">
              <li className="flex items-baseline gap-2">
                <span className="text-ink-soft">1×</span>
                <span>Paneer Tikka</span>
                <span className="ml-auto tabular-nums">₹245</span>
              </li>
              <li className="flex items-baseline gap-2">
                <span className="text-ink-soft">2×</span>
                <span>Butter Naan</span>
                <span className="ml-auto tabular-nums">₹120</span>
              </li>
              <li className="flex items-baseline gap-2">
                <span className="text-ink-soft">1×</span>
                <span>Masala Chai</span>
                <span className="ml-auto tabular-nums">₹40</span>
              </li>
            </ul>
            <div className="mt-3 border-t border-dashed border-ink/40 pt-3 text-sm">
              <div className="flex justify-between">
                <span className="text-ink-soft">Subtotal</span>
                <span className="tabular-nums">₹405</span>
              </div>
              <div className="flex justify-between">
                <span className="text-ink-soft">Tax + delivery</span>
                <span className="tabular-nums">₹40.25</span>
              </div>
              <div className="mt-1 flex justify-between text-base font-semibold">
                <span>Total</span>
                <span className="tabular-nums">₹445.25</span>
              </div>
            </div>
            <div className="mt-4 flex items-center gap-2">
              <span className="chip-pista">No peanuts</span>
              <span className="chip">Vegetarian</span>
              <span className="ml-auto -rotate-3 rounded border-[1.5px] border-chilli px-2 py-0.5 text-[10px] font-bold tracking-wider text-chilli">
                CONFIRMED
              </span>
            </div>
            <span className="absolute -left-2 top-1/3 size-4 rounded-full border border-ink/20 bg-paper" aria-hidden="true" />
            <span className="absolute -right-2 top-1/3 size-4 rounded-full border border-ink/20 bg-paper" aria-hidden="true" />
          </div>
          <p className="mt-6 flex items-center gap-2 text-sm text-ink-soft">
            <Spark className="size-3.5 text-marigold" /> Time, weather and your usuals shape the first ideas.
          </p>
        </section>

        <section className="slip h-fit p-5 sm:p-7">
          <span className="grid size-9 place-items-center rounded-full border-[1.5px] border-ink bg-marigold">
            <Spark className="size-4" />
          </span>
          <h2 className="mt-3 font-display text-3xl font-semibold tracking-tight">{title}</h2>
          <p className="mt-1 text-sm text-ink-soft">{subtitle}</p>
          <div className="mt-5">{children}</div>
          <div className="mt-5 border-t border-ink/15 pt-4 text-sm text-ink-soft">{footer}</div>
        </section>
      </div>
    </div>
  );
}
