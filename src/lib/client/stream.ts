export type ChatToolState = "input-streaming" | "input-available" | "output-available" | "output-error";

export type ChatTextPart = { type: "text"; text: string };

export type ChatToolPart = {
  type: "dynamic-tool";
  toolCallId: string;
  toolName: string;
  state: ChatToolState;
  input?: unknown;
  output?: unknown;
  errorText?: string;
  /** Client-only timing for the tool trace card. Stripped before sending to the server. */
  durationMs?: number;
  startedAt?: number;
};

export type ChatPart = ChatTextPart | ChatToolPart;

export type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  parts: ChatPart[];
  createdAt?: number;
};

type ToolResultHook = (toolName: string, output: unknown, isError: boolean) => void;

export type ParseStreamOptions = {
  onToolResult?: ToolResultHook;
  onTextDelta?: (delta: string) => void;
  /** Called with a snapshot of the parts after each handled chunk, for live rendering. */
  onUpdate?: (parts: ChatPart[]) => void;
  now?: () => number;
  fallbackId?: () => string;
};

function randomId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `msg_${Math.random().toString(36).slice(2)}_${Date.now().toString(36)}`;
}

export type ParsedStream = {
  message: ChatMessage;
  errorText: string | null;
};

/**
 * Parse the AI SDK UI-message SSE stream (data: {...}\n\n ... data: [DONE]).
 * Only the chunk types Genie uses are handled; everything else is ignored.
 * Completed tool parts keep their input/output so the next turn can include
 * them and the model remembers the tool trace.
 */
export async function parseUiMessageStream(
  response: Response,
  opts: ParseStreamOptions = {},
): Promise<ParsedStream> {
  const now = opts.now ?? (() => Date.now());
  const fallbackId = opts.fallbackId ?? randomId;
  const reader = response.body?.getReader();
  if (!reader) throw new Error("The response stream was empty.");

  const decoder = new TextDecoder();
  const parts: ChatPart[] = [];
  const textIndex = new Map<string, number>();
  const toolIndex = new Map<string, number>();
  let buffer = "";
  let messageId = fallbackId();
  let errorText: string | null = null;

  const pushText = (id: string, delta: string) => {
    if (!delta) return;
    const existing = textIndex.get(id);
    if (existing !== undefined) {
      const part = parts[existing];
      if (part?.type === "text") {
        part.text += delta;
        opts.onTextDelta?.(delta);
        return;
      }
    }
    const last = parts[parts.length - 1];
    if (last?.type === "text") {
      last.text += delta;
      textIndex.set(id, parts.length - 1);
    } else {
      parts.push({ type: "text", text: delta });
      textIndex.set(id, parts.length - 1);
    }
    opts.onTextDelta?.(delta);
  };

  const getTool = (toolCallId: string): ChatToolPart | null => {
    const idx = toolIndex.get(toolCallId);
    if (idx === undefined) return null;
    const part = parts[idx];
    return part?.type === "dynamic-tool" ? part : null;
  };

  const ensureTool = (toolCallId: string, toolName: string): ChatToolPart => {
    const existing = getTool(toolCallId);
    if (existing) {
      if (toolName && !existing.toolName) existing.toolName = toolName;
      return existing;
    }
    const part: ChatToolPart = {
      type: "dynamic-tool",
      toolCallId,
      toolName: toolName || "tool",
      state: "input-streaming",
      startedAt: now(),
    };
    parts.push(part);
    toolIndex.set(toolCallId, parts.length - 1);
    return part;
  };

  const handleChunk = (chunk: Record<string, unknown>) => {
    const type = typeof chunk.type === "string" ? chunk.type : "";
    switch (type) {
      case "start": {
        if (typeof chunk.messageId === "string" && chunk.messageId.length > 0) messageId = chunk.messageId;
        break;
      }
      case "text-start": {
        const id = typeof chunk.id === "string" ? chunk.id : fallbackId();
        if (!textIndex.has(id)) {
          parts.push({ type: "text", text: "" });
          textIndex.set(id, parts.length - 1);
        }
        break;
      }
      case "text-delta": {
        const id = typeof chunk.id === "string" ? chunk.id : "text";
        pushText(id, typeof chunk.delta === "string" ? chunk.delta : "");
        break;
      }
      case "text-end":
        break;
      case "tool-input-start": {
        const toolCallId = String(chunk.toolCallId ?? "");
        if (!toolCallId) break;
        ensureTool(toolCallId, String(chunk.toolName ?? ""));
        break;
      }
      case "tool-input-available": {
        const toolCallId = String(chunk.toolCallId ?? "");
        if (!toolCallId) break;
        const part = ensureTool(toolCallId, String(chunk.toolName ?? ""));
        part.state = "input-available";
        part.input = chunk.input;
        if (part.startedAt === undefined) part.startedAt = now();
        break;
      }
      case "tool-input-error": {
        const toolCallId = String(chunk.toolCallId ?? "");
        if (!toolCallId) break;
        const part = ensureTool(toolCallId, String(chunk.toolName ?? ""));
        part.state = "output-error";
        part.input = chunk.input;
        part.errorText = String(chunk.errorText ?? "Tool input was rejected.");
        part.durationMs = part.startedAt ? now() - part.startedAt : undefined;
        break;
      }
      case "tool-output-available": {
        const toolCallId = String(chunk.toolCallId ?? "");
        if (!toolCallId) break;
        const part = getTool(toolCallId) ?? ensureTool(toolCallId, "tool");
        part.state = "output-available";
        part.output = chunk.output;
        part.durationMs = part.startedAt ? now() - part.startedAt : undefined;
        const output = chunk.output as { ok?: boolean; error?: unknown } | undefined;
        const isError = Boolean(output && typeof output === "object" && output.ok === false);
        opts.onToolResult?.(part.toolName, chunk.output, isError);
        break;
      }
      case "tool-output-error": {
        const toolCallId = String(chunk.toolCallId ?? "");
        if (!toolCallId) break;
        const part = getTool(toolCallId) ?? ensureTool(toolCallId, "tool");
        part.state = "output-error";
        part.errorText = String(chunk.errorText ?? "Tool failed.");
        part.durationMs = part.startedAt ? now() - part.startedAt : undefined;
        opts.onToolResult?.(part.toolName, { errorText: part.errorText }, true);
        break;
      }
      case "tool-output-denied": {
        const toolCallId = String(chunk.toolCallId ?? "");
        if (!toolCallId) break;
        const part = getTool(toolCallId) ?? ensureTool(toolCallId, "tool");
        part.state = "output-error";
        part.errorText = "Tool call was denied.";
        break;
      }
      case "error": {
        errorText = String(chunk.errorText ?? "Genie hit a temporary snag.");
        break;
      }
      default:
        break;
    }
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let boundary = buffer.indexOf("\n\n");
      while (boundary !== -1) {
        const frame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const dataLines = frame
          .split(/\r?\n/)
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trimStart());
        const payload = dataLines.join("\n").trim();
        if (payload && payload !== "[DONE]") {
          try {
            handleChunk(JSON.parse(payload) as Record<string, unknown>);
            opts.onUpdate?.(parts.map((p) => ({ ...p })));
          } catch {
            // Ignore malformed frames rather than killing the whole reply.
          }
        }
        boundary = buffer.indexOf("\n\n");
      }
    }
    buffer += decoder.decode();
    const tail = buffer.trim();
    if (tail.startsWith("data:")) {
      const payload = tail.slice(5).trim();
      if (payload && payload !== "[DONE]") {
        try {
          handleChunk(JSON.parse(payload) as Record<string, unknown>);
          opts.onUpdate?.(parts.map((p) => ({ ...p })));
        } catch {
          // ignore
        }
      }
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // ignore
    }
  }

  const cleaned = parts.filter((p) => (p.type === "text" ? p.text.trim().length > 0 : true));
  return {
    message: { id: messageId, role: "assistant", parts: cleaned, createdAt: Date.now() },
    errorText,
  };
}

/** Convert local messages to the shape /api/chat accepts (completed tool parts only). */
export function toRequestMessages(messages: ChatMessage[]): Array<{ id: string; role: string; parts: unknown[] }> {
  return messages.map((m) => ({
    id: m.id,
    role: m.role,
    parts: m.parts
      .filter((p) => {
        if (p.type === "text") return p.text.trim().length > 0;
        return p.state === "output-available" || p.state === "output-error";
      })
      .map((p) => {
        if (p.type === "text") return { type: "text", text: p.text };
        if (p.state === "output-available") {
          return {
            type: "dynamic-tool",
            toolCallId: p.toolCallId,
            toolName: p.toolName,
            state: "output-available",
            input: p.input ?? {},
            output: p.output ?? {},
          };
        }
        return {
          type: "dynamic-tool",
          toolCallId: p.toolCallId,
          toolName: p.toolName,
          state: "output-error",
          input: p.input ?? {},
          errorText: p.errorText ?? "Tool failed",
        };
      }),
  }));
}

export function messageText(message: ChatMessage): string {
  return message.parts
    .filter((p): p is ChatTextPart => p.type === "text")
    .map((p) => p.text)
    .join("\n\n")
    .trim();
}
