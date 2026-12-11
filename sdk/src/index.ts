// GuideVerse SDK — v0.2
// Captures each page's route, title and its buttons/links/fields,
// and re-captures on every SPA navigation (React Router etc.).

export interface GuideVerseConfig {
  /** Base URL of your GuideVerse backend, e.g. "http://localhost:4000" */
  apiUrl: string;
}

interface PageAction {
  label: string;
  selector: string;
  kind: "button" | "link" | "input";
}

const lastSent = new Map<string, string>();

export function initGuideVerse(config: GuideVerseConfig) {
  let timer: number | undefined;
  const schedule = () => {
    window.clearTimeout(timer);
    // Wait for the new page to render before reading it.
    timer = window.setTimeout(() => capturePage(config), 600);
  };

  // React Router navigates with pushState, which does not fire "popstate".
  const origPush = history.pushState.bind(history);
  const origReplace = history.replaceState.bind(history);
  history.pushState = (...args: Parameters<typeof history.pushState>) => {
    origPush(...args);
    schedule();
  };
  history.replaceState = (...args: Parameters<typeof history.replaceState>) => {
    origReplace(...args);
    schedule();
  };
  window.addEventListener("popstate", schedule);

  schedule();
}

function labelFor(el: HTMLElement): string {
  const aria = el.getAttribute("aria-label");
  if (aria) return aria.trim();
  if (el.tagName === "INPUT" || el.tagName === "SELECT" || el.tagName === "TEXTAREA") {
    if (el.id) {
      const l = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      if (l?.textContent) return l.textContent.trim();
    }
    const wrap = el.closest("label");
    if (wrap?.textContent) return wrap.textContent.trim();
    return (el.getAttribute("placeholder") || el.getAttribute("name") || "").trim();
  }
  return (el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 60);
}

function selectorFor(el: HTMLElement): string {
  return el.id ? `#${CSS.escape(el.id)}` : el.tagName.toLowerCase();
}

function collectActions(): PageAction[] {
  const out: PageAction[] = [];
  const seen = new Set<string>();
  const nodes = document.querySelectorAll<HTMLElement>(
    "button, a[href], input:not([type=hidden]), select, textarea, [role=button]"
  );
  nodes.forEach((el) => {
    if (el.closest("[data-guideverse-ignore]")) return;
    const kind: PageAction["kind"] =
      el.tagName === "A" ? "link"
      : el.tagName === "BUTTON" || el.getAttribute("role") === "button" ? "button"
      : "input";
    const label = labelFor(el);
    if (!label) return;
    const key = `${kind}:${label}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ label, selector: selectorFor(el), kind });
  });
  return out.slice(0, 40);
}

async function capturePage(config: GuideVerseConfig) {
  const payload = {
    route: window.location.pathname,
    title: document.title,
    description: null,
    actions: collectActions()
  };

  // Skip if nothing changed since the last report for this route.
  const fingerprint = JSON.stringify(payload);
  if (lastSent.get(payload.route) === fingerprint) return;

  try {
    const res = await fetch(`${config.apiUrl}/api/pages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: fingerprint
    });
    if (res.ok) lastSent.set(payload.route, fingerprint);
  } catch (err) {
    console.warn("[GuideVerse] failed to report page", err);
  }
}