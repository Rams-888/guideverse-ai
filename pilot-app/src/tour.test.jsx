import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import App from "./App.jsx";

const KEY = "guideverse-session";
const T = { timeout: 3500 };
const PAGE = {
  dashboard: { route: "/dashboard", name: "Dashboard", about: "Here is where your work stands today." },
  projects: { route: "/projects", name: "Projects", about: "Group related tasks under one project." },
  tasks: { route: "/tasks", name: "Tasks", about: "Add tasks and tick them off as you finish." },
  settings: { route: "/settings", name: "Settings", about: "Update your profile and sign-in details." },
  billing: { route: "/billing", name: "Billing", about: "Manage your plan and payment method." },
  help: { route: "/help", name: "Help", about: "Quick answers to common questions." }
};
let calls, speech, recognitions;

function logIn() {
  sessionStorage.setItem(KEY, JSON.stringify({ token: "tok", role: "client", client: "Staff 1", expiresAt: new Date(Date.now() + 3600e3).toISOString() }));
}
function server(steps) {
  calls = [];
  globalThis.fetch = vi.fn(async (url, opts) => {
    const u = new URL(url); calls.push({ path: u.pathname, search: u.search, opts });
    const ok = (body) => ({ ok: true, status: 200, json: async () => body });
    if (u.pathname === "/api/tour") return ok({ steps });
    if (u.pathname === "/api/ask") return ok({ intent: "question", answer: "Head to Billing and click Cancel plan.", sources: [{ title: "Billing", route: "/billing" }] });
    return ok({});
  });
}
function fakeSpeech() {
  speech = { spoken: [] };
  globalThis.SpeechSynthesisUtterance = class { constructor(t) { this.text = t; } };
  Object.defineProperty(window, "speechSynthesis", { configurable: true, value: { speak: (u) => speech.spoken.push(u), cancel: () => {}, getVoices: () => [] } });
}
function fakeMic() {
  recognitions = [];
  window.webkitSpeechRecognition = class { start() { recognitions.push(this); } stop() { this.onend?.(); } };
}
const open = (path = "/dashboard") => render(<MemoryRouter initialEntries={[path]}><App /></MemoryRouter>);
const startTour = async () => fireEvent.click(await screen.findByText("Show me around"));
// Read ONLY the tour card's caption (the page itself has buttons with the same words).
const caption = () => document.querySelector('[aria-label$="guided tour"] [aria-live="polite"]')?.textContent ?? "";
const say = (want) => waitFor(() => (typeof want === "string" ? expect(caption()).toBe(want) : expect(caption()).toMatch(want)), T);
const next = () => fireEvent.click(screen.getByRole("button", { name: /^(Next|Finish)$/ }));

beforeEach(() => {
  sessionStorage.clear(); logIn(); server([PAGE.dashboard, PAGE.projects, PAGE.billing]);
  delete window.speechSynthesis; delete window.webkitSpeechRecognition;
  HTMLElement.prototype.getClientRects = () => [{}];
  HTMLElement.prototype.getBoundingClientRect = () => ({ top: 100, left: 50, width: 120, height: 40, right: 170, bottom: 140 });
  HTMLElement.prototype.scrollIntoView = () => {};
});

test("the hello bubble offers a tour, and the tour asks for the pages in order", async () => {
  open(); await startTour();
  expect(await screen.findByText(/page 1 of 3/i)).toBeTruthy();
  const c = calls.find((x) => x.path === "/api/tour");
  expect(decodeURIComponent(c.search)).toContain("/dashboard,/projects,/tasks,/settings,/billing,/help");
  expect(c.opts.headers.Authorization).toBe("Bearer tok");
});

test("each page starts with an overview that says how many things there are", async () => {
  open(); await startTour();
  await say("Welcome! Let's start with the Dashboard page. Here is where your work stands today. There are 2 things to try here. Let's go through them.");
  expect(screen.getByText("Overview")).toBeTruthy();
});

test("then EVERY button on the page is explained, one at a time, each with a highlight", async () => {
  open(); await startTour();
  await say(/Welcome!/);
  next();
  await say("Get started section. Create project adds a new project.");
  expect(screen.getByText("Item 1 of 2")).toBeTruthy();
  await waitFor(() => expect(document.querySelector(".gv-anim")).not.toBeNull(), T);
  expect(document.querySelector(".gv-anim").style.top).toBe("94px");
  next();
  await say("Add a task adds a new task.");
  expect(screen.getByText("Item 2 of 2")).toBeTruthy();
});

test("after the last item the tour moves to the next page and gives its overview", async () => {
  open(); await startTour();
  await say(/Welcome!/); next(); await say(/Create project/); next(); await say(/Add a task/); next();
  expect(await screen.findByRole("heading", { name: "Projects" }, T)).toBeTruthy();
  await say("Next, the Projects page. Group related tasks under one project. There are 3 things to try here. Let's go through them.");
  next(); await say("Project name: type your project name here.");
  next(); await say("Add project adds a new project.");
  next(); await say("Your projects section. Next to each item: Delete deletes that item.");
});

test("settings: text boxes, buttons and the checkbox are all covered, with section names", async () => {
  server([PAGE.settings]);
  open(); await startTour();
  await say(/There are 6 things to try here/);
  next(); await say("Profile section. Full name: type your full name here.");
  next(); await say("Email: type your email here.");
  next(); await say("Save profile saves what you changed in your profile.");
  next(); await say("Change password section. New password: type your new password here.");
  next(); await say("Change password changes your password to what you typed.");
  next(); await say("Notifications section. This is a checkbox: Email me about due tasks. Tick it to turn it on, or untick it to turn it off.");
  expect(screen.getByRole("button", { name: "Finish" })).toBeTruthy();
});

test("tasks: a control repeated on every row is explained once as 'next to each item'", async () => {
  server([PAGE.tasks]);
  open(); await startTour();
  await say(/There are 5 things to try here/);
  next(); await say("New task: type your new task here.");
  next(); await say("Add task adds a new task.");
  next(); await say("Your tasks section. Next to each item: Mark done marks it as done.");
  next(); await say("Next to each item: Remove takes that item away.");
  next(); await say("Reopen brings a finished item back.");
});

test("billing: the button, the card box and the second button are all explained", async () => {
  server([PAGE.billing]);
  open(); await startTour();
  await say(/There are 3 things to try here/);
  next(); await say("Current plan section. Cancel plan cancels your plan.");
  next(); await say("Payment method section. Card number: type your card number here.");
  next(); await say("Update payment method saves your new payment method.");
});

test("help: every question is explained as something to click", async () => {
  server([PAGE.help]);
  open(); await startTour();
  await say(/There are 4 things to try here/);
  next(); await say('Click "How do I reset my password?" to read the answer.');
  next(); await say('Click "How do I add a task?" to read the answer.');
});

test("Back steps back one item, then to the page overview, and is disabled at the very start", async () => {
  open(); await startTour();
  await say(/Welcome!/);
  expect(screen.getByRole("button", { name: "Back" }).disabled).toBe(true);
  next(); await say(/Create project/); next(); await say(/Add a task/);
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  await say("Get started section. Create project adds a new project.");
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  await say(/Welcome!/);
});

test("Skip page jumps to the next page", async () => {
  open(); await startTour();
  await say(/Welcome!/);
  fireEvent.click(screen.getByRole("button", { name: "Skip page" }));
  await say(/Next, the Projects page/);
  expect(screen.getByText(/page 2 of 3/i)).toBeTruthy();
});

test("finishing the tour says goodbye in the chat and tells the seller", async () => {
  server([PAGE.billing]);
  open(); await startTour();
  await say(/There are 3 things/);
  next(); await say(/Cancel plan/); next(); await say(/Card number/); next(); await say(/Update payment method/);
  next();
  expect(await screen.findByText(/That's the tour!/, {}, T)).toBeTruthy();
  const ev = calls.find((x) => x.path === "/api/events");
  expect(JSON.parse(ev.opts.body)).toEqual({ event: "tour_finished", detail: "1 of 1 pages" });
});

test("Stop ends the tour politely and tells the seller", async () => {
  open(); await startTour();
  await say(/Welcome!/);
  fireEvent.click(screen.getByRole("button", { name: "Stop" }));
  expect(await screen.findByText(/No problem\. I'm here whenever you need me\./)).toBeTruthy();
  expect(screen.queryByText(/page 1 of 3/i)).toBeNull();
  expect(JSON.parse(calls.find((x) => x.path === "/api/events").opts.body).event).toBe("tour_stopped");
});

test("with voice: each line is spoken and the tour moves to the next ITEM by itself", async () => {
  fakeSpeech();
  open(); await startTour();
  await waitFor(() => expect(speech.spoken.length).toBe(1), T);
  expect(speech.spoken[0].text).toMatch(/Welcome! Let's start with the Dashboard page/);
  speech.spoken[0].onend();
  await waitFor(() => expect(speech.spoken.length).toBe(2), T);
  expect(speech.spoken[1].text).toBe("Get started section. Create project adds a new project.");
  speech.spoken[1].onend();
  await waitFor(() => expect(speech.spoken.length).toBe(3), T);
  expect(speech.spoken[2].text).toBe("Add a task adds a new task.");
});

test("with voice off: the tour waits for you and never moves by itself", async () => {
  fakeSpeech();
  open(); await startTour();
  await waitFor(() => expect(speech.spoken.length).toBe(1), T);
  fireEvent.click(screen.getByRole("button", { name: "Turn voice off" }));
  await new Promise((r) => setTimeout(r, 1800));
  expect(screen.getByText("Overview")).toBeTruthy();
});

test("microphone: hidden when the browser cannot listen", async () => {
  open();
  fireEvent.click(await screen.findByLabelText("Open GuideVerse"));
  expect(screen.queryByLabelText("Speak your question")).toBeNull();
});

test("microphone: a spoken question is asked and the answer is read aloud", async () => {
  fakeSpeech(); fakeMic();
  open();
  fireEvent.click(await screen.findByLabelText("Open GuideVerse"));
  fireEvent.click(screen.getByLabelText("Speak your question"));
  recognitions[0].onresult({ results: [[{ transcript: "which button cancels my plan" }]] });
  expect(await screen.findByText("Head to Billing and click Cancel plan.")).toBeTruthy();
  expect(JSON.parse(calls.find((x) => x.path === "/api/ask").opts.body).question).toBe("which button cancels my plan");
  await waitFor(() => expect(speech.spoken.some((u) => u.text === "Head to Billing and click Cancel plan.")).toBe(true));
});

test("a typed question is not read aloud unless voice is on", async () => {
  fakeSpeech();
  open();
  fireEvent.click(await screen.findByLabelText("Open GuideVerse"));
  fireEvent.change(screen.getByLabelText("Type your question"), { target: { value: "How do I cancel?" } });
  fireEvent.click(screen.getByLabelText("Send question"));
  await screen.findByText("Head to Billing and click Cancel plan.");
  expect(speech.spoken.length).toBe(0);
});
