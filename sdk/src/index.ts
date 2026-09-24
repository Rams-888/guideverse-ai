// GuideVerse SDK — v0.1 (Module A)
//
// Step 1 goal: prove the loop works end to end. On init, capture the
// current page's route + title and send it to the backend. Next steps
// (not yet built): auto-detect actions (buttons/links), call this on every
// route change in an SPA, and replace the manual title with something
// richer from the DOM/accessibility tree.

export interface GuideVerseConfig {
  /** Base URL of your GuideVerse backend, e.g. "http://localhost:4000" */
  apiUrl: string;
}

export function initGuideVerse(config: GuideVerseConfig) {
  capturePage(config);

  // Minimal SPA support: re-capture on back/forward navigation.
  // (Hook this up to your router's navigation events for real SPA coverage.)
  window.addEventListener("popstate", () => capturePage(config));
}

async function capturePage(config: GuideVerseConfig) {
  const payload = {
    route: window.location.pathname,
    title: document.title,
    description: null,
    actions: [] as { label: string; selector: string }[]
  };

  try {
    await fetch(`${config.apiUrl}/api/pages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
  } catch (err) {
    // Fail silently in production; log during development.
    console.warn("[GuideVerse] failed to report page", err);
  }
}
