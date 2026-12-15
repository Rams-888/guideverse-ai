// Where the GuideVerse backend lives, plus the saved login for this browser tab.
// - While you develop (npm run dev:pilot): the backend on this laptop.
// - In the built site served by the backend: the same address the page came from,
//   so it works through a public link on any laptop.
export const API = import.meta.env.PROD ? window.location.origin : "http://localhost:4000";

const KEY = "guideverse-session";

export function getSession() {
  try {
    const s = JSON.parse(sessionStorage.getItem(KEY));
    if (s && s.token && new Date(s.expiresAt) > new Date()) return s;
  } catch { /* no saved login */ }
  return null;
}
export function setSession(s) {
  try { sessionStorage.setItem(KEY, JSON.stringify(s)); } catch { /* storage blocked */ }
}
export function clearSession() {
  try { sessionStorage.removeItem(KEY); } catch { /* ignore */ }
}
