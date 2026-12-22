"use client";

import { useEffect, useState } from "react";

export function McpCard() {
  const [origin, setOrigin] = useState("https://your-app.example");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setOrigin(window.location.origin);
  }, []);

  const mcpUrl = `${origin}/mcp`;
  const snippet = `curl -s ${origin}/api/auth/token \\
  -H "content-type: application/json" \\
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'`;

  async function copy() {
    try {
      await navigator.clipboard.writeText(mcpUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  }

  return (
    <section className="slip-soft p-5">
      <h2 className="font-display text-xl font-semibold">Bring your own assistant</h2>
      <p className="mt-1 text-sm leading-relaxed text-ink-soft">
        Genie and external MCP clients use the same tools. Create a fresh test user and bearer token, then point any
        Streamable HTTP MCP client at the endpoint.
      </p>
      <div className="mt-3 flex items-center gap-2">
        <code className="min-w-0 flex-1 truncate rounded border border-ink/15 bg-ink/[0.04] px-2 py-1.5 text-xs">{mcpUrl}</code>
        <button type="button" onClick={copy} className="btn-outline btn-sm">
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre className="mt-3 overflow-x-auto rounded border border-ink/15 bg-ink/[0.04] p-2.5 text-[11px] leading-relaxed">
        {snippet}
      </pre>
      <p className="mt-2 text-[11px] leading-relaxed text-ink-soft">
        The response is <code>{"{ token }"}</code>. Send it as <code>Authorization: Bearer …</code> to <code>/mcp</code>.
      </p>
    </section>
  );
}
