import { prepareDatabase, resetData, startMock, startBackend, cli, client, suite, login } from "./helpers.mjs";

const s = suite("Accounts, login, roles, revoking and the review queue");
const pool = await prepareDatabase();
const mock = await startMock({
  classify: (t) => /hello/i.test(t) ? { intent: "unclear", confidence: 0.9, summary: "" }
    : /add|wish|please|broken/i.test(t) ? { intent: "change_request", confidence: 0.92, summary: "Add a dark mode" }
    : { intent: "question", confidence: 0.96, summary: "" },
  chat: () => "Head to Billing and click Cancel plan."
});
const be = await startBackend({ port: 4601 });
const call = client(be.base);
let failed = 1;
try {
  await resetData(pool);
  let r = await call("/api/pages", { method: "POST", body: { route: "/billing", title: "Billing", description: "Manage your plan", actions: [{ label: "Cancel plan", kind: "button" }] } });
  s.check("page upload from the laptop works", r.status === 201, r.status);
  r = await call("/api/pages", { method: "POST", headers: { "cf-connecting-ip": "1.2.3.4" }, body: { route: "/x" } });
  s.check("page upload through a public link is blocked", r.status === 403, r.status);

  const dev = await cli(["create", "--role", "developer", "--name", "Rams"]);
  const cl = await cli(["create", "--role", "client", "--name", "Staff 1", "--days", "7"]);
  s.check("accounts are created with generated passwords", dev.password?.length === 10 && cl.username?.startsWith("staff-1-"), cl.out);

  r = await call("/api/ask", { method: "POST", body: { question: "How do I cancel?" } });
  s.check("asking without logging in -> 401", r.status === 401, r.status);
  r = await call("/api/auth/login", { method: "POST", body: { username: cl.username, password: "wrong" } });
  s.check("wrong password -> 401", r.status === 401, r.status);
  r = await call("/api/auth/login", { method: "POST", body: { username: cl.username, password: cl.password } });
  s.check("client login works", r.status === 200 && r.data.token && r.data.role === "client" && r.data.client === "Staff 1", JSON.stringify(r.data));
  const ct = r.data.token;

  r = await call("/api/auth/me", { token: ct });
  s.check("/api/auth/me returns the session", r.status === 200 && r.data.sub === cl.username, JSON.stringify(r.data));
  r = await call("/api/auth/me", { token: ct.slice(0, -3) + "abc" });
  s.check("a tampered token -> 401", r.status === 401, r.status);

  r = await call("/api/ask", { method: "POST", token: ct, body: { question: "How do I cancel my plan?" } });
  s.check("a client question is answered", r.status === 200 && r.data.intent === "question" && /Cancel plan/.test(r.data.answer), JSON.stringify(r.data));
  r = await call("/api/ask", { method: "POST", token: ct, body: { question: "Please add a dark mode" } });
  s.check("a change request is filed automatically (mock ticket)", r.status === 200 && r.data.intent === "change_request" && /MOCK-/.test(r.data.answer), JSON.stringify(r.data));
  r = await call("/api/ask", { method: "POST", token: ct, body: { question: "hello" } });
  s.check("an unclear message goes to the review queue", r.status === 200 && r.data.intent === "unclear", JSON.stringify(r.data));
  const unclearId = r.data.requestId;

  r = await call("/api/requests", { token: ct });
  s.check("a client cannot read the review queue -> 403", r.status === 403, r.status);
  r = await call("/api/requests");
  s.check("no login cannot read the review queue -> 401", r.status === 401, r.status);

  const dt = await login(call, dev);
  s.check("developer login works", !!dt);
  r = await call("/api/requests", { token: dt });
  s.check("the developer sees requests tagged with the client's name", r.status === 200 && r.data.length === 2 && r.data.every((x) => x.client_name === "Staff 1"), JSON.stringify(r.data));
  r = await call("/api/requests?status=needs_review", { token: dt });
  s.check("the needs_review filter finds the unclear message", r.data.length === 1 && r.data[0].raw_message === "hello", JSON.stringify(r.data));
  r = await call(`/api/requests/${unclearId}/approve`, { method: "POST", token: dt, body: { summary: "Reviewed by hand" } });
  s.check("the developer approves an unsure request", r.status === 200 && /MOCK-/.test(r.data.ticket.key), JSON.stringify(r.data));
  r = await call(`/api/requests/${unclearId}/approve`, { method: "POST", token: ct, body: {} });
  s.check("a client cannot approve -> 403", r.status === 403, r.status);

  r = await call("/api/activity", { token: dt });
  const acts = (r.data ?? []).map((a) => a.action);
  s.check("the activity feed records logins, questions and approvals", ["login", "ask", "approve_request", "login_failed", "account_created"].every((a) => acts.includes(a)), acts.join(","));
  r = await call("/api/activity", { token: ct });
  s.check("a client cannot read the activity feed -> 403", r.status === 403, r.status);

  await cli(["revoke", cl.username]);
  r = await call("/api/ask", { method: "POST", token: ct, body: { question: "How do I cancel?" } });
  s.check("a revoked account loses access immediately", r.status === 401, r.status);
  r = await call("/api/auth/login", { method: "POST", body: { username: cl.username, password: cl.password } });
  s.check("a revoked account cannot log in again", r.status === 401, r.status);

  const cl2 = await cli(["create", "--role", "client", "--name", "Staff 2", "--days", "1"]);
  await pool.query("UPDATE accounts SET expires_at = now() - interval '1 hour' WHERE username = $1", [cl2.username]);
  r = await call("/api/auth/login", { method: "POST", body: { username: cl2.username, password: cl2.password } });
  s.check("an expired account cannot log in", r.status === 401, r.status);

  let last;
  for (let i = 0; i < 9; i++) last = await call("/api/auth/login", { method: "POST", body: { username: "nobody", password: `x${i}` } });
  s.check("repeated wrong logins are rate-limited -> 429", last.status === 429, last.status);
  failed = 0;
} catch (e) { console.error(e); } finally {
  be.stop(); mock.close();
  const bad = s.done();
  await pool.end();
  process.exit(bad || failed ? 1 : 0);
}
