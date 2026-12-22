import { describe, expect, it } from "vitest";
import {
  messageText,
  parseUiMessageStream,
  toRequestMessages,
  type ChatMessage,
  type ChatPart,
} from "@/lib/client/stream";

function sseStream(raw: string, chunkSize = 17): Response {
  const encoder = new TextEncoder();
  const bytes = encoder.encode(raw);
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let i = 0; i < bytes.length; i += chunkSize) {
        controller.enqueue(bytes.slice(i, i + chunkSize));
      }
      controller.close();
    },
  });
  return new Response(stream, { headers: { "Content-Type": "text/event-stream" } });
}

function frame(chunk: unknown): string {
  return `data: ${JSON.stringify(chunk)}\n\n`;
}

describe("parseUiMessageStream", () => {
  it("assembles ordered text and tool parts across arbitrary chunk boundaries", async () => {
    const chunks = [
      { type: "start", messageId: "msg_1" },
      { type: "start-step" },
      { type: "text-start", id: "t1" },
      { type: "text-delta", id: "t1", delta: "Checking " },
      { type: "text-delta", id: "t1", delta: "menus…" },
      { type: "tool-input-start", toolCallId: "call_1", toolName: "search_restaurants" },
      { type: "tool-input-available", toolCallId: "call_1", toolName: "search_restaurants", input: { query: "biryani" } },
      {
        type: "tool-output-available",
        toolCallId: "call_1",
        output: { ok: true, count: 2, results: [{ restaurant_id: "R1" }, { restaurant_id: "R2" }] },
      },
      { type: "text-delta", id: "t1", delta: " Found two places." },
      { type: "text-end", id: "t1" },
      { type: "finish-step" },
      { type: "finish" },
    ];
    const raw = `${chunks.map(frame).join("")}data: [DONE]\n\n`;
    const toolResults: Array<{ name: string; isError: boolean; output: unknown }> = [];
    const updates: number[] = [];
    let tick = 1000;

    const parsed = await parseUiMessageStream(sseStream(raw), {
      now: () => (tick += 50),
      onToolResult: (toolName, output, isError) => toolResults.push({ name: toolName, isError, output }),
      onUpdate: (parts) => updates.push(parts.length),
    });

    expect(parsed.errorText).toBeNull();
    expect(parsed.message.id).toBe("msg_1");
    expect(parsed.message.parts).toHaveLength(2);
    expect(parsed.message.parts[0]).toEqual({ type: "text", text: "Checking menus… Found two places." });
    const tool = parsed.message.parts[1];
    expect(tool?.type).toBe("dynamic-tool");
    if (tool?.type === "dynamic-tool") {
      expect(tool.toolCallId).toBe("call_1");
      expect(tool.toolName).toBe("search_restaurants");
      expect(tool.state).toBe("output-available");
      expect(tool.input).toEqual({ query: "biryani" });
      expect(tool.durationMs).toBeGreaterThan(0);
    }
    expect(toolResults).toHaveLength(1);
    expect(toolResults[0]).toMatchObject({ name: "search_restaurants", isError: false });
    expect(updates.length).toBeGreaterThan(0);
    expect(messageText(parsed.message)).toBe("Checking menus… Found two places.");
  });

  it("flags structured tool errors and stream-level errors without throwing", async () => {
    const raw =
      frame({ type: "start", messageId: "msg_2" }) +
      frame({ type: "text-start", id: "t1" }) +
      frame({ type: "text-delta", id: "t1", delta: "I couldn't add that." }) +
      frame({ type: "tool-input-available", toolCallId: "call_2", toolName: "add_to_cart", input: { dish_id: "D1" } }) +
      frame({
        type: "tool-output-available",
        toolCallId: "call_2",
        output: { ok: false, error: { code: "ALLERGEN_CONFLICT", message: "Contains peanut" } },
      }) +
      frame({ type: "error", errorText: "Provider hiccup" });
    const results: Array<{ name: string; isError: boolean }> = [];

    const parsed = await parseUiMessageStream(sseStream(raw, 9), {
      onToolResult: (toolName, _output, isError) => results.push({ name: toolName, isError }),
    });

    expect(parsed.errorText).toBe("Provider hiccup");
    expect(results).toEqual([{ name: "add_to_cart", isError: true }]);
    const tool = parsed.message.parts.find((p) => p.type === "dynamic-tool");
    expect(tool?.state).toBe("output-available");
    expect(parsed.message.parts.filter((p) => p.type === "text")).toHaveLength(1);
  });

  it("handles tool-output-error and ignores unknown chunks", async () => {
    const raw =
      frame({ type: "start" }) +
      frame({ type: "data-weather", data: { temp: 30 } }) +
      frame({ type: "tool-input-available", toolCallId: "call_3", toolName: "track_order", input: { order_id: "ord_x" } }) +
      frame({ type: "tool-output-error", toolCallId: "call_3", errorText: "Order not found" }) +
      frame({ type: "finish" });
    const parsed = await parseUiMessageStream(sseStream(raw, 5));
    const tool = parsed.message.parts.find((p) => p.type === "dynamic-tool");
    expect(tool).toMatchObject({ state: "output-error", errorText: "Order not found", toolName: "track_order" });
  });
});

describe("toRequestMessages", () => {
  it("keeps completed tool calls and drops running or empty parts", () => {
    const parts: ChatPart[] = [
      { type: "text", text: " " },
      { type: "text", text: "Hello" },
      { type: "dynamic-tool", toolCallId: "c1", toolName: "view_cart", state: "input-available", input: {} },
      {
        type: "dynamic-tool",
        toolCallId: "c2",
        toolName: "add_to_cart",
        state: "output-available",
        input: { dish_id: "D1" },
        output: { ok: true },
        durationMs: 42,
        startedAt: 100,
      },
      {
        type: "dynamic-tool",
        toolCallId: "c3",
        toolName: "place_order",
        state: "output-error",
        input: {},
        errorText: "Confirmation expired",
      },
    ];
    const message: ChatMessage = { id: "m1", role: "assistant", parts };
    const [out] = toRequestMessages([message]);
    expect(out).toEqual({
      id: "m1",
      role: "assistant",
      parts: [
        { type: "text", text: "Hello" },
        {
          type: "dynamic-tool",
          toolCallId: "c2",
          toolName: "add_to_cart",
          state: "output-available",
          input: { dish_id: "D1" },
          output: { ok: true },
        },
        {
          type: "dynamic-tool",
          toolCallId: "c3",
          toolName: "place_order",
          state: "output-error",
          input: {},
          errorText: "Confirmation expired",
        },
      ],
    });
    expect(JSON.stringify(out)).not.toContain("durationMs");
  });
});
