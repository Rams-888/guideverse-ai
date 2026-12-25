import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import App from "./App.jsx";

const KEY = "guideverse-session";
let calls, downloads, status;

function logIn() {
  sessionStorage.setItem(KEY, JSON.stringify({ token: "tok", role: "client", client: "Staff 1", expiresAt: new Date(Date.now() + 3600e3).toISOString() }));
}
function server() {
  calls = [];
  globalThis.fetch = vi.fn(async (url, opts) => {
    const u = new URL(url); calls.push({ path: u.pathname, opts });
    if (u.pathname === "/api/ask") {
      const q = JSON.parse(opts.body).question;
      const body = /report/i.test(q)
        ? { intent: "report", answer: 'I\'ve prepared "How Billing works". Choose a format below to download it.', report: { id: "abc123", title: "How Billing works" }, sources: [] }
        : { intent: "question", answer: "Head to Billing.", sources: [] };
      return { ok: true, status: 200, json: async () => body };
    }
    if (u.pathname.startsWith("/api/reports/")) {
      if (status !== 200) return { ok: status < 400, status, blob: async () => new Blob([]) };
      return { ok: true, status: 200, blob: async () => new Blob(["%PDF-fake"], { type: "application/pdf" }) };
    }
    return { ok: true, status: 200, json: async () => ({}) };
  });
}
const open = () => render(<MemoryRouter initialEntries={["/dashboard"]}><App /></MemoryRouter>);
async function askForReport() {
  fireEvent.click(await screen.findByLabelText("Open GuideVerse"));
  fireEvent.change(screen.getByLabelText("Type your question"), { target: { value: "Give me a report on billing" } });
  fireEvent.click(screen.getByLabelText("Send question"));
  await screen.findByRole("button", { name: "Download PDF" });
}

beforeEach(() => {
  sessionStorage.clear(); logIn(); server(); status = 200; downloads = [];
  delete window.speechSynthesis; delete window.webkitSpeechRecognition;
  HTMLElement.prototype.getClientRects = () => [{}];
  HTMLElement.prototype.scrollIntoView = () => {};
  URL.createObjectURL = vi.fn(() => "blob:fake");
  URL.revokeObjectURL = vi.fn();
  HTMLAnchorElement.prototype.click = function () { downloads.push({ name: this.download, href: this.href }); };
});

test("a report suggestion is offered, and asking for one shows both download buttons", async () => {
  open();
  fireEvent.click(await screen.findByLabelText("Open GuideVerse"));
  expect(screen.getByText("Give me a report on billing")).toBeTruthy();
  fireEvent.click(screen.getByText("Give me a report on billing"));
  expect(await screen.findByRole("button", { name: "Download PDF" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Download Word" })).toBeTruthy();
  expect(screen.getByText(/I've prepared "How Billing works"/)).toBeTruthy();
});

test("Download PDF asks for the right file with the login and saves it as a .pdf", async () => {
  open(); await askForReport();
  fireEvent.click(screen.getByRole("button", { name: "Download PDF" }));
  await waitFor(() => expect(downloads.length).toBe(1));
  const c = calls.find((x) => x.path === "/api/reports/abc123/pdf");
  expect(c.opts.headers.Authorization).toBe("Bearer tok");
  expect(downloads[0].name).toBe("how-billing-works.pdf");
  expect(URL.createObjectURL).toHaveBeenCalled();
});

test("Download Word saves a .docx", async () => {
  open(); await askForReport();
  fireEvent.click(screen.getByRole("button", { name: "Download Word" }));
  await waitFor(() => expect(downloads.length).toBe(1));
  expect(calls.some((x) => x.path === "/api/reports/abc123/docx")).toBe(true);
  expect(downloads[0].name).toBe("how-billing-works.docx");
});

test("a report that has expired explains how to get it again", async () => {
  open(); await askForReport();
  status = 404;
  fireEvent.click(screen.getByRole("button", { name: "Download PDF" }));
  expect(await screen.findByText(/no longer available\. Please ask for it again/)).toBeTruthy();
  expect(downloads.length).toBe(0);
});

test("if the client's access was revoked, downloading logs them out", async () => {
  open(); await askForReport();
  status = 401;
  fireEvent.click(screen.getByRole("button", { name: "Download PDF" }));
  expect(await screen.findByText(/your demo access has ended/i)).toBeTruthy();
  expect(sessionStorage.getItem(KEY)).toBeNull();
});

test("an ordinary question shows no download buttons", async () => {
  open();
  fireEvent.click(await screen.findByLabelText("Open GuideVerse"));
  fireEvent.change(screen.getByLabelText("Type your question"), { target: { value: "How do I cancel?" } });
  fireEvent.click(screen.getByLabelText("Send question"));
  await screen.findByText("Head to Billing.");
  expect(screen.queryByRole("button", { name: "Download PDF" })).toBeNull();
});
