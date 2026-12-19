#!/usr/bin/env node
// Runs the real assistant over your datasets and measures it.
//
//   npm run eval:intent                 question vs. change request  (uses eval/intent.csv)
//   npm run eval:qa                     answer quality               (uses eval/qa.csv)
//   npm run eval:qa:noactions           same, with the button lists hidden from the AI (baseline)
//   npm run eval:compare -- a.json b.json
//
// Needs: Docker, Ollama and the backend running, and a developer account:
//   set EVAL_USER and EVAL_PASS (or pass --user and --pass).
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { parseCsv, toCsv } from "./csv.mjs";
import { intentMetrics, keywordBaseline, qaMetrics, cosine } from "./metrics.mjs";
import { intentHtml, qaHtml } from "./render.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const mode = args[0];
const opt = (n, d) => { const i = args.indexOf(`--${n}`); return i >= 0 && args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : d; };
const has = (n) => args.includes(`--${n}`);
const die = (m) => { console.error(`\n${m}\n`); process.exit(1); };
const pct = (x) => (x == null ? "n/a" : `${(x * 100).toFixed(1)}%`);
const sec = (ms) => (ms == null ? "n/a" : `${(ms / 1000).toFixed(1)} s`);

const BASE = opt("base", "http://localhost:4000").replace(/\/$/, "");
const OLLAMA = opt("ollama", "http://localhost:11434");
const ABLATE = opt("ablate", null);
const LIMIT = opt("limit", null) ? Number(opt("limit")) : null;
let token = "";

// ---------------------------------------------------------------------------
async function login() {
  const username = opt("user", process.env.EVAL_USER), password = opt("pass", process.env.EVAL_PASS);
  if (!username || !password) die("Give the developer login: set EVAL_USER and EVAL_PASS, or use --user and --pass.");
  const r = await fetch(`${BASE}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username, password }) }).catch(() => die(`Cannot reach the backend at ${BASE}. Is it running?`));
  const d = await r.json();
  if (!r.ok) die(`Login failed: ${d.error}`);
  if (d.role !== "developer") die("The evaluation must use the DEVELOPER account (client accounts are recorded in the review queue).");
  token = d.token;
}

async function post(pathname, body, extraHeaders = {}) {
  for (let attempt = 1; ; attempt++) {
    try {
      const t0 = Date.now();
      const r = await fetch(BASE + pathname, {
        method: "POST", signal: AbortSignal.timeout(300_000),
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}`, ...extraHeaders },
        body: JSON.stringify(body)
      });
      if (r.status === 401 && attempt === 1) { await login(); continue; }
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return { data: await r.json(), ms: Date.now() - t0 };
    } catch (e) {
      if (attempt >= 3) throw e;
      await new Promise((ok) => setTimeout(ok, 2000));
    }
  }
}

async function embed(text) {
  const r = await fetch(`${OLLAMA}/api/embeddings`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model: "nomic-embed-text", prompt: text }) });
  return (await r.json()).embedding;
}

// Runs every row, saving after each one so a stopped run can carry on where it left off.
async function runAll(rows, keyOf, work, partialFile) {
  if (has("fresh") && fs.existsSync(partialFile)) fs.unlinkSync(partialFile);
  const done = new Map();
  if (fs.existsSync(partialFile)) for (const line of fs.readFileSync(partialFile, "utf8").split("\n")) if (line.trim()) { try { const o = JSON.parse(line); done.set(o.key, o); } catch { /* ignore half-written line */ } }
  const results = []; let fresh = 0; const start = Date.now();
  const already = rows.filter((r, i) => done.has(keyOf(r, i))).length;
  if (already) console.log(`Carrying on: ${already} of ${rows.length} were finished in an earlier run.`);
  for (let i = 0; i < rows.length; i++) {
    const key = keyOf(rows[i], i);
    if (done.has(key)) { results.push(done.get(key)); continue; }
    let obj;
    try { obj = { key, ...(await work(rows[i])) }; } catch (e) { obj = { key, error: String(e.message ?? e) }; }
    fs.appendFileSync(partialFile, JSON.stringify(obj) + "\n");
    results.push(obj); fresh++;
    const left = rows.length - i - 1, eta = ((Date.now() - start) / fresh) * left;
    process.stdout.write(`\r  ${i + 1}/${rows.length}  (${Math.round(((i + 1) / rows.length) * 100)}%)   ${eta < 60000 ? "under a minute left" : `about ${Math.ceil(eta / 60000)} min left`}   `);
  }
  process.stdout.write("\n");
  return results;
}

const stamp = () => new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "").replace(/^(\d{8})/, "$1-");
const keyFor = (text, i) => `${i}:${crypto.createHash("sha1").update(text).digest("hex").slice(0, 10)}`;
function save(kind, result, csvRows, csvCols, html) {
  const dir = path.join(HERE, "results");
  fs.mkdirSync(dir, { recursive: true });
  const name = `${kind}${ABLATE ? "-no" + ABLATE : ""}-${stamp()}`;
  fs.writeFileSync(path.join(dir, `${name}.json`), JSON.stringify(result, null, 2));
  fs.writeFileSync(path.join(dir, `${name}.csv`), toCsv(csvRows, csvCols));
  fs.writeFileSync(path.join(dir, `${name}.html`), html);
  console.log(`\nSaved in eval/results/:\n  ${name}.html  (open this in your browser: tables and charts)\n  ${name}.csv   (every item, for error analysis)\n  ${name}.json  (all numbers)`);
}

// ---------------------------------------------------------------------------
async function runIntent() {
  const file = opt("file", path.join(HERE, "intent.csv"));
  let rows = parseCsv(fs.readFileSync(file, "utf8")).filter((r) => ["question", "change_request", "ambiguous"].includes(r.label) && r.utterance);
  if (LIMIT) rows = rows.slice(0, LIMIT);
  if (!rows.length) die("No usable rows in intent.csv (columns: utterance,label).");
  console.log(`Question vs. change request: ${rows.length} utterances\n`);
  const done = await runAll(rows, (r, i) => keyFor(r.utterance, i), async (r) => {
    const { data, ms } = await post("/api/classify", { message: r.utterance });
    return { pred: data.intent, confidence: data.confidence, latencyMs: ms };
  }, path.join(HERE, "results", ".partial-intent.jsonl"));

  const items = rows.map((r, i) => ({ text: r.utterance, label: r.label, ...done[i] })).filter((x) => !x.error);
  const failed = rows.length - items.length;
  const m = intentMetrics(items);
  const baseRows = items.map((x) => ({ ...x, pred: keywordBaseline(x.text) }));
  const b = intentMetrics(baseRows);
  const result = { kind: "intent", createdAt: new Date().toISOString(), base: BASE, file: path.basename(file), failed, metrics: m, baseline: b };
  const P = (c) => `precision ${pct(m.perClass[c].precision)}  recall ${pct(m.perClass[c].recall)}  F1 ${pct(m.perClass[c].f1)}`;
  console.log(`\n  macro-F1                 ${pct(m.macroF1)}   (keyword baseline ${pct(b.macroF1)})\n  question                 ${P("question")}\n  change_request           ${P("change_request")}\n  accuracy when it answers ${pct(m.answeredAccuracy)}\n  handed to a human        ${pct(m.deferralRate)}${failed ? `\n  ${failed} item(s) failed and were left out` : ""}`);
  save("intent", result, baseRows.map((x) => ({ utterance: x.text, label: x.label, predicted: items.find((i) => i.text === x.text)?.pred, confidence: x.confidence, keyword_baseline: x.pred })),
    ["utterance", "label", "predicted", "confidence", "keyword_baseline"], intentHtml(result, items, baseRows));
}

async function runQa() {
  const file = opt("file", path.join(HERE, "qa.csv"));
  let rows = parseCsv(fs.readFileSync(file, "utf8")).filter((r) => r.question && r.expected_page);
  if (LIMIT) rows = rows.slice(0, LIMIT);
  if (!rows.length) die("No usable rows in qa.csv (columns: question,expected_page,expected_buttons,reference_answer).");
  console.log(`Answer quality: ${rows.length} questions${ABLATE ? `   (ablation: ${ABLATE} hidden from the AI)` : ""}\n`);
  const headers = { "x-guideverse-eval": "1", ...(ABLATE ? { "x-guideverse-ablate": ABLATE } : {}) };
  const done = await runAll(rows, (r, i) => keyFor(r.question, i), async (r) => {
    const { data, ms } = await post("/api/ask", { question: r.question }, headers);
    let similarity = null;
    if (!has("no-sim") && data.intent === "question" && r.reference_answer) {
      try { similarity = cosine(await embed(data.answer), await embed(r.reference_answer)); } catch { /* Ollama embeddings unavailable */ }
    }
    return { intent: data.intent, answer: data.answer, sources: (data.sources ?? []).map((s) => s.route), latencyMs: ms, similarity };
  }, path.join(HERE, "results", `.partial-qa${ABLATE ? "-no" + ABLATE : ""}.jsonl`));

  const items = rows.map((r, i) => ({
    question: r.question, reference: r.reference_answer,
    expectedPages: r.expected_page.split(";").map((x) => x.trim()).filter(Boolean),
    expectedButtons: r.expected_buttons.split(";").map((x) => x.trim()).filter(Boolean), ...done[i]
  }));
  const m = qaMetrics(items);
  const result = { kind: "qa", createdAt: new Date().toISOString(), base: BASE, ablate: ABLATE, file: path.basename(file), metrics: { ...m, derived: undefined }, items: m.derived };
  console.log(`\n  right page first       ${pct(m.top1)}\n  right page in top 3    ${pct(m.top3)}\n  buttons mentioned      ${pct(m.buttonRecall)}   (all of them: ${pct(m.allButtonsRate)}, ${m.withButtonsN} questions)\n  answer similarity      ${m.similarity == null ? "n/a" : m.similarity.toFixed(3)}\n  answered (not handed over) ${pct(m.answeredRate)}\n  time per answer        median ${sec(m.latency.median)}, slowest 5% ${sec(m.latency.p95)}${m.errors ? `\n  ${m.errors} item(s) failed and were left out` : ""}`);
  save("qa", result, m.derived.map((d) => ({ question: d.question, expected_page: d.expectedPages.join(";"), first_source: d.sources?.[0] ?? "", answered: d.answered, top1: d.top1, top3: d.top3, button_recall: d.buttonRecall ?? "", similarity: d.similarity?.toFixed(3) ?? "", latency_ms: d.latencyMs, answer: d.answer })),
    ["question", "expected_page", "first_source", "answered", "top1", "top3", "button_recall", "similarity", "latency_ms", "answer"], qaHtml(result, m));
}

function compare() {
  const [a, b] = [args[1], args[2]];
  if (!a || !b) die("Usage: npm run eval:compare -- eval/results/first.json eval/results/second.json");
  const A = JSON.parse(fs.readFileSync(a, "utf8")), B = JSON.parse(fs.readFileSync(b, "utf8"));
  if (A.kind !== B.kind) die("Both files must be the same kind of run.");
  const rows = A.kind === "qa"
    ? [["Right page first", "top1"], ["Right page in top 3", "top3"], ["Buttons mentioned", "buttonRecall"], ["All buttons mentioned", "allButtonsRate"], ["Answered (not handed over)", "answeredRate"]]
    : [["Macro-F1", "macroF1"], ["Accuracy when it answers", "answeredAccuracy"], ["Handed to a human", "deferralRate"]];
  const label = (x) => (x.ablate ? `without ${x.ablate}` : "full system");
  console.log(`\n| Measure | ${label(A)} | ${label(B)} | Difference |\n|---|---|---|---|`);
  for (const [name, key] of rows) {
    const x = A.metrics[key], y = B.metrics[key];
    console.log(`| ${name} | ${pct(x)} | ${pct(y)} | ${x == null || y == null ? "n/a" : `${((y - x) * 100).toFixed(1)} points`} |`);
  }
  console.log("");
}

if (mode === "compare") compare();
else if (mode === "intent" || mode === "qa") { await login(); await (mode === "intent" ? runIntent() : runQa()); }
else die("Use: intent, qa or compare.  (See eval/README.md)");
