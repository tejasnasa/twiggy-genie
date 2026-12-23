import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { jsonSchema, tool, type ToolSet } from "ai";

export type McpAgentSession = {
  client: Client;
  transport: StreamableHTTPClientTransport;
  toolNames: string[];
  close: () => Promise<void>;
};

/**
 * Genie talks to the exact same remote MCP endpoint as external clients, using
 * the official MCP SDK client with a per-request bearer token for this user.
 */
export async function connectMcp(url: string, token: string): Promise<McpAgentSession> {
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  const client = new Client({ name: "twiggy-genie-web", version: "1.0.0" });
  await client.connect(transport);
  return {
    client,
    transport,
    toolNames: [],
    close: async () => {
      try {
        await client.close();
      } catch {
        // ignore close errors
      }
    },
  };
}

/**
 * Discover tools with `tools/list` and wrap each one as an AI SDK tool whose
 * execute() calls `tools/call` on /mcp. Business-rule failures come back as
 * normal tool outputs `{ ok: false, error: { code, message } }` so the model
 * can recover and explain them instead of the loop aborting.
 */
export async function buildAgentTools(session: McpAgentSession): Promise<ToolSet> {
  const listed = await session.client.listTools();
  // Keep the agent's tool surface tight: group checkout and clear_cart are
  // driven from the UI / REST, not by the conversational model.
  const hidden = new Set(["clear_cart", "create_group_order", "get_group_order", "list_groups"]);
  const visible = listed.tools.filter((t) => !hidden.has(t.name));
  session.toolNames = visible.map((t) => t.name);
  const tools: ToolSet = {};
  let searchCalls = 0;

  for (const t of visible) {
    const inputSchema = (t.inputSchema ?? { type: "object", properties: {} }) as Parameters<typeof jsonSchema>[0];
    tools[t.name] = tool({
      description: t.description ?? `Twiggy tool: ${t.name}`,
      inputSchema: jsonSchema(inputSchema),
      execute: async (input: unknown) => {
        if (t.name === "search_restaurants") {
          searchCalls += 1;
          if (searchCalls > 2) {
            return {
              ok: false,
              error: {
                code: "SEARCH_LIMIT_REACHED",
                message:
                  "You already called search_restaurants twice for this message. Stop searching and reply to the user now using the results you have: state plainly what cannot be satisfied and offer the closest safe option or ask a question.",
              },
            };
          }
        }
        try {
          const res = await session.client.callTool(
            { name: t.name, arguments: (input ?? {}) as Record<string, unknown> },
            undefined,
            { timeout: 30_000 },
          );
          const content = Array.isArray(res.content) ? (res.content as Array<{ type?: string; text?: string }>) : [];
          const text = content
            .filter((c) => c.type === "text" && typeof c.text === "string")
            .map((c) => c.text as string)
            .join("\n");
          let parsed: unknown;
          try {
            parsed = JSON.parse(text);
          } catch {
            parsed = text.length > 0 ? { text } : {};
          }
          if (res.isError) {
            const errObj =
              parsed && typeof parsed === "object" && "error" in (parsed as Record<string, unknown>)
                ? (parsed as { error: unknown }).error
                : { code: "TOOL_ERROR", message: String(text).slice(0, 500) };
            return { ok: false, error: errObj };
          }
          return parsed;
        } catch (err) {
          console.error(`[agent] MCP tool ${t.name} failed`, err);
          return { ok: false, error: { code: "TOOL_UNAVAILABLE", message: "The tool call failed. Please try again." } };
        }
      },
    });
  }
  return tools;
}
