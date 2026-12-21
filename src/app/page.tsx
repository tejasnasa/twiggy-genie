export default function Home() {
  return (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col items-start justify-center gap-5 px-6">
      <span className="rounded-full border border-orange-500/40 bg-orange-500/10 px-3 py-1 text-xs font-medium tracking-wide text-orange-300">
        Twiggy Genie
      </span>
      <h1 className="text-4xl font-semibold tracking-tight sm:text-5xl">
        Order food from any AI assistant — or from <span className="text-orange-400">Genie</span>.
      </h1>
      <p className="max-w-xl text-base text-stone-400">
        Commerce API, remote MCP server at <code className="rounded bg-white/5 px-1.5 py-0.5">/mcp</code>, and the Genie
        chat agent are being built in this repo. See <code className="rounded bg-white/5 px-1.5 py-0.5">PLAN.md</code>{" "}
        for the roadmap.
      </p>
      <div className="flex flex-wrap gap-2 text-sm">
        <a className="rounded-lg bg-orange-500 px-4 py-2 font-medium text-stone-950" href="/login">
          Log in
        </a>
        <a className="rounded-lg border border-white/15 px-4 py-2 font-medium text-stone-200" href="/signup">
          Create account
        </a>
        <a className="rounded-lg border border-white/15 px-4 py-2 font-medium text-stone-200" href="/api/health">
          Health
        </a>
      </div>
    </main>
  );
}
