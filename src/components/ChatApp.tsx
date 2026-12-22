"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { CartView } from "@/lib/commerce/cart";
import type { OrderDTO } from "@/lib/commerce/orders";
import type { SuggestionsResult, SuggestionCard } from "@/lib/commerce/suggestions";
import { apiFetch, apiPost, ApiRequestError, describeError } from "@/lib/client/api";
import { bucketLabel, rupeesFromPaise } from "@/lib/client/format";
import {
  messageText,
  parseUiMessageStream,
  toRequestMessages,
  type ChatMessage,
  type ChatPart,
} from "@/lib/client/stream";
import { useVoice } from "@/lib/client/use-voice";
import { CartPanel } from "./CartPanel";
import { OrderTracker } from "./OrderTracker";
import { RichText } from "./RichText";
import { Spark } from "./Brand";
import { ToolTrace } from "./ToolTrace";

type ChatProfile = {
  diet: string;
  allergens: string[];
  city: string;
  budgetPaise: number;
};

const STORAGE_KEY = "twiggy.genie.v1";

const QUICK_PROMPTS = [
  "Suggest something for right now",
  "What's my usual?",
  "Show me biryani under ₹250",
  "I want something spicy and veg",
];

const CART_TOOLS = new Set([
  "add_to_cart",
  "view_cart",
  "update_cart_item",
  "remove_from_cart",
  "clear_cart",
]);

function newId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `id_${Math.random().toString(36).slice(2)}_${Date.now().toString(36)}`;
}

function firstName(name: string | null): string {
  return (name ?? "").trim().split(/\s+/)[0] || "there";
}

type StoredChat = {
  conversationId: string;
  messages: ChatMessage[];
  language: "english" | "hinglish";
  speakReplies: boolean;
};

function loadStored(): StoredChat | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredChat>;
    if (!parsed || typeof parsed !== "object") return null;
    const messages = Array.isArray(parsed.messages)
      ? parsed.messages.filter(
          (m): m is ChatMessage =>
            Boolean(m) &&
            typeof m === "object" &&
            (m.role === "user" || m.role === "assistant") &&
            typeof m.id === "string" &&
            Array.isArray(m.parts),
        )
      : [];
    return {
      conversationId:
        typeof parsed.conversationId === "string" && /^[A-Za-z0-9_-]{6,80}$/.test(parsed.conversationId)
          ? parsed.conversationId
          : newId(),
      messages,
      language: parsed.language === "hinglish" ? "hinglish" : "english",
      speakReplies: parsed.speakReplies === true,
    };
  } catch {
    return null;
  }
}

export function ChatApp({
  user,
  profile,
}: {
  user: { name: string | null; email: string | null };
  profile: ChatProfile;
}) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [conversationId, setConversationId] = useState(() => newId());
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [streaming, setStreaming] = useState<ChatMessage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [language, setLanguage] = useState<"english" | "hinglish">("english");
  const [speakReplies, setSpeakReplies] = useState(false);
  const [hydrated, setHydrated] = useState(false);
  const [cart, setCart] = useState<CartView | null>(null);
  const [cartLoading, setCartLoading] = useState(true);
  const [cartError, setCartError] = useState<string | null>(null);
  const [cartOpen, setCartOpen] = useState(false);
  const [lastOrder, setLastOrder] = useState<OrderDTO | null>(null);
  const [suggestions, setSuggestions] = useState<SuggestionsResult | null>(null);
  const [addingId, setAddingId] = useState<string | null>(null);
  const [suggestionError, setSuggestionError] = useState<string | null>(null);

  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const streamingRef = useRef<ChatMessage | null>(null);

  const voice = useVoice({
    language,
    onFinalTranscript: (text) => setInput((prev) => (prev.trim() ? `${prev.trim()} ${text}` : text)),
  });

  const refreshCart = useCallback(async () => {
    setCartLoading(true);
    try {
      const fresh = await apiFetch<CartView>("/api/cart");
      setCart(fresh);
      setCartError(null);
    } catch (err) {
      setCartError(describeError(err));
    } finally {
      setCartLoading(false);
    }
  }, []);

  useEffect(() => {
    const stored = loadStored();
    if (stored) {
      setMessages(stored.messages);
      setConversationId(stored.conversationId);
      setLanguage(stored.language);
      setSpeakReplies(stored.speakReplies);
    }
    setHydrated(true);
    void refreshCart();
    apiFetch<SuggestionsResult>("/api/suggestions?limit=5")
      .then(setSuggestions)
      .catch(() => setSuggestions(null));
    return () => {
      abortRef.current?.abort();
    };
  }, [refreshCart]);

  useEffect(() => {
    if (!hydrated) return;
    try {
      const payload: StoredChat = { conversationId, messages, language, speakReplies };
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Storage can be full or blocked; chat still works without it.
    }
  }, [hydrated, conversationId, messages, language, speakReplies]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ block: "end", behavior: "smooth" });
  }, [messages, streaming, lastOrder]);

  useEffect(() => {
    if (!cartOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setCartOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [cartOpen]);

  const handleToolResult = useCallback(
    (toolName: string, output: unknown, isError: boolean) => {
      if (CART_TOOLS.has(toolName)) void refreshCart();
      if (toolName === "place_order" && !isError && output && typeof output === "object" && "order_id" in output) {
        setLastOrder(output as OrderDTO);
        void refreshCart();
      }
    },
    [refreshCart],
  );

  const updateStreaming = useCallback((parts: ChatPart[]) => {
    setStreaming((prev) => {
      if (!prev) return prev;
      const next: ChatMessage = { ...prev, parts };
      streamingRef.current = next;
      return next;
    });
  }, []);

  async function sendMessage(raw?: string) {
    const text = (raw ?? input).trim();
    if (!text || sending) return;
    if (voice.listening) voice.stopListening();

    const userMessage: ChatMessage = {
      id: newId(),
      role: "user",
      parts: [{ type: "text", text }],
      createdAt: Date.now(),
    };
    const nextMessages = [...messages, userMessage];
    setMessages(nextMessages);
    setInput("");
    setError(null);
    setSuggestionError(null);
    setLastOrder(null);
    setSending(true);

    const placeholder: ChatMessage = { id: newId(), role: "assistant", parts: [], createdAt: Date.now() };
    setStreaming(placeholder);
    streamingRef.current = placeholder;

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: toRequestMessages(nextMessages),
          conversationId,
          language,
        }),
        signal: controller.signal,
      });
      if (!res.ok) {
        let code = `HTTP_${res.status}`;
        let message = `Genie is unavailable right now (${res.status}).`;
        try {
          const body = (await res.json()) as { error?: { code?: string; message?: string } };
          code = body.error?.code ?? code;
          message = body.error?.message ?? message;
        } catch {
          // ignore
        }
        throw new ApiRequestError(code, message, res.status);
      }

      const parsed = await parseUiMessageStream(res, {
        onToolResult: handleToolResult,
        onUpdate: updateStreaming,
      });
      if (parsed.message.parts.length > 0) {
        setMessages((prev) => [...prev, parsed.message]);
        if (speakReplies) {
          const spoken = messageText(parsed.message);
          if (spoken) voice.speak(spoken);
        }
      }
      if (parsed.errorText) setError(parsed.errorText);
    } catch (err) {
      const partial = streamingRef.current;
      if (partial && partial.parts.length > 0) {
        setMessages((prev) => [...prev, partial]);
      }
      const aborted = err instanceof DOMException && err.name === "AbortError";
      if (!aborted) setError(describeError(err));
    } finally {
      setSending(false);
      setStreaming(null);
      streamingRef.current = null;
      abortRef.current = null;
      requestAnimationFrame(() => textareaRef.current?.focus());
    }
  }

  function stop() {
    abortRef.current?.abort();
  }

  function newChat() {
    abortRef.current?.abort();
    setMessages([]);
    setStreaming(null);
    streamingRef.current = null;
    setLastOrder(null);
    setError(null);
    setSuggestionError(null);
    setConversationId(newId());
    setInput("");
    setHydrated(true);
  }

  async function addSuggestion(card: SuggestionCard) {
    setAddingId(card.dish_id);
    setSuggestionError(null);
    try {
      const updated = await apiPost<CartView>("/api/cart/items", { dish_id: card.dish_id, quantity: 1 });
      setCart(updated);
      setLastOrder(null);
    } catch (err) {
      setSuggestionError(describeError(err));
    } finally {
      setAddingId(null);
    }
  }

  function resizeTextarea() {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 150)}px`;
  }

  const chips = [
    profile.diet === "veg" ? "Vegetarian" : profile.diet === "jain" ? "Jain" : "Non-veg",
    profile.allergens.length > 0 ? `no ${profile.allergens.map((a) => a.replace(/_/g, " ")).join(", ")}` : "no allergies listed",
    profile.city,
    `budget ₹${Math.round(profile.budgetPaise / 100)}`,
  ];

  const mobileCartCount = cart?.item_count ?? 0;

  return (
    <div className="mx-auto flex h-[calc(100dvh-99px)] w-full max-w-6xl sm:h-[calc(100dvh-58px)]">
      <section className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="flex flex-wrap items-center gap-2 border-b border-ink/15 px-4 py-2.5 sm:px-6">
          <div className="flex items-baseline gap-2">
            <h1 className="font-display text-xl font-semibold leading-none">Genie</h1>
            <span className="text-xs text-ink-soft">
              {suggestions
                ? `${bucketLabel(suggestions.time_bucket)}${suggestions.weather ? ` · ${Math.round(suggestions.weather.temperature_c)}°C` : ""}`
                : "ready when you are"}
            </span>
          </div>
          <div className="ml-auto flex flex-wrap items-center gap-1.5">
            <div className="flex items-center rounded-md border-[1.5px] border-ink/30 p-0.5 text-xs font-semibold" role="group" aria-label="Reply language">
              <button
                type="button"
                onClick={() => setLanguage("english")}
                className={`rounded px-2 py-1 ${language === "english" ? "bg-ink text-paper" : "text-ink-soft hover:text-ink"}`}
                aria-pressed={language === "english"}
              >
                EN
              </button>
              <button
                type="button"
                onClick={() => setLanguage("hinglish")}
                className={`rounded px-2 py-1 ${language === "hinglish" ? "bg-ink text-paper" : "text-ink-soft hover:text-ink"}`}
                aria-pressed={language === "hinglish"}
              >
                Hinglish
              </button>
            </div>
            {voice.ttsSupported ? (
              <button
                type="button"
                onClick={() => {
                  if (voice.speaking) voice.stopSpeaking();
                  setSpeakReplies((v) => !v);
                }}
                className={`btn-sm ${speakReplies ? "btn-marigold" : "btn-outline"}`}
                aria-pressed={speakReplies}
                title={voice.speaking ? "Stop reading replies" : "Read replies aloud"}
              >
                {voice.speaking ? "Stop reading" : speakReplies ? "Reading on" : "Read aloud"}
              </button>
            ) : null}
            <button type="button" onClick={newChat} className="btn-outline btn-sm">
              New chat
            </button>
            <button type="button" onClick={() => setCartOpen(true)} className="btn-outline btn-sm lg:hidden">
              Slip{mobileCartCount > 0 ? ` (${mobileCartCount})` : ""}
            </button>
          </div>
        </div>

        <div className="scroll-slim min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-6">
          {messages.length === 0 && !streaming ? (
            <div className="mx-auto max-w-2xl">
              <span className="chip-pista">Twiggy Genie</span>
              <h2 className="mt-3 font-display text-3xl font-semibold leading-tight tracking-tight sm:text-4xl">
                Hi {firstName(user.name)}. What are you craving?
              </h2>
              <p className="mt-2 max-w-xl text-[15px] leading-relaxed text-ink-soft">
                Tell me a dish, a mood or a budget. I&apos;ll search real kitchens, check your allergies and diet in code, and
                put everything on your order slip — nothing is placed without your yes.
              </p>
              <div className="mt-3 flex flex-wrap gap-1.5">
                {chips.map((chip) => (
                  <span key={chip} className="chip">
                    {chip}
                  </span>
                ))}
              </div>

              {suggestions && suggestions.cards.length > 0 ? (
                <div className="mt-6">
                  <div className="flex items-baseline gap-2">
                    <h3 className="font-display text-lg font-semibold">Good right now</h3>
                    <span className="text-xs text-ink-soft">
                      {suggestions.weather
                        ? `${suggestions.weather.bucket} in ${suggestions.city} · ${suggestions.time_window}`
                        : suggestions.time_window}
                    </span>
                  </div>
                  <div className="mt-2 flex gap-2.5 overflow-x-auto pb-3 scroll-slim">
                    {suggestions.cards.slice(0, 5).map((card) => (
                      <article key={`${card.dish_id}-${card.restaurant_id}`} className="slip-soft flex w-[248px] shrink-0 flex-col p-3">
                        <p className="font-semibold leading-snug">{card.title}</p>
                        <p className="mt-0.5 text-xs leading-snug text-ink-soft">{card.reason}</p>
                        <p className="mt-2 text-xs text-ink-soft">
                          {card.restaurant_name} · {card.eta_minutes} min
                        </p>
                        <div className="mt-auto flex items-center gap-2 pt-3">
                          <span className="text-sm font-semibold tabular-nums">{rupeesFromPaise(card.price_paise)}</span>
                          <button
                            type="button"
                            onClick={() => addSuggestion(card)}
                            disabled={addingId === card.dish_id}
                            className="btn-primary btn-sm ml-auto"
                          >
                            {addingId === card.dish_id ? "Adding…" : "Add"}
                          </button>
                          <button
                            type="button"
                            onClick={() => sendMessage(`Tell me more about ${card.title} from ${card.restaurant_name}`)}
                            disabled={sending}
                            className="btn-ghost btn-sm"
                          >
                            Ask
                          </button>
                        </div>
                      </article>
                    ))}
                  </div>
                  {suggestionError ? (
                    <p className="mt-1 rounded-md border border-chilli/30 bg-chilli/[0.06] px-2.5 py-1.5 text-xs text-chilli">
                      {suggestionError}
                    </p>
                  ) : null}
                </div>
              ) : null}

              <div className="mt-5 flex flex-wrap gap-2">
                {QUICK_PROMPTS.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    onClick={() => sendMessage(prompt)}
                    className="rounded-full border-[1.5px] border-ink/25 bg-paper px-3 py-1.5 text-left text-xs font-medium text-ink transition-colors hover:border-ink hover:bg-ink/5"
                  >
                    {prompt}
                  </button>
                ))}
              </div>

              {lastOrder ? (
                <div className="mt-6">
                  <p className="mb-1.5 text-xs font-semibold text-ink-soft">Just placed</p>
                  <OrderTracker initial={lastOrder} compact />
                </div>
              ) : null}
            </div>
          ) : (
            <div className="mx-auto max-w-3xl space-y-5">
              {messages.map((message) => (
                <MessageView key={message.id} message={message} />
              ))}

              {streaming ? <MessageView message={streaming} live /> : null}

              {error ? (
                <div className="rounded-slip border-[1.5px] border-chilli/40 bg-chilli/[0.06] px-3.5 py-2.5 text-sm text-chilli" role="alert">
                  <p className="font-semibold">Genie couldn&apos;t finish that.</p>
                  <p className="mt-0.5">{error}</p>
                  <button type="button" onClick={() => setError(null)} className="mt-1.5 text-xs font-semibold underline underline-offset-2">
                    Dismiss
                  </button>
                </div>
              ) : null}

              {lastOrder ? (
                <div className="pt-1">
                  <p className="mb-1.5 text-xs font-semibold text-ink-soft">Just placed</p>
                  <OrderTracker initial={lastOrder} compact />
                </div>
              ) : null}
              <div ref={messagesEndRef} />
            </div>
          )}
        </div>

        <div className="border-t border-ink/15 bg-paper px-4 pb-3 pt-2.5 sm:px-6">
          {voice.listening || voice.interim ? (
            <p className="mb-1.5 flex items-center gap-2 text-xs text-ink-soft">
              <span className="size-2 animate-pulse rounded-full bg-chilli" aria-hidden="true" />
              {voice.interim ? `Hearing: ${voice.interim}` : "Listening… speak, then pause."}
            </p>
          ) : null}
          {voice.error ? (
            <p className="mb-1.5 text-xs text-chilli" role="status">
              {voice.error}{" "}
              <button type="button" onClick={voice.clearError} className="underline underline-offset-2">
                Dismiss
              </button>
            </p>
          ) : null}
          <div className="slip flex items-end gap-2 p-2">
            <button
              type="button"
              onClick={() => (voice.listening ? voice.stopListening() : voice.startListening())}
              disabled={!voice.supported || sending}
              className={`grid size-9 shrink-0 place-items-center rounded-md border-[1.5px] ${
                voice.listening ? "border-chilli bg-chilli/10 text-chilli" : "border-ink/25 text-ink hover:border-ink"
              } disabled:opacity-40`}
              aria-label={voice.listening ? "Stop voice input" : "Speak your order"}
              title={voice.supported ? "Speak your order" : "Voice input is not supported in this browser"}
            >
              <svg viewBox="0 0 20 20" className="size-4" fill="none" aria-hidden="true">
                <path d="M10 12.5a3 3 0 0 0 3-3v-4a3 3 0 1 0-6 0v4a3 3 0 0 0 3 3Z" stroke="currentColor" strokeWidth="1.6" />
                <path d="M4.5 9.5v.5a5.5 5.5 0 0 0 11 0v-.5M10 15.5V18" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
              </svg>
            </button>
            <textarea
              ref={textareaRef}
              value={input}
              onChange={(e) => {
                setInput(e.target.value);
                resizeTextarea();
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void sendMessage();
                }
              }}
              rows={1}
              placeholder={language === "hinglish" ? "Kya khaana hai? Likh ya bol do" : "Ask for a dish, mood or budget"}
              className="max-h-[150px] min-h-[36px] flex-1 resize-none bg-transparent px-1 py-1.5 text-[15px] leading-snug outline-none placeholder:text-ink-soft/60"
              aria-label="Message Genie"
            />
            {sending ? (
              <button type="button" onClick={stop} className="btn-danger btn-sm h-9 shrink-0">
                Stop
              </button>
            ) : (
              <button type="button" onClick={() => void sendMessage()} disabled={!input.trim()} className="btn-primary h-9 shrink-0 px-3.5">
                Send
              </button>
            )}
          </div>
          <p className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-ink-soft">
            <span>Enter to send · Shift+Enter for a new line</span>
            {!voice.supported ? <span>· Voice input needs Chrome, Edge or Safari</span> : null}
            {language === "hinglish" ? <span>· Genie will reply in Hinglish</span> : null}
          </p>
        </div>
      </section>

      <div className="hidden w-[360px] shrink-0 border-l-[1.5px] border-ink lg:flex lg:flex-col">
        <CartPanel
          cart={cart}
          loading={cartLoading}
          error={cartError}
          lastOrder={lastOrder}
          onCartUpdated={setCart}
          onRefresh={() => void refreshCart()}
          onPlaced={(order) => {
            setLastOrder(order);
            void refreshCart();
          }}
        />
      </div>

      {cartOpen ? (
        <div className="fixed inset-0 z-40 lg:hidden">
          <button
            type="button"
            aria-label="Close cart"
            onClick={() => setCartOpen(false)}
            className="absolute inset-0 bg-ink/35"
          />
          <div className="absolute inset-y-0 right-0 flex w-[min(92vw,380px)] flex-col border-l-[1.5px] border-ink bg-paper shadow-lift">
            <CartPanel
              cart={cart}
              loading={cartLoading}
              error={cartError}
              lastOrder={lastOrder}
              onCartUpdated={setCart}
              onRefresh={() => void refreshCart()}
              onPlaced={(order) => {
                setLastOrder(order);
                void refreshCart();
                setCartOpen(false);
              }}
              onClose={() => setCartOpen(false)}
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}

function MessageView({ message, live = false }: { message: ChatMessage; live?: boolean }) {
  const isUser = message.role === "user";
  const lastTextIndex = message.parts.reduce((last, part, index) => (part.type === "text" ? index : last), -1);

  if (isUser) {
    return (
      <div className="flex justify-end">
        <div className="max-w-[85%] rounded-2xl rounded-br-sm border-[1.5px] border-ink bg-ink px-3.5 py-2.5 text-paper">
          <RichText text={messageText(message)} />
        </div>
      </div>
    );
  }

  return (
    <div className="flex gap-2.5">
      <span className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-full border-[1.5px] border-ink bg-marigold">
        <Spark className="size-3.5" />
      </span>
      <div className="min-w-0 flex-1 space-y-2.5">
        {message.parts.length === 0 && live ? (
          <p className="flex items-center gap-2 py-1 text-sm text-ink-soft">
            <span className="flex gap-1" aria-hidden="true">
              <span className="size-1.5 animate-bounce rounded-full bg-ink/50 [animation-delay:-0.2s]" />
              <span className="size-1.5 animate-bounce rounded-full bg-ink/50 [animation-delay:-0.1s]" />
              <span className="size-1.5 animate-bounce rounded-full bg-ink/50" />
            </span>
            Genie is checking menus and guardrails…
          </p>
        ) : null}
        {message.parts.map((part, index) => {
          if (part.type === "text") {
            return (
              <div key={`text-${index}`} className="max-w-[65ch]">
                <RichText text={part.text} />
                {live && index === lastTextIndex ? (
                  <span className="ml-0.5 inline-block h-3.5 w-[2px] animate-pulse bg-ink align-[-2px]" aria-hidden="true" />
                ) : null}
              </div>
            );
          }
          return <ToolTrace key={part.toolCallId} part={part} />;
        })}
      </div>
    </div>
  );
}
