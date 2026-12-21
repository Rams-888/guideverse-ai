#!/usr/bin/env node
// A small local page for writing your two datasets quickly and without mistakes.
//   npm run eval:write        then use the page that opens (http://localhost:4100)
//
// You write every message and answer yourself. The page only saves them in the right format,
// warns about repeats, and lets you tick the right page and buttons from the site map.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFile, exec } from "node:child_process";
import { parseCsv, toCsv } from "./csv.mjs";
import { normalize } from "./metrics.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(`--${n}`); return i >= 0 && args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : d; };
const PORT = Number(opt("port", 4100));
const DIR = opt("dir", HERE);
const SITEMAP = opt("sitemap", path.join(process.cwd(), "site-map.json"));
const INTENT = path.join(DIR, "intent.csv"), QA = path.join(DIR, "qa.csv");
const INTENT_COLS = ["utterance", "label"], QA_COLS = ["question", "expected_page", "expected_buttons", "reference_answer"];
const LABELS = ["question", "change_request", "ambiguous"];
const TARGETS = { intent: { total: 300, question: 140, change_request: 140, ambiguous: 20 }, qa: { total: 100 } };

const PROMPTS = {
  question: [
    "Ask where to find something, using a page's own name (for example: where is Billing).",
    "Ask how to do one thing, using the exact button name.",
    "Ask what a button does, without saying how to use it.",
    "Type a question with a spelling mistake in it.",
    "Write a question with no question mark and no capital letters.",
    "Ask the same kind of thing in a long, chatty way.",
    "Ask in a hurry, in three words or fewer.",
    "Ask how to undo or reverse something.",
    "Ask about something that appears on two different pages.",
    "Ask what will happen if you click a button, before clicking it.",
    "Ask something a first-time user would be too shy to ask a person.",
    "Ask 'Can I ...' about a feature that already exists.",
    "Ask for an explanation of a whole page.",
    "Ask how to get back to where you were."
  ],
  change_request: [
    "Ask for a brand-new feature the site does not have.",
    "Complain that one specific button does nothing.",
    "Ask for a visual change: a colour, a size, or where something sits.",
    "Make a request, but phrase it as a polite question ('Can you ...?').",
    "Say something is too slow, and name the page.",
    "Ask for something to be removed.",
    "Ask for a new way to pay, or a new language.",
    "Start with 'It would be nice if ...' or 'I wish ...'.",
    "Report a bug the way you would tell a developer: what you did and what went wrong.",
    "Ask for a setting you can switch on or off.",
    "Ask the site to remember something for you.",
    "Say what is missing from a page, without saying 'please'.",
    "Suggest a different order or layout for a list.",
    "Ask for a notification or an email about something."
  ],
  ambiguous: [
    "Greet the assistant.", "Say thank you.", "Type only the name of a page.",
    "Type a single word that could mean either.", "Say you are confused, without saying what about.",
    "Type half a sentence and stop.", "Type one message that is both a question and a request.",
    "Type something unrelated to the site, like the weather."
  ],
  hard: [
    "Write a request that looks like a question: 'Can you make the font bigger?'",
    "Write a real question that sounds like a request: 'Can I make the font bigger?'",
    "Write a question and a request about the same button, almost word for word.",
    "Write a complaint that could also be read as a question ('Why can't I ...?').",
    "Write a request that contains the word 'how'.",
    "Write a message that mentions a bug but only asks how to work around it."
  ]
};

// ---------------------------------------------------------------------------
// files
// ---------------------------------------------------------------------------
const readRows = (file) => (fs.existsSync(file) ? parseCsv(fs.readFileSync(file, "utf8")) : []);
const backedUp = new Set();
function writeRows(file, rows, cols) {
  if (fs.existsSync(file) && !backedUp.has(file)) {
    const dir = path.join(DIR, ".backup");
    fs.mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, "");
    fs.copyFileSync(file, path.join(dir, `${path.basename(file, ".csv")}-${stamp}.csv`));
    backedUp.add(file);
  }
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, toCsv(rows, cols));
  fs.renameSync(tmp, file);
}
function pagesFromSiteMap() {
  if (!fs.existsSync(SITEMAP)) return [];
  const pages = JSON.parse(fs.readFileSync(SITEMAP, "utf8")).pages ?? [];
  return pages.map((p) => {
    const seen = new Set(), items = [];
    for (const a of p.actions ?? []) for (const alt of String(a.label).split(" / ")) {
      const label = alt.trim(), key = `${a.kind}:${normalize(label)}`;
      if (label && !seen.has(key)) { seen.add(key); items.push({ label, kind: a.kind }); }
    }
    return { route: p.route, title: String(p.title ?? p.route).replace(/ – .*$/, ""), items };
  });
}
const state = () => ({
  intent: readRows(INTENT).map((r, i) => ({ i, utterance: r.utterance, label: r.label })),
  qa: readRows(QA).map((r, i) => ({ i, question: r.question, pages: r.expected_page.split(";").map((x) => x.trim()).filter(Boolean), buttons: r.expected_buttons.split(";").map((x) => x.trim()).filter(Boolean), answer: r.reference_answer })),
  pages: pagesFromSiteMap(), targets: TARGETS, prompts: PROMPTS, files: { intent: INTENT, qa: QA }
});

// ---------------------------------------------------------------------------
// the page
// ---------------------------------------------------------------------------
const PAGE = String.raw`<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>GuideVerse dataset workbench</title>
<style>
:root{--ink:#1b2740;--mute:#5b6780;--line:#d8dee8;--accent:#0b7f70;--bg:#f5f7fa;--bad:#b6410b;--soft:#e3f2ef;--yellow:#ffd43b}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.5 system-ui,"Segoe UI",sans-serif}
main{max-width:900px;margin:0 auto;padding:24px 18px 80px}h1{margin:0;font-size:24px}.sub{color:var(--mute);margin:2px 0 16px}
.tabs{display:flex;gap:8px;margin:14px 0}.tabs button{background:#fff;color:var(--ink);border:1px solid var(--line)}.tabs button.on{background:var(--accent);color:#fff;border-color:var(--accent)}
.card{background:#fff;border:1px solid var(--line);border-radius:10px;padding:16px;margin-bottom:14px}
button{font:inherit;font-weight:600;min-height:44px;padding:0 16px;border-radius:8px;border:1px solid var(--accent);background:var(--accent);color:#fff;cursor:pointer}
button.ghost{background:#fff;color:var(--ink);border-color:var(--line)}button.warn{background:#fff;color:var(--bad);border-color:var(--bad)}button.small{min-height:34px;padding:0 10px;font-size:14px}
button:focus-visible,textarea:focus-visible,input:focus-visible,select:focus-visible{outline:3px solid var(--yellow);outline-offset:2px}
textarea,input[type=text],select{font:inherit;width:100%;padding:10px;border:2px solid var(--line);border-radius:8px;background:#fff;color:var(--ink)}
textarea{min-height:84px;resize:vertical}label{display:block;font-weight:600;margin:0 0 6px}
.row{display:flex;gap:10px;flex-wrap:wrap;align-items:center}.grow{flex:1;min-width:200px}
.bar{height:10px;background:#e8edf3;border-radius:5px;overflow:hidden}.bar i{display:block;height:100%;background:var(--accent)}
.prog{margin-bottom:10px}.prog span{font-size:14px;color:var(--mute)}.prog b{font-size:15px}
.chip{font-size:12px;padding:2px 8px;border-radius:99px;background:var(--soft);color:var(--accent);font-weight:700;white-space:nowrap}
.idea{background:#fff9db;border:1px solid #f0e2a0;border-radius:8px;padding:10px 12px;margin:12px 0}
.msg{min-height:26px;margin:8px 0;font-weight:600}.msg.err{color:var(--bad)}.msg.ok{color:var(--accent)}.dup{color:var(--bad);font-size:14px;min-height:22px}
.item{display:flex;gap:10px;align-items:center;padding:8px 0;border-top:1px solid var(--line)}.item:first-child{border-top:0}.item .t{flex:1;cursor:text;word-break:break-word}
.checks{display:flex;flex-wrap:wrap;gap:8px}.checks label{display:flex;align-items:center;gap:6px;font-weight:500;margin:0;padding:6px 10px;border:1px solid var(--line);border-radius:8px;background:#fff}
pre{background:#101722;color:#e7ecf4;padding:12px;border-radius:8px;overflow:auto;font-size:13px}.note{color:var(--mute);font-size:14px}
</style></head><body><main>
<h1>Dataset workbench</h1><p class="sub">You write the messages. This page keeps them tidy and counts how far you are. Close the CSV files in Excel while you use it.</p>
<div class="tabs" role="tablist"><button id="tab-intent" role="tab">Question or request?</button><button id="tab-qa" role="tab">Answers</button></div>
<div id="view"></div>
<div class="msg" id="msg" role="status" aria-live="polite"></div>
<div class="card"><div class="row"><button class="ghost" id="check">Check my data</button><span class="note">Runs the same check as npm run eval:check</span></div><pre id="checkout" hidden></pre></div>
</main>
<script>
var S = null, tab = "intent", draft = "", draftQ = "", draftA = "", selPages = [], selBtns = [], idea = "", query = "";
var LABELS = ["question", "change_request", "ambiguous"], NICE = { question: "Question", change_request: "Change request", ambiguous: "Ambiguous" };
function $(id) { return document.getElementById(id); }
function el(tag, text, cls) { var e = document.createElement(tag); if (text != null) e.textContent = text; if (cls) e.className = cls; return e; }
function norm(t) { return String(t || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim(); }
function say(text, kind) { var m = $("msg"); m.textContent = text || ""; m.className = "msg " + (kind || ""); }
function api(method, path, body) {
  return fetch(path, { method: method, headers: { "Content-Type": "application/json", "X-Workbench": "1" }, body: body ? JSON.stringify(body) : undefined })
    .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); });
}
function load() { return api("GET", "/api/state").then(function (x) { S = x.d; render(); }); }
function progress(label, n, target) {
  var d = el("div", null, "prog"), top = el("div");
  top.appendChild(el("b", label + "  "));
  top.appendChild(el("span", n + " of " + target));
  var bar = el("div", null, "bar"), i = el("i");
  i.style.width = Math.min(100, Math.round((n / target) * 100)) + "%";
  bar.appendChild(i); d.appendChild(top); d.appendChild(bar); return d;
}
function pickIdea() {
  var c = counts(), T = S.targets.intent, best = null, lowest = 9;
  LABELS.forEach(function (l) { var r = c[l] / T[l]; if (r < lowest) { lowest = r; best = l; } });
  var pool = S.prompts[best].concat(Math.random() < 0.3 ? S.prompts.hard : []);
  idea = pool[Math.floor(Math.random() * pool.length)];
}
function counts() { var c = { question: 0, change_request: 0, ambiguous: 0 }; S.intent.forEach(function (r) { c[r.label]++; }); return c; }

// ---------------- question or request ----------------
function saveIntent(label) {
  var text = $("utt").value.trim();
  if (!text) { say("Type a message first.", "err"); return; }
  api("POST", "/api/intent", { utterance: text, label: label }).then(function (x) {
    if (!x.ok) { say(x.d.error, "err"); return; }
    draft = ""; S = x.d.state; pickIdea(); render(); say("Saved as " + NICE[label] + ".", "ok"); $("utt").focus();
  });
}
function rowView(r, kind) {
  var d = el("div", null, "item"), t = el("span", r.utterance, "t");
  t.title = "Click to edit";
  t.onclick = function () {
    var inp = document.createElement("input"); inp.type = "text"; inp.value = r.utterance; inp.className = "grow"; inp.setAttribute("aria-label", "Edit message");
    var done = false;
    function commit() {
      if (done) return; done = true;
      var v = inp.value.trim();
      if (!v || v === r.utterance) { render(); return; }
      api("PUT", "/api/intent/" + r.i, { expect: r.utterance, utterance: v, label: r.label }).then(function (x) { if (!x.ok) say(x.d.error, "err"); else { S = x.d.state; say("Updated.", "ok"); } render(); });
    }
    inp.onblur = commit; inp.onkeydown = function (e) { if (e.key === "Enter") commit(); if (e.key === "Escape") { done = true; render(); } };
    d.replaceChild(inp, t); inp.focus();
  };
  var sel = document.createElement("select"); sel.setAttribute("aria-label", "Label"); sel.style.width = "auto";
  LABELS.forEach(function (l) { var o = document.createElement("option"); o.value = l; o.textContent = NICE[l]; if (l === r.label) o.selected = true; sel.appendChild(o); });
  sel.onchange = function () { api("PUT", "/api/intent/" + r.i, { expect: r.utterance, utterance: r.utterance, label: sel.value }).then(function (x) { if (!x.ok) say(x.d.error, "err"); else { S = x.d.state; say("Label changed.", "ok"); } render(); }); };
  var del = el("button", "Delete", "warn small"); armDelete(del, function () { return api("DELETE", "/api/intent/" + r.i, { expect: r.utterance }); });
  d.appendChild(t); d.appendChild(sel); d.appendChild(del); return d;
}
function armDelete(btn, run) {
  var armed = false, timer = null;
  btn.onclick = function () {
    if (!armed) { armed = true; btn.textContent = "Sure?"; timer = setTimeout(function () { armed = false; btn.textContent = "Delete"; }, 3000); return; }
    clearTimeout(timer); run().then(function (x) { if (!x.ok) say(x.d.error, "err"); else { S = x.d.state; say("Deleted.", "ok"); } render(); });
  };
}
function renderIntent(v) {
  var c = counts(), T = S.targets.intent;
  var p = el("div", null, "card");
  p.appendChild(progress("All messages", S.intent.length, T.total));
  p.appendChild(progress("Questions", c.question, T.question));
  p.appendChild(progress("Change requests", c.change_request, T.change_request));
  p.appendChild(progress("Ambiguous", c.ambiguous, T.ambiguous));
  v.appendChild(p);

  var f = el("div", null, "card");
  var lab = el("label", "Write one message the way a real user would type it"); lab.setAttribute("for", "utt");
  var ta = document.createElement("textarea"); ta.id = "utt"; ta.value = draft; ta.placeholder = "For example: how do i add a task";
  var dup = el("div", null, "dup"); dup.id = "dup";
  ta.oninput = function () {
    draft = ta.value; var n = norm(ta.value), hit = n && S.intent.filter(function (r) { return norm(r.utterance) === n; })[0];
    dup.textContent = hit ? "Already in your list as " + NICE[hit.label] + "." : "";
  };
  ta.onkeydown = function (e) {
    if (e.altKey && ["1", "2", "3"].indexOf(e.key) >= 0) { e.preventDefault(); saveIntent(LABELS[Number(e.key) - 1]); }
    else if (e.key === "Enter") e.preventDefault();
  };
  f.appendChild(lab); f.appendChild(ta); f.appendChild(dup);
  var row = el("div", null, "row");
  LABELS.forEach(function (l, i) { var b = el("button", NICE[l] + "  (Alt+" + (i + 1) + ")"); b.id = "save-" + l; if (l === "ambiguous") b.className = "ghost"; b.onclick = function () { saveIntent(l); }; row.appendChild(b); });
  f.appendChild(row);
  var ib = el("div", null, "idea"); ib.appendChild(el("b", "Idea for the next one: ")); ib.appendChild(el("span", idea)); ib.id = "idea";
  var more = el("button", "Another idea", "ghost small"); more.style.marginLeft = "10px"; more.onclick = function () { pickIdea(); render(); $("utt").focus(); };
  ib.appendChild(more); f.appendChild(ib);
  f.appendChild(el("div", "Ideas are only prompts to get you started. The wording, and the label you choose, are yours.", "note"));
  v.appendChild(f);

  var r = el("div", null, "card"); r.appendChild(el("b", "Recent"));
  S.intent.slice(-8).reverse().forEach(function (x) { r.appendChild(rowView(x)); });
  v.appendChild(r);

  var s = el("div", null, "card"); var sl = el("label", "Search all " + S.intent.length + " messages"); sl.setAttribute("for", "q");
  var qi = document.createElement("input"); qi.type = "text"; qi.id = "q"; qi.value = query;
  var res = el("div"); res.id = "results";
  function show() { res.textContent = ""; var n = norm(query); if (!n) return; S.intent.filter(function (x) { return norm(x.utterance).indexOf(n) >= 0; }).slice(0, 30).forEach(function (x) { res.appendChild(rowView(x)); }); }
  qi.oninput = function () { query = qi.value; show(); };
  s.appendChild(sl); s.appendChild(qi); s.appendChild(res); v.appendChild(s); show();
}

// ---------------- answers ----------------
function renderQa(v) {
  var T = S.targets.qa, p = el("div", null, "card");
  p.appendChild(progress("All questions", S.qa.length, T.total));
  var per = {}; S.qa.forEach(function (r) { var k = r.pages[0] || "(none)"; per[k] = (per[k] || 0) + 1; });
  S.pages.forEach(function (pg) { p.appendChild(progress(pg.title + "  (" + pg.route + ")", per[pg.route] || 0, Math.ceil(T.total / S.pages.length))); });
  v.appendChild(p);

  var f = el("div", null, "card");
  var l1 = el("label", "The question a user would ask"); l1.setAttribute("for", "qq");
  var q = document.createElement("textarea"); q.id = "qq"; q.value = draftQ; q.oninput = function () { draftQ = q.value; };
  f.appendChild(l1); f.appendChild(q);
  f.appendChild(el("label", "Which page should the answer come from? (tick more than one if several would be right)")).style.marginTop = "12px";
  var pc = el("div", null, "checks");
  S.pages.forEach(function (pg) {
    var lb = el("label"), cb = document.createElement("input"); cb.type = "checkbox"; cb.value = pg.route; cb.checked = selPages.indexOf(pg.route) >= 0;
    cb.onchange = function () { selPages = cb.checked ? selPages.concat([pg.route]) : selPages.filter(function (x) { return x !== pg.route; }); selBtns = selBtns.filter(function (b) { return offered().indexOf(b) >= 0; }); render(); };
    lb.appendChild(cb); lb.appendChild(document.createTextNode(pg.title + " (" + pg.route + ")")); pc.appendChild(lb);
  });
  f.appendChild(pc);
  function offered() { var out = []; S.pages.forEach(function (pg) { if (selPages.indexOf(pg.route) >= 0) pg.items.forEach(function (i) { if (out.indexOf(i.label) < 0) out.push(i.label); }); }); return out; }
  if (selPages.length) {
    f.appendChild(el("label", "Which buttons or boxes should the answer name? (leave empty if none)")).style.marginTop = "12px";
    var bc = el("div", null, "checks"); bc.id = "buttons";
    S.pages.forEach(function (pg) { if (selPages.indexOf(pg.route) < 0) return; pg.items.forEach(function (i) {
      if (bc.querySelector('[value="' + i.label.replace(/"/g, "") + '"]')) return;
      var lb = el("label"), cb = document.createElement("input"); cb.type = "checkbox"; cb.value = i.label; cb.checked = selBtns.indexOf(i.label) >= 0;
      cb.onchange = function () { selBtns = cb.checked ? selBtns.concat([i.label]) : selBtns.filter(function (x) { return x !== i.label; }); };
      lb.appendChild(cb); lb.appendChild(document.createTextNode(i.label + "  (" + i.kind + ")")); bc.appendChild(lb); }); });
    f.appendChild(bc);
  }
  var l2 = el("label", "A good answer, in your own words (this is the reference)"); l2.setAttribute("for", "qa-ans"); l2.style.marginTop = "12px";
  var a = document.createElement("textarea"); a.id = "qa-ans"; a.value = draftA; a.oninput = function () { draftA = a.value; };
  f.appendChild(l2); f.appendChild(a);
  var go = el("button", "Save this question"); go.id = "save-qa"; go.style.marginTop = "12px";
  go.onclick = function () {
    api("POST", "/api/qa", { question: q.value, pages: selPages, buttons: selBtns, answer: a.value }).then(function (x) {
      if (!x.ok) { say(x.d.error, "err"); return; }
      draftQ = ""; draftA = ""; selBtns = []; S = x.d.state; render(); say("Saved.", "ok"); $("qq").focus();
    });
  };
  f.appendChild(go); v.appendChild(f);

  var r = el("div", null, "card"); r.appendChild(el("b", "Recent"));
  S.qa.slice(-8).reverse().forEach(function (x) {
    var d = el("div", null, "item"), t = el("span", x.question + "   ->   " + x.pages.join(" or ") + (x.buttons.length ? "   [" + x.buttons.join(", ") + "]" : ""), "t");
    var del = el("button", "Delete", "warn small"); armDelete(del, function () { return api("DELETE", "/api/qa/" + x.i, { expect: x.question }); });
    d.appendChild(t); d.appendChild(del); r.appendChild(d);
  });
  v.appendChild(r);
}

function render() {
  $("tab-intent").className = tab === "intent" ? "on" : ""; $("tab-qa").className = tab === "qa" ? "on" : "";
  var v = $("view"); v.textContent = "";
  if (!S) return;
  if (!idea) pickIdea();
  if (tab === "intent") renderIntent(v); else renderQa(v);
}
$("tab-intent").onclick = function () { tab = "intent"; say(""); render(); };
$("tab-qa").onclick = function () { tab = "qa"; say(""); render(); };
$("check").onclick = function () { api("POST", "/api/check", {}).then(function (x) { var o = $("checkout"); o.hidden = false; o.textContent = x.d.output || x.d.error; }); };
load();
</script></body></html>`;

// ---------------------------------------------------------------------------
// the server
// ---------------------------------------------------------------------------
const send = (res, code, body, type = "application/json") => { res.writeHead(code, { "Content-Type": type, "Cache-Control": "no-store" }); res.end(type === "application/json" ? JSON.stringify(body) : body); };
const clean = (t) => String(t ?? "").replace(/\s+/g, " ").trim();

function intentRow(b) {
  const utterance = clean(b.utterance), label = String(b.label ?? "");
  if (!utterance) return { error: "Type a message first." };
  if (utterance.length > 300) return { error: "That is too long (300 characters at most)." };
  if (!LABELS.includes(label)) return { error: "Pick question, change request or ambiguous." };
  return { utterance, label };
}

async function handle(req, res) {
  const host = String(req.headers.host ?? "");
  if (host !== `localhost:${PORT}` && host !== `127.0.0.1:${PORT}`) return send(res, 403, { error: "Open this page at http://localhost:" + PORT });
  const url = new URL(req.url, "http://localhost");
  if (req.method === "GET" && url.pathname === "/") return send(res, 200, PAGE, "text/html; charset=utf-8");
  if (req.method === "GET" && url.pathname === "/api/state") return send(res, 200, state());

  if (req.method !== "GET") {
    if (req.headers["x-workbench"] !== "1" || !String(req.headers["content-type"] ?? "").startsWith("application/json")) return send(res, 403, { error: "Not allowed." });
  }
  let raw = "";
  for await (const chunk of req) { raw += chunk; if (raw.length > 20_000) return send(res, 413, { error: "Too much data." }); }
  let b = {};
  try { b = raw ? JSON.parse(raw) : {}; } catch { return send(res, 400, { error: "Bad request." }); }
  const m = /^\/api\/(intent|qa)(?:\/(\d+))?$/.exec(url.pathname);

  if (m && m[1] === "intent") {
    const rows = readRows(INTENT);
    if (req.method === "POST") {
      const r = intentRow(b); if (r.error) return send(res, 400, { error: r.error });
      const dup = rows.find((x) => normalize(x.utterance) === normalize(r.utterance));
      if (dup) return send(res, 409, { error: `Already in your list as ${dup.label}: "${dup.utterance}"` });
      rows.push(r); writeRows(INTENT, rows, INTENT_COLS); return send(res, 200, { state: state() });
    }
    const i = Number(m[2]);
    if (!rows[i]) return send(res, 404, { error: "That row no longer exists. The page will refresh." });
    if (clean(b.expect) !== clean(rows[i].utterance)) return send(res, 409, { error: "That row changed. The page will refresh." });
    if (req.method === "PUT") {
      const r = intentRow(b); if (r.error) return send(res, 400, { error: r.error });
      const dup = rows.find((x, k) => k !== i && normalize(x.utterance) === normalize(r.utterance));
      if (dup) return send(res, 409, { error: `Already in your list as ${dup.label}: "${dup.utterance}"` });
      rows[i] = r; writeRows(INTENT, rows, INTENT_COLS); return send(res, 200, { state: state() });
    }
    if (req.method === "DELETE") { rows.splice(i, 1); writeRows(INTENT, rows, INTENT_COLS); return send(res, 200, { state: state() }); }
  }

  if (m && m[1] === "qa") {
    const rows = readRows(QA);
    if (req.method === "POST") {
      const question = clean(b.question), answer = clean(b.answer);
      const pages = Array.isArray(b.pages) ? b.pages.map(String) : [], buttons = Array.isArray(b.buttons) ? b.buttons.map(String) : [];
      if (!question) return send(res, 400, { error: "Type the question first." });
      if (question.length > 300) return send(res, 400, { error: "The question is too long (300 characters at most)." });
      if (pages.length === 0) return send(res, 400, { error: "Tick at least one page." });
      const known = pagesFromSiteMap(), unknown = pages.filter((p) => !known.some((k) => k.route === p));
      if (unknown.length) return send(res, 400, { error: `Unknown page: ${unknown.join(", ")}` });
      const offered = known.filter((k) => pages.includes(k.route)).flatMap((k) => k.items.map((i) => normalize(i.label)));
      const stray = buttons.filter((x) => !offered.includes(normalize(x)));
      if (stray.length) return send(res, 400, { error: `Not on the page(s) you ticked: ${stray.join(", ")}` });
      if (!answer) return send(res, 400, { error: "Write a reference answer." });
      if (rows.some((x) => normalize(x.question) === normalize(question))) return send(res, 409, { error: "That question is already in your list." });
      rows.push({ question, expected_page: pages.join(";"), expected_buttons: buttons.join(";"), reference_answer: answer });
      writeRows(QA, rows, QA_COLS); return send(res, 200, { state: state() });
    }
    const i = Number(m[2]);
    if (!rows[i]) return send(res, 404, { error: "That row no longer exists. The page will refresh." });
    if (clean(b.expect) !== clean(rows[i].question)) return send(res, 409, { error: "That row changed. The page will refresh." });
    if (req.method === "DELETE") { rows.splice(i, 1); writeRows(QA, rows, QA_COLS); return send(res, 200, { state: state() }); }
  }

  if (req.method === "POST" && url.pathname === "/api/check") {
    return execFile(process.execPath, [path.join(HERE, "check-data.mjs"), "--sitemap", SITEMAP], { cwd: process.cwd(), timeout: 20000 }, (err, stdout, stderr) => send(res, 200, { output: `${stdout}${stderr}`.trim() }));
  }
  send(res, 404, { error: "Not found." });
}

export const server = http.createServer((req, res) => { handle(req, res).catch((e) => { console.error(e); send(res, 500, { error: "Something went wrong." }); }); });
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  server.listen(PORT, "127.0.0.1", () => {
    const url = `http://localhost:${PORT}`;
    console.log(`\nDataset workbench is running at ${url}\nIt saves to:\n  ${INTENT}\n  ${QA}\nA copy of each file is kept in eval/.backup the first time you save.\nPress Ctrl+C here to stop.\n`);
    if (!args.includes("--no-open")) exec(process.platform === "win32" ? `start "" ${url}` : process.platform === "darwin" ? `open ${url}` : `xdg-open ${url}`, () => undefined);
  });
  server.on("error", (e) => { console.error(e.code === "EADDRINUSE" ? `\nPort ${PORT} is busy. Is the workbench already running? Close it (Ctrl+C) or use: node eval/workbench.mjs --port 4101\n` : e); process.exit(1); });
}
