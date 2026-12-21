import type { UIMessage } from "ai";
import { newId } from "@/lib/auth/service";
import { AppError } from "@/lib/errors";

const MAX_HISTORY_MESSAGES = 30;
const MAX_TEXT_CHARS = 4000;
const MAX_TOOL_JSON_CHARS = 6000;
const ALLOWED_TOOL_PART_STATES = new Set(["output-available", "output-error"]);

function truncateJson(value: unknown): unknown {
  try {
    const s = JSON.stringify(value);
    if (s === undefined || s.length <= MAX_TOOL_JSON_CHARS) return value;
    return { truncated: true, preview: s.slice(0, MAX_TOOL_JSON_CHARS) };
  } catch {
    return { truncated: true };
  }
}

/**
 * Accept only well-formed UI message parts from the client: text parts and
 * completed dynamic tool parts (so the model remembers its prior tool trace
 * across turns). Everything is clamped to bound prompt size.
 */
export function normalizeUiMessages(raw: unknown): UIMessage[] {
  if (!Array.isArray(raw)) throw new AppError("INVALID_MESSAGES", "messages must be an array", 400);
  const out: UIMessage[] = [];
  for (const m of raw.slice(-MAX_HISTORY_MESSAGES)) {
    if (!m || typeof m !== "object") continue;
    const rec = m as Record<string, unknown>;
    const role = rec.role === "user" ? "user" : rec.role === "assistant" ? "assistant" : null;
    if (!role) continue;
    const rawParts = Array.isArray(rec.parts) ? rec.parts : [];
    const parts: UIMessage["parts"] = [];
    for (const p of rawParts) {
      if (!p || typeof p !== "object") continue;
      const part = p as Record<string, unknown>;
      if (part.type === "text" && typeof part.text === "string") {
        const text = part.text.trim();
        if (text.length > 0) parts.push({ type: "text", text: text.slice(0, MAX_TEXT_CHARS) });
        continue;
      }
      if (role === "assistant" && part.type === "dynamic-tool") {
        const toolCallId = typeof part.toolCallId === "string" ? part.toolCallId : "";
        const toolName = typeof part.toolName === "string" ? part.toolName : "";
        const state = typeof part.state === "string" ? part.state : "";
        if (!toolCallId || !toolName || !ALLOWED_TOOL_PART_STATES.has(state)) continue;
        if (state === "output-available") {
          parts.push({
            type: "dynamic-tool",
            toolCallId,
            toolName,
            state: "output-available",
            input: truncateJson(part.input ?? {}),
            output: truncateJson(part.output ?? {}),
          } as UIMessage["parts"][number]);
        } else {
          parts.push({
            type: "dynamic-tool",
            toolCallId,
            toolName,
            state: "output-error",
            input: truncateJson(part.input ?? {}),
            errorText: String(part.errorText ?? "Tool failed").slice(0, 1000),
          } as UIMessage["parts"][number]);
        }
      }
    }
    if (parts.length === 0) continue;
    const id = typeof rec.id === "string" && rec.id.length > 0 && rec.id.length <= 80 ? rec.id : newId("msg");
    out.push({ id, role, parts });
  }
  return out;
}
