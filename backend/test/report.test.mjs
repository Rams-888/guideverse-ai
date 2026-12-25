import { prepareDatabase, resetData, startMock, startBackend, cli, client, suite, login, pdfText, docxText } from "./helpers.mjs";

const s = suite("Reports: asking, downloading PDF and Word, permissions");
const pool = await prepareDatabase();
// keyword "embeddings" so a question about billing lands on the billing page
const vec = (t) => { t = t.toLowerCase(); const v = Array(768).fill(0.01); if (/billing|plan|payment|card/.test(t)) v[0] = 1; if (/task/.test(t)) v[1] = 1; if (/help|faq/.test(t)) v[2] = 1; return v; };
const mock = await startMock({
  embed: vec,
  classify: (t) => (/please add|wish/i.test(t) ? { intent: "change_request", confidence: 0.92, summary: "Add a dark mode" } : { intent: "question", confidence: 0.96, summary: "" }),
  chat: (j) => (/user guide/i.test(j.messages?.[0]?.content ?? "") ? "AI OVERVIEW TEXT: a friendly summary." : "Head to Billing and click Cancel plan.")
});
const be1 = await startBackend({ port: 4603 });
const be2 = await startBackend({ port: 4604, env: { REPORT_AI_OVERVIEW: "true" } });
const call = client(be1.base), call2 = client(be2.base);
let failed = 1;
try {
  await resetData(pool);
  const pages = [
    ["/login", "Log in – TaskFlow", "The Log in page.", [{ label: "Log in", kind: "button" }]],
    ["/billing", "Billing – TaskFlow", "Manage your plan and payment method. Sections: Current plan, Payment method.",
      [{ label: "Yes, cancel plan", kind: "button" }, { label: "Keep plan", kind: "button" }, { label: "Cancel plan", kind: "button" }, { label: "Subscribe to Pro", kind: "button" }, { label: "Update payment method", kind: "button" }, { label: "Card number", kind: "input" }]],
    ["/tasks", "Tasks – TaskFlow", "Add tasks and tick them off as you finish. Click \u2192 to continue \u2713 done.", [{ label: "Add task", kind: "button" }, { label: "Reopen / Mark done", kind: "button" }, { label: "Remove", kind: "button" }, { label: "New task", kind: "input" }]],
    ["/help", "Help – TaskFlow", "Quick answers to common questions. Common questions: How do I reset my password?", []]
  ];
  for (const [route, title, description, actions] of pages) await call("/api/pages", { method: "POST", body: { route, title, description, actions } });
  const c1 = await cli(["create", "--role", "client", "--name", "Staff 1", "--days", "7"]);
  const c2 = await cli(["create", "--role", "client", "--name", "Staff 2", "--days", "7"]);
  const t1 = await login(call, c1), t2 = await login(call, c2), t3 = await login(call2, c1);

  let r = await call("/api/ask", { method: "POST", token: t1, body: { question: "Give me a report on billing" } });
  s.check("asking for a report returns a report, not a normal answer", r.status === 200 && r.data.intent === "report" && r.data.report?.id && r.data.report.title === "How Billing works", JSON.stringify(r.data));
  const rep = r.data.report;
  for (const [q, want] of [["How do I cancel my plan?", "question"], ["Please add a dark mode", "change_request"], ["Where can I get a report?", "question"]]) {
    const x = await call("/api/ask", { method: "POST", token: t1, body: { question: q } });
    s.check(`"${q}" is still a normal ${want}`, x.data.intent === want, JSON.stringify(x.data));
  }

  r = await call(`/api/reports/${rep.id}/pdf`, { token: t1, raw: true });
  s.check("the PDF downloads with the right type and file name", r.status === 200 && r.type === "application/pdf" && /how-billing-works\.pdf/.test(r.disp) && r.buf.subarray(0, 4).toString() === "%PDF", `${r.status} ${r.type} ${r.disp}`);
  let txt = pdfText(r.buf);
  s.check("the PDF has the title and who it was prepared for", /How Billing works/.test(txt) && /Prepared for Staff 1/.test(txt), txt.slice(0, 300));
  s.check("the PDF lists every button and field on the page", ["Cancel plan", "Update payment method", "Subscribe to Pro", "Keep plan", "Card number"].every((w) => txt.includes(w)), txt);
  s.check("the PDF explains them in plain words", txt.includes("Cancels your plan.") && txt.includes("Saves your new payment method."), txt);
  s.check("the PDF shows related pages and drops the Sections text", /Related pages/.test(txt) && !/Sections:/.test(txt), txt);
  s.check("the PDF does not include the login page", !/Log in/.test(txt));
  s.check("the AI overview is OFF by default (fast)", !/AI OVERVIEW TEXT/.test(txt));

  r = await call(`/api/reports/${rep.id}/docx`, { token: t1, raw: true });
  s.check("the Word file downloads as a real .docx", r.status === 200 && /wordprocessingml/.test(r.type) && /\.docx/.test(r.disp) && r.buf.subarray(0, 2).toString() === "PK", `${r.status} ${r.type}`);
  const xml = await docxText(r.buf);
  s.check("the Word file has the title, buttons and explanations", ["How Billing works", "Cancel plan", "Update payment method", "Cancels your plan."].every((w) => xml.includes(w)), xml.slice(0, 200));

  r = await call("/api/ask", { method: "POST", token: t1, body: { question: "I want a user guide for the whole site" } });
  s.check("a whole-site request makes a site guide", r.data.intent === "report" && r.data.report.title === "TaskFlow user guide", JSON.stringify(r.data));
  const big = await call(`/api/reports/${r.data.report.id}/pdf`, { token: t1, raw: true });
  txt = pdfText(big.buf);
  s.check("the site guide covers every page except login", ["Billing", "Tasks", "Help"].every((w) => txt.includes(w)) && !/Log in/.test(txt), txt.slice(0, 400));
  s.check("a page with nothing to click says so", /nothing to click/.test(txt), txt);
  s.check("combined labels are split into separate rows", /Reopen/.test(txt) && /Mark done/.test(txt), txt);
  s.check("odd characters in descriptions do not break the PDF", big.status === 200);

  r = await call(`/api/reports/${rep.id}/pdf`);
  s.check("no login -> 401", r.status === 401, r.status);
  r = await call(`/api/reports/${rep.id}/pdf`, { token: t2, raw: true });
  s.check("another client cannot download it -> 404", r.status === 404, r.status);
  r = await call("/api/reports/nope/pdf", { token: t1, raw: true });
  s.check("an unknown report -> 404", r.status === 404, r.status);
  r = await call(`/api/reports/${rep.id}/exe`, { token: t1 });
  s.check("an unsupported format -> 400", r.status === 400, r.status);

  const dev = await cli(["create", "--role", "developer", "--name", "Rams"]);
  const acts = ((await call("/api/activity", { token: await login(call, dev) })).data ?? []).map((a) => a.action);
  s.check("the seller feed records report_prepared and report_download", acts.includes("report_prepared") && acts.includes("report_download"), acts.join());

  r = await call2("/api/ask", { method: "POST", token: t3, body: { question: "Give me a report on billing" } });
  const ai = await call2(`/api/reports/${r.data.report.id}/pdf`, { token: t3, raw: true });
  s.check("with REPORT_AI_OVERVIEW=true the AI overview is used", /AI OVERVIEW TEXT/.test(pdfText(ai.buf)));
  failed = 0;
} catch (e) { console.error(e); } finally {
  be1.stop(); be2.stop(); mock.close();
  const bad = s.done();
  await pool.end();
  process.exit(bad || failed ? 1 : 0);
}
