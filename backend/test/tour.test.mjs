import { prepareDatabase, resetData, startMock, startBackend, cli, client, suite, login } from "./helpers.mjs";

const s = suite("Guided tour and widget events");
const pool = await prepareDatabase();
const mock = await startMock();
const be = await startBackend({ port: 4602 });
const call = client(be.base);
let failed = 1;
try {
  await resetData(pool);
  const pages = [
    ["/login", "Log in – TaskFlow", "The Log in page."],
    ["/dashboard", "Dashboard – TaskFlow", "Here is where your work stands today. Sections: Get started."],
    ["/billing", "Billing", "Manage your plan and payment method. Sections: Current plan, Payment method."],
    ["/help", "Help", "Quick answers to common questions. Common questions: How do I reset my password? Open Settings."]
  ];
  for (const [route, title, description] of pages) await call("/api/pages", { method: "POST", body: { route, title, description, actions: [] } });
  const cl = await cli(["create", "--role", "client", "--name", "Staff 1", "--days", "7"]);

  let r = await call("/api/tour");
  s.check("the tour needs a login -> 401", r.status === 401, r.status);
  const t = await login(call, cl);
  r = await call("/api/tour?routes=/dashboard,/billing,/help,/nope", { token: t });
  s.check("the tour follows the requested order and skips unknown pages", r.status === 200 && r.data.steps.map((x) => x.route).join() === "/dashboard,/billing,/help", JSON.stringify(r.data));
  s.check("tour names are clean (no ' – TaskFlow')", r.data.steps[0].name === "Dashboard", r.data.steps[0].name);
  s.check("the 'about' text drops the Sections list", r.data.steps[0].about === "Here is where your work stands today.", r.data.steps[0].about);
  s.check("the 'about' text drops the FAQ text", r.data.steps[2].about === "Quick answers to common questions.", r.data.steps[2].about);
  r = await call("/api/tour", { token: t });
  s.check("a tour without a list excludes the login page", r.data.steps.length === 3 && r.data.steps.every((x) => x.route !== "/login"), JSON.stringify(r.data.steps.map((x) => x.route)));
  r = await call("/api/events", { method: "POST", token: t, body: { event: "tour_finished", detail: "3 of 3" } });
  s.check("the widget can report tour_finished", r.status === 200, r.status);
  r = await call("/api/events", { method: "POST", token: t, body: { event: "drop_table" } });
  s.check("unknown events are refused", r.status === 400, r.status);
  const dev = await cli(["create", "--role", "developer", "--name", "Rams"]);
  const acts = ((await call("/api/activity", { token: await login(call, dev) })).data ?? []).map((a) => a.action);
  s.check("the seller feed shows tour_started and tour_finished", acts.includes("tour_started") && acts.includes("tour_finished"), acts.join());
  failed = 0;
} catch (e) { console.error(e); } finally {
  be.stop(); mock.close();
  const bad = s.done();
  await pool.end();
  process.exit(bad || failed ? 1 : 0);
}
