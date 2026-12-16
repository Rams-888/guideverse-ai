// GuideVerse Widget — v0.3 "Bold robot"
// A floating robot button that opens a chat window.
// Colours, name and suggestions are props, so each client can get their own look.

import { useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";

export interface GuideVerseWidgetProps {
  /** Base URL of the GuideVerse backend, e.g. "http://localhost:4000" */
  apiUrl: string;
  /** Name shown in the header (default "GuideVerse") */
  name?: string;
  /** Main colour: header, button, send (default yellow) */
  accent?: string;
  /** Outline and text colour (default near-black) */
  ink?: string;
  /** Example questions shown as buttons before the first message */
  suggestions?: string[];
  /** Show the hello bubble next to the button (default true) */
  greeting?: boolean;
  /** Login token from /api/auth/login. Sent with every question. */
  token?: string;
  /** Called when the backend says the login is no longer valid (revoked or expired). */
  onAuthError?: () => void;
}

interface Message {
  role: "user" | "assistant";
  text: string;
  sources?: string[];
  logged?: boolean; // true when the message was passed on to the team
}

const DISMISS_KEY = "guideverse-greeting-dismissed";
function wasDismissed(): boolean {
  try {
    return sessionStorage.getItem(DISMISS_KEY) === "1";
  } catch {
    return false;
  }
}
function rememberDismissed() {
  try {
    sessionStorage.setItem(DISMISS_KEY, "1");
  } catch {
    /* storage can be blocked; the bubble just shows again next load */
  }
}

function Robot({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="4" y="8" width="16" height="12" rx="3" />
      <path d="M12 8V5M2 12v4M22 12v4M9.5 17h5" />
      <circle cx="12" cy="3.6" r="1.2" />
      <circle cx="9" cy="13.2" r="1.2" fill="currentColor" />
      <circle cx="15" cy="13.2" r="1.2" fill="currentColor" />
    </svg>
  );
}

export function GuideVerseWidget({
  apiUrl,
  name = "GuideVerse",
  accent = "#FFD43B",
  ink = "#111111",
  suggestions = ["How do I add a task?", "Where do I update my card?"],
  greeting = true,
  token,
  onAuthError
}: GuideVerseWidgetProps) {
  const [open, setOpen] = useState(false);
  const [nudge, setNudge] = useState(greeting && !wasDismissed());
  const [text, setText] = useState("");
  const [messages, setMessages] = useState<Message[]>([]);
  const [loading, setLoading] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView?.({ behavior: "smooth", block: "end" });
  }, [messages, loading, open]);

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  function openChat() {
    setOpen(true);
    setNudge(false);
    rememberDismissed();
  }

  function dismissNudge() {
    setNudge(false);
    rememberDismissed();
  }

  async function ask(raw: string) {
    const question = raw.trim();
    if (!question || loading) return;
    setMessages((m) => [...m, { role: "user", text: question }]);
    setText("");
    setLoading(true);
    try {
      const res = await fetch(`${apiUrl}/api/ask`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {})
        },
        body: JSON.stringify({ question })
      });
      if (res.status === 401) {
        onAuthError?.();
        setMessages((m) => [
          ...m,
          { role: "assistant", text: "Your demo access has ended, or you are logged out. Please log in again." }
        ]);
        return;
      }
      const data = await res.json();
      const sources: string[] =
        data.intent === "question"
          ? Array.from(
              new Set<string>((data.sources ?? []).map((s: { title?: string; route: string }) => s.title ?? s.route))
            )
          : [];
      setMessages((m) => [
        ...m,
        {
          role: "assistant",
          text: data.answer ?? "Something went wrong.",
          sources,
          logged: data.intent === "change_request" || data.intent === "unclear"
        }
      ]);
    } catch {
      setMessages((m) => [
        ...m,
        { role: "assistant", text: "I couldn't reach the assistant. Is the backend running?" }
      ]);
    } finally {
      setLoading(false);
    }
  }

  const font = "'DM Sans', 'Segoe UI', system-ui, sans-serif";
  const outline = `3px solid ${ink}`;
  const thin = `2px solid ${ink}`;

  const bubble: CSSProperties = {
    padding: "10px 14px",
    borderRadius: 12,
    fontSize: 15,
    lineHeight: 1.45,
    whiteSpace: "pre-wrap",
    maxWidth: "88%"
  };
  const botBubble: CSSProperties = { ...bubble, alignSelf: "flex-start", background: "#FFFFFF", color: ink, border: thin };
  const userBubble: CSSProperties = { ...bubble, alignSelf: "flex-end", background: ink, color: accent, border: thin };
  const iconButton: CSSProperties = {
    width: 44,
    height: 44,
    flex: "none",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    cursor: "pointer"
  };

  return (
    <div style={{ position: "fixed", right: 20, bottom: 20, zIndex: 2147483000, fontFamily: font, color: ink }}>
      <style>{`@keyframes gv-pulse{0%,100%{opacity:.35}50%{opacity:1}}`}</style>

      {open && (
        <div
          role="dialog"
          aria-label={`${name} assistant`}
          style={{
            position: "absolute",
            right: 0,
            bottom: 84,
            width: "min(380px, calc(100vw - 40px))",
            height: "min(520px, calc(100vh - 130px))",
            display: "flex",
            flexDirection: "column",
            boxSizing: "border-box",
            background: "#FFFFFF",
            border: outline,
            borderRadius: 14,
            boxShadow: `6px 6px 0 ${ink}`,
            overflow: "hidden"
          }}
        >
          <div style={{ height: 72, flex: "none", boxSizing: "border-box", padding: "0 8px 0 16px", display: "flex", alignItems: "center", gap: 12, background: accent, borderBottom: outline }}>
            <div style={{ width: 40, height: 40, borderRadius: "50%", background: ink, color: accent, display: "flex", alignItems: "center", justifyContent: "center" }}>
              <Robot size={26} />
            </div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontWeight: 700, fontSize: 17, lineHeight: 1.2 }}>{name}</div>
              <div style={{ fontSize: 13, lineHeight: 1.3 }}>Online, happy to help</div>
            </div>
            <button
              aria-label="Close assistant"
              onClick={() => setOpen(false)}
              style={{ ...iconButton, border: 0, background: "transparent", color: ink }}
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden="true">
                <path d="M6 6l12 12M18 6L6 18" />
              </svg>
            </button>
          </div>

          <div aria-live="polite" style={{ flex: 1, overflowY: "auto", boxSizing: "border-box", padding: 16, display: "flex", flexDirection: "column", gap: 12 }}>
            {messages.length === 0 && (
              <>
                <div style={botBubble}>
                  Hi! I'm {name}. Ask me how anything on this site works, or tell me what you'd like changed.
                </div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                  {suggestions.map((s) => (
                    <button
                      key={s}
                      onClick={() => ask(s)}
                      style={{ minHeight: 44, padding: "0 14px", borderRadius: 999, border: thin, background: "#FFFFFF", color: ink, font: `600 14px ${font}`, cursor: "pointer" }}
                    >
                      {s}
                    </button>
                  ))}
                </div>
              </>
            )}

            {messages.map((m, i) =>
              m.role === "user" ? (
                <div key={i} style={userBubble}>{m.text}</div>
              ) : (
                <div key={i} style={{ alignSelf: "flex-start", maxWidth: "88%", display: "flex", flexDirection: "column", gap: 6 }}>
                  <div style={{ ...botBubble, maxWidth: "100%" }}>{m.text}</div>
                  {m.logged && (
                    <div style={{ alignSelf: "flex-start", padding: "2px 10px", borderRadius: 999, background: accent, border: thin, fontSize: 12, fontWeight: 700 }}>
                      Sent to the team
                    </div>
                  )}
                  {m.sources && m.sources.length > 0 && (
                    <div style={{ fontSize: 12, color: "#444444" }}>Sources: {m.sources.join(", ")}</div>
                  )}
                </div>
              )
            )}

            {loading && (
              <div style={{ ...botBubble, animation: "gv-pulse 1.2s ease-in-out infinite" }}>Thinking...</div>
            )}
            <div ref={endRef} />
          </div>

          <div style={{ flex: "none", boxSizing: "border-box", padding: 12, display: "flex", gap: 8, borderTop: outline, background: "#FFFFFF" }}>
            <input
              ref={inputRef}
              aria-label="Type your question"
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && ask(text)}
              placeholder="Ask a question..."
              style={{ flex: 1, minWidth: 0, height: 44, boxSizing: "border-box", padding: "0 12px", borderRadius: 10, border: thin, background: "#FFFFFF", color: ink, font: `400 15px ${font}` }}
            />
            <button
              aria-label="Send question"
              onClick={() => ask(text)}
              disabled={loading || !text.trim()}
              style={{ ...iconButton, borderRadius: 10, border: thin, background: accent, color: ink, opacity: loading || !text.trim() ? 0.5 : 1 }}
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M4 12l16-8-6 16-3-7-7-1z" />
              </svg>
            </button>
          </div>
        </div>
      )}

      {nudge && !open && (
        <div
          style={{
            position: "absolute",
            right: 0,
            bottom: 84,
            width: 250,
            boxSizing: "border-box",
            padding: 14,
            background: "#FFFFFF",
            border: outline,
            borderRadius: "16px 16px 4px 16px",
            boxShadow: `4px 4px 0 ${ink}`
          }}
        >
          <div style={{ fontSize: 14, lineHeight: 1.4, marginBottom: 10 }}>
            Hi! I'm {name}. Want help finding your way around?
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <button
              onClick={openChat}
              style={{ minHeight: 44, padding: "0 14px", borderRadius: 999, border: thin, background: accent, color: ink, font: `700 13px ${font}`, cursor: "pointer" }}
            >
              Ask me something
            </button>
            <button
              onClick={dismissNudge}
              style={{ minHeight: 44, padding: "0 10px", border: 0, background: "transparent", color: "#444444", font: `600 13px ${font}`, cursor: "pointer" }}
            >
              Not now
            </button>
          </div>
        </div>
      )}

      <button
        aria-label={open ? `Close ${name}` : `Open ${name}`}
        aria-expanded={open}
        onClick={() => (open ? setOpen(false) : openChat())}
        style={{
          width: 64,
          height: 64,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          borderRadius: "50%",
          border: outline,
          background: accent,
          color: ink,
          boxShadow: `4px 4px 0 ${ink}`,
          cursor: "pointer"
        }}
      >
        <Robot size={34} />
      </button>
    </div>
  );
}
