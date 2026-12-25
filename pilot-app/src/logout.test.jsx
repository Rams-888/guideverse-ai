import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import App from "./App.jsx";

const KEY = "guideverse-session";
const ENDED = /your demo access has ended/i;

function logIn() {
  sessionStorage.setItem(KEY, JSON.stringify({
    token: "valid-token", role: "client", client: "Staff 1",
    expiresAt: new Date(Date.now() + 3600e3).toISOString()
  }));
}
function mockServer(routes) {
  globalThis.fetch = vi.fn(async (url) => {
    const path = new URL(url).pathname;
    const r = (routes[path] ?? (() => ({ status: 404, body: {} })))();
    return { ok: r.status < 400, status: r.status, json: async () => r.body };
  });
}
const open = (path) => render(<MemoryRouter initialEntries={[path]}><App /></MemoryRouter>);

beforeEach(() => sessionStorage.clear());

test("no login: a protected page sends you to the login page", async () => {
  mockServer({});
  open("/dashboard");
  expect(await screen.findByRole("button", { name: "Log in" })).toBeTruthy();
});

test("valid login: the dashboard stays open and the robot is there", async () => {
  logIn();
  mockServer({ "/api/auth/me": () => ({ status: 200, body: {} }) });
  open("/dashboard");
  expect(await screen.findByRole("heading", { name: "Dashboard" })).toBeTruthy();
  expect(screen.getByLabelText("Open GuideVerse")).toBeTruthy();
  await new Promise((r) => setTimeout(r, 100));
  expect(screen.getByRole("heading", { name: "Dashboard" })).toBeTruthy();
  expect(sessionStorage.getItem(KEY)).not.toBeNull();
});

test("access revoked while on the site: logged out on its own, sent to login", async () => {
  logIn();
  mockServer({ "/api/auth/me": () => ({ status: 401, body: { error: "This access has ended." } }) });
  open("/dashboard");
  expect(await screen.findByText(ENDED)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Log in" })).toBeTruthy();
  expect(sessionStorage.getItem(KEY)).toBeNull();
});

test("access revoked: asking the assistant a question also logs the client out", async () => {
  logIn();
  mockServer({
    "/api/auth/me": () => ({ status: 200, body: {} }),
    "/api/ask": () => ({ status: 401, body: { error: "This access has ended." } })
  });
  open("/dashboard");
  fireEvent.click(await screen.findByLabelText("Open GuideVerse"));
  fireEvent.change(screen.getByLabelText("Type your question"), { target: { value: "How do I cancel?" } });
  fireEvent.click(screen.getByLabelText("Send question"));
  expect(await screen.findByText(ENDED)).toBeTruthy();
  expect(sessionStorage.getItem(KEY)).toBeNull();
});

test("after being logged out, the back button cannot reopen the site", async () => {
  logIn();
  mockServer({ "/api/auth/me": () => ({ status: 401, body: {} }) });
  open("/billing");
  await screen.findByText(ENDED);
  expect(screen.queryByRole("heading", { name: "Billing" })).toBeNull();
});
