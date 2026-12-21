import { NextResponse } from "next/server";
import { getDb } from "@/lib/db/client";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { bearerFromRequest, resolveBearerToken } from "@/lib/auth/service";
import { createTwiggyMcpServer } from "@/lib/mcp/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function rpcError(status: number, code: number, message: string, headers?: Record<string, string>) {
  return new NextResponse(JSON.stringify({ jsonrpc: "2.0", error: { code, message }, id: null }), {
    status,
    headers: { "content-type": "application/json", ...(headers ?? {}) },
  });
}

/**
 * Stateless Streamable HTTP MCP endpoint. Every request is authenticated with
 * `Authorization: Bearer <token>` and gets a fresh server+transport bound to
 * that principal, so no state (and no other user's data) can leak between users.
 */
export async function POST(req: Request) {
  const rawToken = bearerFromRequest(req);
  if (!rawToken) {
    return rpcError(401, -32001, "Unauthorized: missing bearer token", { "WWW-Authenticate": "Bearer" });
  }
  const { db } = await getDb();
  const principal = await resolveBearerToken(db, rawToken);
  if (!principal) {
    return rpcError(401, -32001, "Unauthorized: invalid or expired bearer token", { "WWW-Authenticate": "Bearer" });
  }

  // The SDK transport insists on Accept including both application/json and
  // text/event-stream. Be lenient with simple JSON clients; we always answer JSON.
  const accept = req.headers.get("accept") ?? "";
  let request = req;
  if (!accept.includes("application/json") || !accept.includes("text/event-stream")) {
    const headers = new Headers(req.headers);
    headers.set("accept", "application/json, text/event-stream");
    const body = await req.arrayBuffer();
    request = new Request(req.url, { method: "POST", headers, body });
  }

  const server = createTwiggyMcpServer(db, principal.userId);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  try {
    return await transport.handleRequest(request);
  } catch (err) {
    console.error("[mcp] request failed", err);
    return rpcError(500, -32603, "Internal server error");
  }
}

export async function GET() {
  return rpcError(405, -32000, "Method not allowed. Stateless MCP endpoint: use POST.", { Allow: "POST" });
}

export async function DELETE() {
  return rpcError(405, -32000, "Method not allowed. Stateless MCP endpoint: use POST.", { Allow: "POST" });
}
