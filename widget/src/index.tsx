// GuideVerse Widget — v0.4 "Bold robot" with guided tour and voice
// A floating robot button that opens a chat window, can walk a visitor through
// the site out loud (browser speech), and can listen to spoken questions.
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
  /** Login token from /api/auth/login. Sent with every request. */
  token?: string;
  /** Called when the backend says the login is no longer valid (revoked or expired). */
  onAuthError?: () => void;
  /** Pages to visit on the guided tour, in order, e.g. ["/dashboard", "/tasks"]. Turns the tour on. */
  tourRoutes?: string[];
  /** How to move to another page (e.g. React Router's navigate). Default: browser history. */
  onNavigate?: (route: string) => void;
}

interface Message {
  role: "user" | "assistant";
  text: string;
  sources?: string[];
  logged?: boolean; // true when the message was passed on to the team
  report?: { id: string; title: string }; // a report ready to download
}

interface TourStep {
  route: string;
  name: string;
  about: string;
}

interface Box {
  top: number;
  left: number;
  width: number;
  height: number;
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------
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

const hasSpeech = () => typeof window !== "undefined" && "speechSynthesis" in window;

function speak(text: string, onEnd?: () => void) {
  if (!hasSpeech()) return;
  window.speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = "en-US";
  u.rate = 1;
  u.onend = () => onEnd?.();
  u.onerror = () => onEnd?.();
  window.speechSynthesis.speak(u);
}
function stopSpeaking() {
  if (hasSpeech()) window.speechSynthesis.cancel();
}

// Speech recognition is "webkitSpeechRecognition" in Chrome and Edge.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function recognitionClass(): any {
  if (typeof window === "undefined") return null;
  const w = window as unknown as Record<string, unknown>;
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

function joinList(items: string[]): string {
  if (items.length <= 1) return items.join("");
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(", ")}, and ${items[items.length - 1]}`;
}

// ---------------------------------------------------------------------------
// Tour helpers: find everything a visitor can use on the page, and explain it
// ---------------------------------------------------------------------------
type StopKind = "button" | "link" | "input" | "checkbox" | "question";

interface Stop {
  label: string;
  kind: StopKind;
  el: HTMLElement;
  repeated: boolean; // the same control appears on several rows (e.g. a Delete button per item)
  section: string; // nearest heading above it, e.g. "Profile"
}

const STOP_SELECTOR =
  "button, a[href], [role=button], summary, select, textarea, input:not([type=hidden]):not([type=submit]):not([type=button])";

const clean = (t: string | null | undefined) => (t ?? "").replace(/\s+/g, " ").trim();

function fieldLabel(el: HTMLElement): string {
  const aria = el.getAttribute("aria-label");
  if (aria) return clean(aria);
  if (el.id) {
    const l = document.querySelector(`label[for="${el.id.replace(/"/g, '\\"')}"]`);
    if (l?.textContent) return clean(l.textContent);
  }
  const wrap = el.closest("label");
  if (wrap?.textContent) return clean(wrap.textContent);
  return clean(el.getAttribute("placeholder") || el.getAttribute("name"));
}

function sectionOf(el: HTMLElement): string {
  let node: HTMLElement | null = el;
  while (node && node !== document.body) {
    let sib = node.previousElementSibling as HTMLElement | null;
    while (sib) {
      const h = sib.matches("h1,h2,h3,h4") ? sib : sib.querySelector("h2,h3,h4");
      if (h?.textContent) return clean(h.textContent);
      sib = sib.previousElementSibling as HTMLElement | null;
    }
    node = node.parentElement;
  }
  return "";
}

// Everything on screen a visitor can click, type into or open, in reading order.
function collectStops(): Stop[] {
  const stops: Stop[] = [];
  const counts = new Map<string, number>();
  document.querySelectorAll<HTMLElement>(STOP_SELECTOR).forEach((el) => {
    if (el.closest("[data-guideverse-ignore]")) return;
    if (el.getClientRects().length === 0) return;
    const tag = el.tagName;
    let kind: StopKind;
    let label: string;
    if (tag === "SUMMARY") {
      kind = "question";
      label = clean(el.textContent);
    } else if (tag === "A") {
      kind = "link";
      label = clean(el.getAttribute("aria-label") || el.textContent);
    } else if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") {
      const type = (el as HTMLInputElement).type;
      kind = type === "checkbox" || type === "radio" ? "checkbox" : "input";
      label = fieldLabel(el);
    } else {
      kind = "button";
      label = clean(el.getAttribute("aria-label") || el.textContent);
    }
    if (!label) return;
    const key = `${kind}:${label}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
    if ((counts.get(key) ?? 0) > 1) return; // explain each kind of control once
    stops.push({ label, kind, el, repeated: false, section: sectionOf(el) });
  });
  stops.forEach((s) => {
    s.repeated = (counts.get(`${s.kind}:${s.label}`) ?? 0) > 1;
  });
  return stops;
}

// The saved element can be replaced when the page re-renders; find it again by its label.
function resolveStop(stop: Stop): HTMLElement | null {
  if (stop.el.isConnected) return stop.el;
  return collectStops().find((s) => s.kind === stop.kind && s.label === stop.label)?.el ?? null;
}

function explainButton(label: string, repeated: boolean): string {
  const words = label.split(" ");
  const first = words[0].toLowerCase();
  const rest = words.slice(1).join(" ").replace(/^(a|an|the|your)\s+/i, "");
  switch (first) {
    case "add":
    case "create":
    case "new":
      return `adds a new ${rest || "item"}`;
    case "delete":
      return "deletes that item";
    case "remove":
      return "takes that item away";
    case "save":
      return rest ? `saves what you changed in your ${rest}` : "saves what you changed";
    case "update":
      return `saves your new ${rest || "details"}`;
    case "change":
      return `changes your ${rest || "details"} to what you typed`;
    case "cancel":
      return `cancels your ${rest || "request"}`;
    case "mark":
      return `marks it as ${rest || "done"}`;
    case "reopen":
      return "brings a finished item back";
    case "subscribe":
      return `starts your ${rest.replace(/^to\s+/i, "") || "new"} subscription`;
    case "show":
    case "open":
    case "view":
    case "see":
      return `opens ${rest || "more details"}`;
    case "submit":
    case "send":
      return "sends what you filled in";
    default:
      return repeated ? "is a button next to each item" : "is a button you can click";
  }
}

function stopLine(stop: Stop, previousSection: string, pageName: string): string {
  const label = stop.label.replace(/[.:]+$/, "");
  const sectionNote =
    stop.section && stop.section.toLowerCase() !== pageName.toLowerCase() && stop.section !== previousSection
      ? `${stop.section} section. `
      : "";
  const each = stop.repeated ? "Next to each item: " : "";
  let body: string;
  switch (stop.kind) {
    case "question":
      body = `Click "${label}" to read the answer.`;
      break;
    case "checkbox":
      body = `This is a checkbox: ${label}. Tick it to turn it on, or untick it to turn it off.`;
      break;
    case "input":
      body = `${label}: type your ${label.toLowerCase().replace(/^(your|the)\s+/, "")} here.`;
      break;
    case "link":
      body = `${label} takes you to another page.`;
      break;
    default:
      body = `${label} ${explainButton(label, stop.repeated)}.`;
  }
  return `${sectionNote}${each}${body}`;
}

function overviewLine(step: TourStep, index: number, count: number): string {
  const lead = index === 0 ? `Welcome! Let's start with the ${step.name} page.` : `Next, the ${step.name} page.`;
  const about = step.about ? (/[.!?]$/.test(step.about) ? step.about : `${step.about}.`) : "";
  const rest =
    count === 0
      ? " There is nothing to click here, it is just for reading."
      : count === 1
        ? " There is one thing to try here."
        : ` There are ${count} things to try here. Let's go through them.`;
  return `${lead} ${about}${rest}`.replace(/\s+/g, " ").trim();
}

function boxOf(el: HTMLElement): Box {
  const r = el.getBoundingClientRect();
  return { top: r.top, left: r.left, width: r.width, height: r.height };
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
function Icon({ d, size = 20 }: { d: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}
const SEND = "M4 12l16-8-6 16-3-7-7-1z";
const CLOSE = "M6 6l12 12M18 6L6 18";
const SPEAKER = "M11 5L6 9H3v6h3l5 4V5zM15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13";
const MIC = "M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5 11a7 7 0 0 0 14 0M12 18v3";

// ---------------------------------------------------------------------------
// The widget
// ---------------------------------------------------------------------------
export function GuideVerseWidget({
  apiUrl,
  name = "GuideVerse",
  accent = "#FFD43B",
  ink = "#111111",
  suggestions = ["How do I add a task?", "Where do I update my card?", "Give me a report on billing"],
  greeting = true,
  token,
  onAuthError,
  tourRoutes,
  onNavigate
}: GuideVerseWidgetProps) {
  const [open, setOpen] = useState(false);
  const [nudge, setNudge] = useState(greeting && !wasDismissed());
  const [text, setText] = useState("");
  const [messages, setMessages] = useState<Message[]>([]);
  const [loading, setLoading] = useState(false);
  const [voiceOn, setVoiceOn] = useState(false);
  const [listening, setListening] = useState(false);
  const [tour, setTour] = useState<{ steps: TourStep[]; i: number; j: number } | null>(null);
  const [stopsFor, setStopsFor] = useState(-1);
  const [caption, setCaption] = useState("");
  const [ring, setRing] = useState<Box | null>(null);

  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const recRef = useRef<{ stop: () => void } | null>(null);
  const targetRef = useRef<HTMLElement | null>(null);
  const tourRef = useRef(tour);
  tourRef.current = tour;
  const voiceRef = useRef(voiceOn);
  voiceRef.current = voiceOn;
  const stopsRef = useRef<Stop[]>([]);
  const stopsForRef = useRef(-1);
  stopsForRef.current = stopsFor;

  const tourEnabled = !!tourRoutes && tourRoutes.length > 0;
  const canSpeak = hasSpeech();
  const canListen = recognitionClass() !== null;
  const authHeaders: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};

  // ----- chat housekeeping -----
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

  useEffect(
    () => () => {
      stopSpeaking();
      recRef.current?.stop();
    },
    []
  );

  function openChat() {
    setOpen(true);
    setNudge(false);
    rememberDismissed();
  }
  function dismissNudge() {
    setNudge(false);
    rememberDismissed();
  }
  function toggleVoice() {
    if (voiceOn) stopSpeaking();
    setVoiceOn(!voiceOn);
  }
  function say(role: "assistant", msg: string) {
    setMessages((m) => [...m, { role, text: msg }]);
  }

  // ----- asking -----
  async function ask(raw: string, byVoice = false) {
    const question = raw.trim();
    if (!question || loading) return;
    setMessages((m) => [...m, { role: "user", text: question }]);
    setText("");
    setLoading(true);
    if (byVoice && canSpeak) setVoiceOn(true);
    try {
      const res = await fetch(`${apiUrl}/api/ask`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders },
        body: JSON.stringify({ question })
      });
      if (res.status === 401) {
        onAuthError?.();
        say("assistant", "Your demo access has ended, or you are logged out. Please log in again.");
        return;
      }
      const data = await res.json();
      const answer: string = data.answer ?? "Something went wrong.";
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
          text: answer,
          sources,
          logged: data.intent === "change_request" || data.intent === "unclear",
          report: data.report ?? undefined
        }
      ]);
      if (canSpeak && (byVoice || voiceRef.current)) speak(answer);
    } catch {
      say("assistant", "I couldn't reach the assistant. Is the backend running?");
    } finally {
      setLoading(false);
    }
  }

  // ----- downloading a report -----
  async function download(report: { id: string; title: string }, format: "pdf" | "docx") {
    try {
      const res = await fetch(`${apiUrl}/api/reports/${report.id}/${format}`, { headers: authHeaders });
      if (res.status === 401) {
        onAuthError?.();
        return;
      }
      if (!res.ok) {
        say("assistant", "That report is no longer available. Please ask for it again.");
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${report.title.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").toLowerCase() || "report"}.${format}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      say("assistant", "I couldn't download the report. Is the backend running?");
    }
  }

  // ----- listening -----
  function toggleMic() {
    if (listening) {
      recRef.current?.stop();
      return;
    }
    const Rec = recognitionClass();
    if (!Rec) return;
    stopSpeaking();
    const rec = new Rec();
    rec.lang = "en-US";
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    rec.onresult = (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => {
      const said = e.results[0]?.[0]?.transcript ?? "";
      if (said.trim()) ask(said, true);
    };
    rec.onerror = (e: { error?: string }) => {
      setListening(false);
      if (e.error === "not-allowed" || e.error === "service-not-allowed") {
        say("assistant", "The microphone is blocked. Allow microphone access for this site, or type your question.");
      }
    };
    rec.onend = () => setListening(false);
    recRef.current = rec;
    try {
      rec.start();
      setListening(true);
    } catch {
      setListening(false);
    }
  }

  // ----- the guided tour -----
  function go(route: string) {
    if (window.location.pathname === route) return;
    if (onNavigate) onNavigate(route);
    else {
      window.history.pushState({}, "", route);
      window.dispatchEvent(new PopStateEvent("popstate"));
    }
  }

  function report(event: string, detail: string) {
    fetch(`${apiUrl}/api/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders },
      body: JSON.stringify({ event, detail })
    }).catch(() => undefined);
  }

  async function startTour() {
    if (!tourRoutes || tourRoutes.length === 0) return;
    setNudge(false);
    rememberDismissed();
    setOpen(false);
    try {
      const res = await fetch(`${apiUrl}/api/tour?routes=${encodeURIComponent(tourRoutes.join(","))}`, {
        headers: authHeaders
      });
      if (res.status === 401) {
        onAuthError?.();
        return;
      }
      const data = await res.json();
      if (!data.steps || data.steps.length === 0) {
        setOpen(true);
        say("assistant", "I don't know this site well enough to give a tour yet. Ask me a question instead.");
        return;
      }
      setVoiceOn(canSpeak);
      setStopsFor(-1);
      setTour({ steps: data.steps, i: 0, j: -1 });
    } catch {
      setOpen(true);
      say("assistant", "I couldn't start the tour. Is the backend running?");
    }
  }

  function finishTour(completed: boolean) {
    const t = tourRef.current;
    stopSpeaking();
    setTour(null);
    setRing(null);
    setCaption("");
    targetRef.current = null;
    report(completed ? "tour_finished" : "tour_stopped", `${(t?.i ?? 0) + 1} of ${t?.steps.length ?? 0} pages`);
    const outro = completed
      ? "That's the tour! Ask me anything about this site, or tell me what you'd like changed."
      : "No problem. I'm here whenever you need me.";
    say("assistant", outro);
    setOpen(true);
    if (voiceRef.current && canSpeak) speak(outro);
  }

  // Next / Back: move one item at a time; at the end of a page, move to the next page.
  function stepBy(dir: 1 | -1) {
    const t = tourRef.current;
    if (!t || stopsForRef.current !== t.i) return; // page not read yet
    const count = stopsRef.current.length;
    if (dir === 1) {
      if (t.j < count - 1) setTour({ ...t, j: t.j + 1 });
      else if (t.i + 1 < t.steps.length) setTour({ ...t, i: t.i + 1, j: -1 });
      else finishTour(true);
    } else if (t.j > -1) {
      setTour({ ...t, j: t.j - 1 });
    } else if (t.i > 0) {
      setTour({ ...t, i: t.i - 1, j: -1 });
    }
  }

  function skipPage() {
    const t = tourRef.current;
    if (!t) return;
    if (t.i + 1 < t.steps.length) setTour({ ...t, i: t.i + 1, j: -1 });
    else finishTour(true);
  }

  // Part 1 of a page: go there and read everything on it.
  useEffect(() => {
    if (!tour) return;
    const pageIndex = tour.i;
    let cancelled = false;
    setStopsFor(-1);
    setCaption("");
    setRing(null);
    go(tour.steps[pageIndex].route);
    const t = window.setTimeout(() => {
      if (cancelled) return;
      stopsRef.current = collectStops();
      setStopsFor(pageIndex);
    }, 600);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tour?.i, tour?.steps]);

  // Part 2: say the page overview (j = -1), then each item in turn with a highlight.
  useEffect(() => {
    if (!tour || stopsFor !== tour.i) return;
    const stops = stopsRef.current;
    const step = tour.steps[tour.i];
    let cancelled = false;
    let autoNext: number | undefined;
    let ringTimer: number | undefined;
    let line = "";
    let el: HTMLElement | null = null;
    if (tour.j < 0) {
      line = overviewLine(step, tour.i, stops.length);
    } else if (stops[tour.j]) {
      el = resolveStop(stops[tour.j]);
      line = stopLine(stops[tour.j], tour.j > 0 ? stops[tour.j - 1].section : "", step.name);
    }
    targetRef.current = el;
    if (el) {
      el.scrollIntoView?.({ block: "center", behavior: "smooth" });
      const target = el;
      ringTimer = window.setTimeout(() => {
        if (!cancelled) setRing(boxOf(target));
      }, 350);
    } else {
      setRing(null);
    }
    setCaption(line);
    if (voiceRef.current && canSpeak && line) {
      speak(line, () => {
        if (!cancelled) autoNext = window.setTimeout(() => !cancelled && stepBy(1), 900);
      });
    }
    return () => {
      cancelled = true;
      window.clearTimeout(ringTimer);
      window.clearTimeout(autoNext);
      stopSpeaking();
      setRing(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tour?.i, tour?.j, stopsFor]);

  // Keep the highlight on the button while the page scrolls or resizes.
  useEffect(() => {
    if (!tour) return;
    const update = () => {
      if (targetRef.current) setRing(boxOf(targetRef.current));
    };
    window.addEventListener("scroll", update, true);
    window.addEventListener("resize", update);
    return () => {
      window.removeEventListener("scroll", update, true);
      window.removeEventListener("resize", update);
    };
  }, [tour]);

  // ----- styles -----
  const font = "'DM Sans', 'Segoe UI', system-ui, sans-serif";
  const outline = `3px solid ${ink}`;
  const thin = `2px solid ${ink}`;
  const bubble: CSSProperties = { padding: "10px 14px", borderRadius: 12, fontSize: 15, lineHeight: 1.45, whiteSpace: "pre-wrap", maxWidth: "88%" };
  const botBubble: CSSProperties = { ...bubble, alignSelf: "flex-start", background: "#FFFFFF", color: ink, border: thin };
  const userBubble: CSSProperties = { ...bubble, alignSelf: "flex-end", background: ink, color: accent, border: thin };
  const iconButton: CSSProperties = { width: 44, height: 44, flex: "none", display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer" };
  const popup: CSSProperties = {
    position: "absolute",
    right: 0,
    bottom: 84,
    boxSizing: "border-box",
    background: "#FFFFFF",
    border: outline,
    borderRadius: 14,
    boxShadow: `6px 6px 0 ${ink}`
  };
  const pillButton = (primary: boolean): CSSProperties => ({
    minHeight: 44,
    padding: "0 14px",
    borderRadius: 999,
    border: thin,
    background: primary ? accent : "#FFFFFF",
    color: ink,
    font: `700 13px ${font}`,
    cursor: "pointer"
  });
  const speakerButton = (on: boolean): CSSProperties => ({
    ...iconButton,
    borderRadius: 10,
    border: thin,
    background: on ? accent : "#FFFFFF",
    color: ink
  });

  const inTour = tour !== null;

  return (
    <div style={{ position: "fixed", right: 20, bottom: 20, zIndex: 2147483000, fontFamily: font, color: ink }}>
      <style>{`
        @keyframes gv-pulse{0%,100%{opacity:.35}50%{opacity:1}}
        @keyframes gv-ring{0%,100%{box-shadow:0 0 0 4px ${accent}}50%{box-shadow:0 0 0 10px ${accent}}}
        @media (prefers-reduced-motion: reduce){.gv-anim{animation:none!important}}
      `}</style>

      {/* highlight ring around the button being explained */}
      {inTour && ring && (
        <div
          className="gv-anim"
          aria-hidden="true"
          style={{
            position: "fixed",
            top: ring.top - 6,
            left: ring.left - 6,
            width: ring.width + 12,
            height: ring.height + 12,
            boxSizing: "border-box",
            border: `4px solid ${ink}`,
            borderRadius: 12,
            boxShadow: `0 0 0 4px ${accent}`,
            animation: "gv-ring 1.4s ease-in-out infinite",
            pointerEvents: "none",
            zIndex: 2147482999
          }}
        />
      )}

      {/* tour card */}
      {inTour && tour && (
        <div role="dialog" aria-label={`${name} guided tour`} style={{ ...popup, width: "min(340px, calc(100vw - 40px))", padding: 14 }}>
          <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 2 }}>
            Tour · page {tour.i + 1} of {tour.steps.length} · {tour.steps[tour.i].name}
          </div>
          <div style={{ fontSize: 12, color: "#444444", marginBottom: 6 }}>
            {stopsFor !== tour.i
              ? "Opening the page..."
              : tour.j < 0
                ? "Overview"
                : `Item ${tour.j + 1} of ${stopsRef.current.length}`}
          </div>
          <div aria-live="polite" style={{ fontSize: 15, lineHeight: 1.45, marginBottom: 12, minHeight: 66 }}>
            {caption || "Taking you there..."}
          </div>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <button
              onClick={() => stepBy(-1)}
              disabled={tour.i === 0 && tour.j < 0}
              style={{ ...pillButton(false), opacity: tour.i === 0 && tour.j < 0 ? 0.5 : 1 }}
            >
              Back
            </button>
            <button onClick={() => stepBy(1)} style={pillButton(true)}>
              {tour.i + 1 === tour.steps.length && stopsFor === tour.i && tour.j >= stopsRef.current.length - 1 ? "Finish" : "Next"}
            </button>
            {tour.i + 1 < tour.steps.length && (
              <button onClick={skipPage} style={pillButton(false)}>
                Skip page
              </button>
            )}
            <button onClick={() => finishTour(false)} style={{ ...pillButton(false), border: 0, background: "transparent", color: "#444444" }}>
              Stop
            </button>
            {canSpeak && (
              <button
                aria-label={voiceOn ? "Turn voice off" : "Turn voice on"}
                aria-pressed={voiceOn}
                onClick={toggleVoice}
                style={{ ...speakerButton(voiceOn), marginLeft: "auto" }}
              >
                <Icon d={SPEAKER} />
              </button>
            )}
          </div>
        </div>
      )}

      {/* chat window */}
      {open && !inTour && (
        <div
          role="dialog"
          aria-label={`${name} assistant`}
          style={{
            ...popup,
            width: "min(380px, calc(100vw - 40px))",
            height: "min(520px, calc(100vh - 130px))",
            display: "flex",
            flexDirection: "column",
            overflow: "hidden"
          }}
        >
          <div style={{ height: 72, flex: "none", boxSizing: "border-box", padding: "0 8px 0 16px", display: "flex", alignItems: "center", gap: 8, background: accent, borderBottom: outline }}>
            <div style={{ width: 40, height: 40, flex: "none", borderRadius: "50%", background: ink, color: accent, display: "flex", alignItems: "center", justifyContent: "center" }}>
              <Robot size={26} />
            </div>
            <div style={{ flex: 1, minWidth: 0, marginLeft: 4 }}>
              <div style={{ fontWeight: 700, fontSize: 17, lineHeight: 1.2 }}>{name}</div>
              <div style={{ fontSize: 13, lineHeight: 1.3 }}>Online, happy to help</div>
            </div>
            {canSpeak && (
              <button
                aria-label={voiceOn ? "Turn spoken answers off" : "Turn spoken answers on"}
                aria-pressed={voiceOn}
                onClick={toggleVoice}
                style={{ ...iconButton, borderRadius: 10, border: voiceOn ? thin : "2px solid transparent", background: voiceOn ? "#FFFFFF" : "transparent", color: ink }}
              >
                <Icon d={SPEAKER} />
              </button>
            )}
            <button aria-label="Close assistant" onClick={() => setOpen(false)} style={{ ...iconButton, border: 0, background: "transparent", color: ink }}>
              <Icon d={CLOSE} />
            </button>
          </div>

          <div aria-live="polite" style={{ flex: 1, overflowY: "auto", boxSizing: "border-box", padding: 16, display: "flex", flexDirection: "column", gap: 12 }}>
            {messages.length === 0 && (
              <>
                <div style={botBubble}>Hi! I'm {name}. Ask me how anything on this site works, or tell me what you'd like changed.</div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                  {tourEnabled && (
                    <button onClick={startTour} style={pillButton(true)}>
                      Show me around
                    </button>
                  )}
                  {suggestions.map((s) => (
                    <button key={s} onClick={() => ask(s)} style={{ ...pillButton(false), fontWeight: 600, fontSize: 14 }}>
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
                  {m.report && (
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                      <button onClick={() => download(m.report!, "pdf")} style={pillButton(true)}>
                        Download PDF
                      </button>
                      <button onClick={() => download(m.report!, "docx")} style={pillButton(false)}>
                        Download Word
                      </button>
                    </div>
                  )}
                  {m.logged && (
                    <div style={{ alignSelf: "flex-start", padding: "2px 10px", borderRadius: 999, background: accent, border: thin, fontSize: 12, fontWeight: 700 }}>
                      Sent to the team
                    </div>
                  )}
                  {m.sources && m.sources.length > 0 && <div style={{ fontSize: 12, color: "#444444" }}>Sources: {m.sources.join(", ")}</div>}
                </div>
              )
            )}

            {loading && <div className="gv-anim" style={{ ...botBubble, animation: "gv-pulse 1.2s ease-in-out infinite" }}>Thinking...</div>}
            <div ref={endRef} />
          </div>

          <div style={{ flex: "none", boxSizing: "border-box", padding: 12, display: "flex", gap: 8, borderTop: outline, background: "#FFFFFF" }}>
            <input
              ref={inputRef}
              aria-label="Type your question"
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && ask(text)}
              placeholder={listening ? "Listening..." : "Ask a question..."}
              style={{ flex: 1, minWidth: 0, height: 44, boxSizing: "border-box", padding: "0 12px", borderRadius: 10, border: thin, background: "#FFFFFF", color: ink, font: `400 15px ${font}` }}
            />
            {canListen && (
              <button
                aria-label={listening ? "Stop listening" : "Speak your question"}
                aria-pressed={listening}
                onClick={toggleMic}
                style={speakerButton(listening)}
              >
                <Icon d={MIC} />
              </button>
            )}
            <button
              aria-label="Send question"
              onClick={() => ask(text)}
              disabled={loading || !text.trim()}
              style={{ ...iconButton, borderRadius: 10, border: thin, background: accent, color: ink, opacity: loading || !text.trim() ? 0.5 : 1 }}
            >
              <Icon d={SEND} />
            </button>
          </div>
        </div>
      )}

      {/* hello bubble */}
      {nudge && !open && !inTour && (
        <div style={{ ...popup, width: 250, padding: 14, borderRadius: "16px 16px 4px 16px", boxShadow: `4px 4px 0 ${ink}` }}>
          <div style={{ fontSize: 14, lineHeight: 1.4, marginBottom: 10 }}>
            {tourEnabled ? `Hi! I'm ${name}. Want a quick tour of your new site?` : `Hi! I'm ${name}. Want help finding your way around?`}
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <button onClick={tourEnabled ? startTour : openChat} style={pillButton(true)}>
              {tourEnabled ? "Show me around" : "Ask me something"}
            </button>
            <button onClick={dismissNudge} style={{ ...pillButton(false), border: 0, background: "transparent", color: "#444444", padding: "0 10px" }}>
              Not now
            </button>
          </div>
        </div>
      )}

      {/* the robot button */}
      <button
        aria-label={open ? `Close ${name}` : `Open ${name}`}
        aria-expanded={open}
        onClick={() => (open ? setOpen(false) : openChat())}
        style={{ width: 64, height: 64, display: "flex", alignItems: "center", justifyContent: "center", borderRadius: "50%", border: outline, background: accent, color: ink, boxShadow: `4px 4px 0 ${ink}`, cursor: "pointer" }}
      >
        <Robot size={34} />
      </button>
    </div>
  );
}
