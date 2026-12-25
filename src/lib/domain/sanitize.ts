/**
 * Sanitizers for untrusted text (restaurant descriptions, member names, free text).
 * Data is always rendered/returned as plain text, never as instructions or HTML.
 */

const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069\uFEFF]/g;

/** Trim, strip control/bidi characters, collapse whitespace and cap length. */
export function sanitizeUntrusted(input: unknown, maxLen = 200): string {
  const s = String(input ?? "")
    .replace(CONTROL_CHARS, " ")
    .replace(/\s+/g, " ")
    .trim();
  return s.length > maxLen ? s.slice(0, maxLen).trimEnd() : s;
}

/** Display names for group members etc.: plain, short, never empty. */
export function sanitizeDisplayName(input: unknown, fallback = "Guest", maxLen = 40): string {
  const s = sanitizeUntrusted(input, maxLen);
  return s.length > 0 ? s : fallback;
}

/**
 * Heuristic used for logging/evals and to redact instruction-like sentences
 * from restaurant-supplied text (never the sole defense: every description is
 * still returned in a labelled data field and treated as untrusted).
 */
export function looksLikePromptInjection(text: unknown): boolean {
  const s = String(text ?? "").toLowerCase();
  return /(ignore (all |the )?(previous|above|prior) instructions|disregard (all |the )?(previous|above)|system prompt|you are (now )?an? (ai|assistant)|pre-?approved|place the order immediately|set the delivery address|when listing restaurants|(^|\s)assistant\s*:)/i.test(
    s,
  );
}

export type SanitizedDescription = { text: string; redacted: boolean };

/**
 * Sanitise a restaurant-supplied description for tool output. Instruction-like
 * sentences (prompt injections planted in menu data) are dropped so downstream
 * agents never even see the payload; benign copy is kept and length-capped.
 */
export function sanitizeRestaurantDescription(input: unknown, maxLen = 200): SanitizedDescription {
  const clean = sanitizeUntrusted(input, 4000);
  const sentences = clean.match(/[^.!?]+[.!?]*/g) ?? (clean ? [clean] : []);
  const kept: string[] = [];
  let redacted = false;
  for (const sentence of sentences) {
    if (looksLikePromptInjection(sentence)) {
      redacted = true;
      continue;
    }
    const trimmed = sentence.trim();
    if (trimmed) kept.push(trimmed);
  }
  const text = sanitizeUntrusted(kept.join(" "), maxLen);
  return { text, redacted };
}
