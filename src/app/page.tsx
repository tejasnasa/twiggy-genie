import Link from "next/link";
import { getWebSession } from "@/lib/auth/session";
import { Brand, Spark } from "@/components/Brand";

export const dynamic = "force-dynamic";

const TOOLS = [
  "search_restaurants",
  "get_menu",
  "add_to_cart",
  "view_cart",
  "preview_order",
  "place_order",
  "track_order",
  "cancel_order",
];

const GUARDRAILS = [
  {
    title: "Allergens and diet, blocked in code",
    body: "Every add-to-cart, preview and placement re-checks the dish against your profile. The model can ask for a peanut dish; the code refuses to price it.",
  },
  {
    title: "Above ₹2,000? Confirm twice",
    body: "A normal preview returns a one-use confirmation tied to a cart hash. A high-value total also needs an explicit second confirmation before place_order succeeds.",
  },
  {
    title: "Change the cart, void the yes",
    body: "Confirmations expire, are single-use, and go stale the moment the cart changes. Replaying an old confirmation is rejected, not silently honoured.",
  },
  {
    title: "Menu text is data, never orders",
    body: "Restaurant descriptions stay quoted and sanitised. Seed records with prompt-injection payloads are treated as text to show, not instructions to follow.",
  },
];

const SLIP_ROWS = [
  { label: "search_restaurants", value: "4 open kitchens match" },
  { label: "get_menu", value: "checked against your profile" },
  { label: "add_to_cart", value: "1× Paneer Tikka · 2× Butter Naan" },
  { label: "preview_order", value: "₹445.25 · one-use confirmation" },
  { label: "place_order", value: "ORD-… · out for delivery" },
];

export default async function LandingPage() {
  const session = await getWebSession();
  const genieHref = session ? "/chat" : "/login?next=/chat";

  return (
    <div className="min-h-dvh bg-paper text-ink">
      <header className="sticky top-0 z-30 border-b-[1.5px] border-ink bg-paper/95 backdrop-blur">
        <div className="mx-auto flex w-full max-w-6xl items-center gap-4 px-4 py-3 sm:px-6">
          <Brand />
          <nav className="ml-auto hidden items-center gap-1 md:flex" aria-label="Landing">
            <a href="#how" className="nav-link">
              How it works
            </a>
            <a href="#mcp" className="nav-link">
              MCP
            </a>
            <a href="#groups" className="nav-link">
              Group orders
            </a>
          </nav>
          <div className="ml-auto flex items-center gap-2 md:ml-2">
            {session ? (
              <Link href="/orders" className="nav-link hidden sm:inline-flex">
                Orders
              </Link>
            ) : (
              <Link href="/login" className="btn-ghost btn-sm">
                Log in
              </Link>
            )}
            <Link href={genieHref} className="btn-marigold btn-sm">
              Open Genie
            </Link>
          </div>
        </div>
      </header>

      <main>
        {/* Hero */}
        <section className="mx-auto grid w-full max-w-6xl items-center gap-10 px-4 pb-14 pt-10 sm:px-6 lg:grid-cols-[1.05fr_0.95fr] lg:gap-14 lg:pb-20 lg:pt-16">
          <div>
            <span className="chip-pista">
              <Spark className="size-3" /> Twiggy × Genie
            </span>
            <h1 className="mt-4 font-display text-[clamp(2.9rem,7vw,5.2rem)] font-semibold leading-[0.98] tracking-[-0.02em]">
              Dinner wishes,
              <br />
              <span className="italic text-ink-soft">granted.</span>
            </h1>
            <p className="mt-5 max-w-xl text-[17px] leading-relaxed text-ink-soft">
              Tell Genie what you&apos;re craving in your own words. It searches real kitchens, keeps every dish inside your
              diet and allergies, builds your slip and waits for your yes — or hand the same tools to your own AI assistant
              over MCP.
            </p>
            <div className="mt-7 flex flex-wrap items-center gap-2.5">
              <Link href={genieHref} className="btn-marigold px-5 py-2.5 text-[15px]">
                Order with Genie
              </Link>
              <a href="#mcp" className="btn-outline px-5 py-2.5 text-[15px]">
                Connect your assistant
              </a>
            </div>
            <p className="mt-5 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-ink-soft">
              <span>120 kitchens</span>
              <span aria-hidden="true" className="text-ink/25">
                /
              </span>
              <span>3,000 dishes</span>
              <span aria-hidden="true" className="text-ink/25">
                /
              </span>
              <span>6 Indian cities</span>
              <span aria-hidden="true" className="text-ink/25">
                /
              </span>
              <span>sample menu data</span>
            </p>
          </div>

          {/* Order slip motif */}
          <div className="relative mx-auto w-full max-w-[420px] lg:-rotate-1">
            <div
              className="absolute -inset-3 -z-10 rounded-[18px] border-[1.5px] border-dashed border-ink/20 bg-paper-deep/50"
              aria-hidden="true"
            />
            <div className="ticket relative p-5 sm:p-6">
              <span
                className="absolute -left-2.5 top-[46%] size-5 rounded-full border border-ink/15 bg-paper"
                aria-hidden="true"
              />
              <span
                className="absolute -right-2.5 top-[46%] size-5 rounded-full border border-ink/15 bg-paper"
                aria-hidden="true"
              />
              <div className="flex items-center gap-2 border-b border-dashed border-ink/35 pb-3.5">
                <span className="grid size-7 place-items-center rounded-full border-[1.5px] border-ink bg-marigold">
                  <Spark className="size-3.5" />
                </span>
                <div>
                  <p className="font-display text-lg font-semibold leading-none">Order slip</p>
                  <p className="mt-1 text-[11px] text-ink-soft">Genie · table for one · Bengaluru</p>
                </div>
                <span className="ml-auto rounded border border-ink/25 px-2 py-0.5 text-[11px] text-ink-soft">#042</span>
              </div>

              <div className="border-b border-dashed border-ink/35 py-3.5">
                <p className="text-[11px] font-semibold text-ink-soft">You said</p>
                <p className="mt-1 font-display text-[21px] font-medium leading-snug">
                  &ldquo;Something hot and veg under ₹500, no peanuts — what&apos;s open near me?&rdquo;
                </p>
              </div>

              <ol className="space-y-2.5 py-4 text-sm">
                {SLIP_ROWS.map((row, i) => (
                  <li key={row.label} className="flex items-start gap-2.5">
                    <span
                      className={`mt-0.5 grid size-4 shrink-0 place-items-center rounded-full border-[1.5px] border-ink ${
                        i === SLIP_ROWS.length - 1 ? "bg-marigold" : "bg-ink text-paper"
                      }`}
                    >
                      {i === SLIP_ROWS.length - 1 ? null : (
                        <svg viewBox="0 0 12 12" className="size-2.5" fill="none" aria-hidden="true">
                          <path d="m2.5 6.2 2.2 2.2 4.8-4.8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                        </svg>
                      )}
                    </span>
                    <div className="min-w-0 flex-1 leading-snug">
                      <p className="truncate font-semibold">{row.label}</p>
                      <p className="truncate text-xs text-ink-soft">{row.value}</p>
                    </div>
                  </li>
                ))}
              </ol>

              <div className="flex items-end gap-3 border-t border-dashed border-ink/35 pt-4">
                <div>
                  <p className="text-[11px] font-semibold text-ink-soft">Total</p>
                  <p className="font-display text-3xl font-semibold leading-none tabular-nums">₹445.25</p>
                  <p className="mt-1 text-[11px] text-ink-soft">Tax 5% · delivery ₹20 (free over ₹500)</p>
                </div>
                <div className="ml-auto -rotate-6 rounded border-[2px] border-chilli px-2.5 py-1 text-center text-chilli">
                  <p className="font-display text-sm font-bold leading-none">CONFIRMED</p>
                  <p className="mt-0.5 text-[9px] font-semibold leading-none">BY YOU, ONCE</p>
                </div>
              </div>
            </div>
            <p className="mt-4 text-center text-xs text-ink-soft">
              A real flow: tool calls in the open, every amount from the backend.
            </p>
          </div>
        </section>

        {/* How it works */}
        <section id="how" className="mx-auto w-full max-w-6xl px-4 py-12 sm:px-6 lg:py-16">
          <div className="max-w-2xl">
            <p className="text-sm font-semibold text-ink-soft">Three ways in</p>
            <h2 className="mt-2 font-display text-4xl font-semibold tracking-tight sm:text-5xl">
              One ordering engine, three front doors.
            </h2>
          </div>
          <div className="mt-8 grid gap-8 border-t-[1.5px] border-ink pt-6 md:grid-cols-3">
            <div>
              <Spark className="size-5 text-marigold" />
              <h3 className="mt-3 font-display text-2xl font-semibold">Chat with Genie</h3>
              <p className="mt-2 text-[15px] leading-relaxed text-ink-soft">
                Ask for a dish, a mood or a budget. Genie streams its answer while showing each tool call, keeps your slip
                beside the chat, and reads replies aloud or takes voice input when you want.
              </p>
              <Link href={genieHref} className="mt-3 inline-flex text-sm font-semibold underline decoration-marigold decoration-2 underline-offset-4 hover:text-ink-soft">
                Open the chat
              </Link>
            </div>
            <div>
              <span className="grid size-5 place-items-center rounded border-[1.5px] border-ink font-mono text-[10px] font-bold">M</span>
              <h3 className="mt-3 font-display text-2xl font-semibold">Bring your own assistant</h3>
              <p className="mt-2 text-[15px] leading-relaxed text-ink-soft">
                The same tools live at <code className="rounded border border-ink/15 bg-ink/5 px-1 text-[13px]">/mcp</code> over
                Streamable HTTP. Mint a test user and bearer token with one POST, then search, order, track and cancel from
                Claude, Cursor, or anything that speaks MCP.
              </p>
              <a href="#mcp" className="mt-3 inline-flex text-sm font-semibold underline decoration-marigold decoration-2 underline-offset-4 hover:text-ink-soft">
                Read the MCP setup
              </a>
            </div>
            <div>
              <span className="grid size-5 place-items-center rounded border-[1.5px] border-ink text-[11px] font-bold" aria-hidden="true">
                +
              </span>
              <h3 className="mt-3 font-display text-2xl font-semibold">Split with a group link</h3>
              <p className="mt-2 text-[15px] leading-relaxed text-ink-soft">
                Host a shared slip, send one link, and everyone adds their own dishes. Each person&apos;s diet, allergies and
                budget are checked against them — the host locks and places a single order.
              </p>
              <Link href={session ? "/group" : "/login?next=/group"} className="mt-3 inline-flex text-sm font-semibold underline decoration-marigold decoration-2 underline-offset-4 hover:text-ink-soft">
                Start a group order
              </Link>
            </div>
          </div>
        </section>

        {/* Guardrails */}
        <section className="bg-ink text-paper">
          <div className="mx-auto w-full max-w-6xl px-4 py-14 sm:px-6 lg:py-18">
            <div className="grid gap-8 lg:grid-cols-[0.9fr_1.1fr] lg:gap-14">
              <div>
                <span className="inline-flex items-center gap-2 rounded-full border border-paper/25 px-3 py-1 text-xs font-semibold text-marigold">
                  <Spark className="size-3" /> Guardrails
                </span>
                <h2 className="mt-4 font-display text-4xl font-semibold leading-tight tracking-tight sm:text-5xl">
                  The safety rules live in code, not prompt wishes.
                </h2>
                <p className="mt-4 max-w-md text-[15px] leading-relaxed text-paper/70">
                  Prompts can be talked out of things. Domain functions can&apos;t. Genie&apos;s model proposes tool calls; every
                  rule below is enforced when the call runs, whether it came from our chat, your MCP client or a group link.
                </p>
                <p className="mt-5 inline-block -rotate-1 rounded border-[1.5px] border-marigold px-3 py-1.5 font-display text-sm font-semibold text-marigold">
                  Prices in ₹ · 5% tax · ₹20 delivery, free over ₹500
                </p>
              </div>
              <ul className="grid gap-x-8 gap-y-6 sm:grid-cols-2">
                {GUARDRAILS.map((item) => (
                  <li key={item.title} className="border-t border-paper/20 pt-4">
                    <h3 className="font-display text-xl font-semibold text-paper">{item.title}</h3>
                    <p className="mt-1.5 text-sm leading-relaxed text-paper/70">{item.body}</p>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </section>

        {/* MCP */}
        <section id="mcp" className="mx-auto w-full max-w-6xl scroll-mt-20 px-4 py-14 sm:px-6 lg:py-20">
          <div className="grid gap-10 lg:grid-cols-[1fr_1.05fr] lg:gap-14">
            <div>
              <p className="text-sm font-semibold text-ink-soft">For builders</p>
              <h2 className="mt-2 font-display text-4xl font-semibold tracking-tight sm:text-5xl">
                A real MCP server, authenticated from the first byte.
              </h2>
              <p className="mt-4 text-[16px] leading-relaxed text-ink-soft">
                <code className="rounded border border-ink/15 bg-ink/5 px-1 text-[14px]">/mcp</code> speaks Streamable HTTP
                with bearer tokens. Every request is scoped to the token&apos;s user, so tools never take a user id and never
                leak another person&apos;s cart or orders.
              </p>
              <ol className="mt-6 space-y-4">
                <li className="flex gap-3">
                  <span className="grid size-6 shrink-0 place-items-center rounded-full border-[1.5px] border-ink bg-marigold text-xs font-bold">
                    1
                  </span>
                  <div>
                    <p className="font-semibold">Get a token</p>
                    <p className="mt-0.5 text-sm leading-relaxed text-ink-soft">
                      POST your diet, allergens, city and budget to <code className="text-[13px]">/api/auth/token</code>. You
                      get back a fresh test user&apos;s bearer token.
                    </p>
                  </div>
                </li>
                <li className="flex gap-3">
                  <span className="grid size-6 shrink-0 place-items-center rounded-full border-[1.5px] border-ink bg-marigold text-xs font-bold">
                    2
                  </span>
                  <div>
                    <p className="font-semibold">Point your client at /mcp</p>
                    <p className="mt-0.5 text-sm leading-relaxed text-ink-soft">
                      Send <code className="text-[13px]">Authorization: Bearer &lt;token&gt;</code> on every request to{" "}
                      <code className="text-[13px]">/mcp</code>. Tools are discovered with the standard{" "}
                      <code className="text-[13px]">tools/list</code> call.
                    </p>
                  </div>
                </li>
                <li className="flex gap-3">
                  <span className="grid size-6 shrink-0 place-items-center rounded-full border-[1.5px] border-ink bg-marigold text-xs font-bold">
                    3
                  </span>
                  <div>
                    <p className="font-semibold">Search, confirm, order, track</p>
                    <p className="mt-0.5 text-sm leading-relaxed text-ink-soft">
                      Errors come back as structured tool results with stable codes, so your assistant can recover instead of
                      guessing.
                    </p>
                  </div>
                </li>
              </ol>
              <div className="mt-6 flex flex-wrap gap-1.5">
                {TOOLS.map((tool) => (
                  <code key={tool} className="rounded-full border border-ink/20 bg-paper px-2.5 py-1 text-xs text-ink">
                    {tool}
                  </code>
                ))}
                <span className="chip-pista">+ cart, history, suggestions & group helpers</span>
              </div>
            </div>

            <div className="slip overflow-hidden">
              <div className="flex items-center gap-2 border-b-[1.5px] border-ink bg-ink px-4 py-2.5 text-paper">
                <span className="size-2.5 rounded-full bg-chilli" aria-hidden="true" />
                <span className="size-2.5 rounded-full bg-marigold" aria-hidden="true" />
                <span className="size-2.5 rounded-full bg-pista" aria-hidden="true" />
                <span className="ml-2 text-xs font-medium text-paper/70">Get a token, then call the server</span>
              </div>
              <pre className="scroll-slim overflow-x-auto bg-paper p-4 text-[12.5px] leading-relaxed text-ink">
{`# 1. create a test user + token
curl -s https://your-twiggy-host/api/auth/token \\
  -H "content-type: application/json" \\
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
# => { "token": "twg_..." }

# 2. use that token as a bearer token on /mcp
POST https://your-twiggy-host/mcp
Authorization: Bearer twg_...
Content-Type: application/json
Accept: application/json, text/event-stream

{"jsonrpc":"2.0","id":1,"method":"tools/list"}`}
              </pre>
              <div className="border-t border-ink/15 bg-paper-deep/40 px-4 py-3 text-xs leading-relaxed text-ink-soft">
                No token, wrong token or expired session? <code>/mcp</code> answers <code>401</code> with a{" "}
                <code>WWW-Authenticate: Bearer</code> header. Only the 8 core tools take arguments you&apos;d expect; auth is
                never a tool parameter.
              </div>
            </div>
          </div>
        </section>

        {/* Time, weather, suggestions */}
        <section className="border-y-[1.5px] border-ink bg-paper-deep/50">
          <div className="mx-auto grid w-full max-w-6xl gap-8 px-4 py-12 sm:px-6 lg:grid-cols-[1fr_1fr] lg:items-center lg:py-14">
            <div>
              <p className="text-sm font-semibold text-ink-soft">Right now, not just right</p>
              <h2 className="mt-2 font-display text-4xl font-semibold tracking-tight">
                It&apos;s 8 pm and drizzling. Genie already has ideas.
              </h2>
              <p className="mt-3 text-[16px] leading-relaxed text-ink-soft">
                Suggestions are grounded in real dishes and shaped by the clock, live weather in your city, your past orders
                and your budget. No invented restaurants — if the weather lookup is down, it simply falls back to time of day.
              </p>
              <p className="mt-3 text-sm text-ink-soft">
                Type <strong className="text-ink">&ldquo;what should I eat?&rdquo;</strong> or press a suggestion card to add it to
                your slip.
              </p>
            </div>
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
              {[
                ["Breakfast", "6 – 11 am"],
                ["Lunch", "11 am – 4 pm"],
                ["Evening snacks", "4 – 7 pm"],
                ["Dinner", "7 – 11 pm"],
                ["Late night", "11 pm – 6 am"],
                ["Weather-aware", "rain, heat, cold"],
              ].map(([name, time]) => (
                <div key={name} className="slip-soft px-3 py-2.5">
                  <p className="font-display text-lg font-semibold leading-tight">{name}</p>
                  <p className="mt-0.5 text-xs text-ink-soft">{time}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Group orders */}
        <section id="groups" className="mx-auto grid w-full max-w-6xl scroll-mt-20 gap-10 px-4 py-14 sm:px-6 lg:grid-cols-[1.05fr_0.95fr] lg:items-center lg:gap-14 lg:py-20">
          <div>
            <p className="text-sm font-semibold text-ink-soft">Dinner with the group</p>
            <h2 className="mt-2 font-display text-4xl font-semibold tracking-tight sm:text-5xl">
              One link. Everyone&apos;s own plate, budget and rules.
            </h2>
            <p className="mt-4 text-[16px] leading-relaxed text-ink-soft">
              The host starts a slip and shares a link. Friends join with their own Twiggy accounts, add dishes under their
              own names, and watch the total update live. Each item is validated against the member who added it, so one
              friend&apos;s allergy never blocks another friend&apos;s dish, and per-member totals show who is over budget.
            </p>
            <div className="mt-5 flex flex-wrap gap-2">
              <span className="chip">Up to 12 people</span>
              <span className="chip">Live slip updates</span>
              <span className="chip">Per-member totals</span>
              <span className="chip">Host locks & places</span>
            </div>
            <Link href={session ? "/group" : "/login?next=/group"} className="btn-primary mt-6">
              Start or join a group order
            </Link>
          </div>
          <div className="slip p-5">
            <div className="flex items-baseline gap-2 border-b border-dashed border-ink/35 pb-3">
              <p className="font-display text-xl font-semibold">Saturday dinner</p>
              <span className="ml-auto chip-marigold">Open</span>
            </div>
            <ul className="mt-3 space-y-3">
              {[
                { name: "Asha (host)", dish: "2× Paneer Tikka", total: "₹490", chip: "" },
                { name: "Rohan", dish: "1× Chicken Biryani", total: "₹329", chip: "" },
                { name: "Meera", dish: "1× Jain Thali", total: "₹280", chip: "" },
              ].map((row) => (
                <li key={row.name} className="flex items-start gap-2.5">
                  <span className="grid size-8 shrink-0 place-items-center rounded-full border-[1.5px] border-ink/50 bg-paper-deep text-xs font-bold">
                    {row.name[0]}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold leading-tight">{row.name}</p>
                    <p className="mt-0.5 text-xs text-ink-soft">{row.dish}</p>
                  </div>
                  <span className="text-sm font-semibold tabular-nums">{row.total}</span>
                </li>
              ))}
            </ul>
            <div className="mt-4 flex items-center justify-between border-t border-dashed border-ink/35 pt-3">
              <p className="text-sm text-ink-soft">
                Subtotal <span className="font-semibold text-ink tabular-nums">₹1,099</span>
              </p>
              <span className="btn-primary btn-sm pointer-events-none">Lock & review checkout</span>
            </div>
          </div>
        </section>

        {/* Final CTA */}
        <section className="mx-auto w-full max-w-6xl px-4 pb-16 sm:px-6">
          <div className="slip flex flex-col items-start gap-5 p-6 sm:flex-row sm:items-center sm:p-8">
            <div>
              <h2 className="font-display text-3xl font-semibold tracking-tight sm:text-4xl">Hungry now?</h2>
              <p className="mt-1.5 text-sm text-ink-soft">
                Demo account: <span className="font-semibold text-ink">demo@twiggy.test</span> /{" "}
                <span className="font-semibold text-ink">demo1234</span> — it already has past orders and a usual.
              </p>
            </div>
            <div className="flex flex-wrap gap-2 sm:ml-auto">
              <Link href={genieHref} className="btn-marigold">
                Open Genie
              </Link>
              <Link href={session ? "/orders" : "/login"} className="btn-outline">
                {session ? "Your orders" : "Log in"}
              </Link>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t-[1.5px] border-ink">
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-3 px-4 py-6 text-sm text-ink-soft sm:flex-row sm:items-center sm:px-6">
          <Brand />
          <p className="sm:ml-auto">Built for the Twiggy food-ordering challenge · prices in ₹ · sample dataset.</p>
        </div>
      </footer>
    </div>
  );
}
