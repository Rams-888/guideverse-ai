import { prepareDatabase, resetData, startMock, startBackend, cli, client, suite, login } from "./helpers.mjs";

const s = suite("Evaluation mode (measured, never recorded)");
const pool = await prepareDatabase();
const mock = await startMock({
  classify: (t) => /please add/i.test(t) ? { intent: "change_request", confidence: 0.9, summary: "Add dark mode" } : { intent: "question", confidence: 0.9, summary: "" },
  chat: (j) => (/Buttons you can click: Cancel plan/.test(j.messages.at(-1).content) ? "WITH-BUTTONS" : "NO-BUTTONS")
});
const be = await startBackend({ port: 4605 });
const call = client(be.base);
const count = async (sql) => Number((await pool.query(sql)).rows[0].count);
let failed = 1;
try {
  await resetData(pool);
  await call("/api/pages", { method: "POST", body: { route: "/billing", title: "Billing – TaskFlow", description: "Manage your plan.", actions: [{ label: "Cancel plan", kind: "button" }] } });
  const dev = await login(call, await cli(["create", "--role", "developer", "--name", "Rams"]));
  const cl = await login(call, await cli(["create", "--role", "client", "--name", "Staff 1", "--days", "7"]));
  const E = { "x-guideverse-eval": "1" };

  let r = await call("/api/ask", { method: "POST", token: dev, headers: E, body: { question: "Please add a dark mode" } });
  s.check("eval mode: a change request is reported but NOT saved", r.data.intent === "change_request" && r.data.answer.includes("not saved") && (await count("SELECT count(*) FROM change_requests")) === 0, JSON.stringify(r.data));
  r = await call("/api/ask", { method: "POST", token: dev, headers: E, body: { question: "How do I cancel my plan?" } });
  s.check("eval mode: a question gets sources, confidence and the button list", r.data.answer === "WITH-BUTTONS" && r.data.sources[0].route === "/billing" && r.data.confidence === 0.9, JSON.stringify(r.data));
  s.check("eval mode: nothing is written to the activity log", (await count("SELECT count(*) FROM audit_log WHERE action = 'ask'")) === 0);
  r = await call("/api/ask", { method: "POST", token: dev, headers: { ...E, "x-guideverse-ablate": "actions" }, body: { question: "How do I cancel my plan?" } });
  s.check("ablation: with the buttons hidden the AI does not see them", r.data.answer === "NO-BUTTONS", JSON.stringify(r.data));
  r = await call("/api/ask", { method: "POST", token: cl, headers: { ...E, "x-guideverse-ablate": "actions" }, body: { question: "Please add a dark mode" } });
  s.check("a CLIENT cannot use eval mode: the request is saved normally", (await count("SELECT count(*) FROM change_requests")) === 1 && (await count("SELECT count(*) FROM audit_log WHERE action = 'ask'")) === 1, JSON.stringify(r.data));
  r = await call("/api/ask", { method: "POST", token: cl, headers: { ...E, "x-guideverse-ablate": "actions" }, body: { question: "How do I cancel my plan?" } });
  s.check("a CLIENT cannot hide the buttons either", r.data.answer === "WITH-BUTTONS", JSON.stringify(r.data));
  r = await call("/api/ask", { method: "POST", token: dev, body: { question: "How do I cancel my plan?" } });
  s.check("a normal developer question still behaves normally (answered, logged)", r.data.answer === "WITH-BUTTONS" && (await count("SELECT count(*) FROM audit_log WHERE action = 'ask'")) === 3);
  failed = 0;
} catch (e) { console.error(e); } finally {
  be.stop(); mock.close();
  const bad = s.done();
  await pool.end();
  process.exit(bad || failed ? 1 : 0);
}
