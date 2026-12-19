// Turns evaluation results into one self-contained web page (tables and bar charts, no libraries).
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const pct = (x) => (x == null ? "n/a" : `${(x * 100).toFixed(1)}%`);
const sec = (ms) => (ms == null ? "n/a" : `${(ms / 1000).toFixed(1)} s`);

const CSS = `
:root{--ink:#1b2740;--mute:#5b6780;--line:#d8dee8;--accent:#0b7f70;--bg:#f5f7fa;--bad:#b6410b;--soft:#e3f2ef}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 system-ui,"Segoe UI",sans-serif}
main{max-width:980px;margin:0 auto;padding:28px 20px 60px}h1{margin:0 0 4px;font-size:26px}h2{margin:30px 0 10px;font-size:18px}
.sub{color:var(--mute);margin:0 0 20px}.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:12px}
.card{background:#fff;border:1px solid var(--line);border-radius:8px;padding:14px}.card b{display:block;font-size:26px}.card span{color:var(--mute);font-size:13px}
table{width:100%;border-collapse:collapse;background:#fff;border:1px solid var(--line);border-radius:8px;overflow:hidden;font-size:14px}
th,td{padding:8px 10px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}th{background:var(--ink);color:#fff}td.n{text-align:right;font-variant-numeric:tabular-nums}
.bar{display:inline-block;height:10px;border-radius:5px;background:var(--accent);vertical-align:middle;margin-right:6px}.bar.base{background:#9aa6bb}
.note{color:var(--mute);font-size:13px}.bad{color:var(--bad);font-weight:600}
@media print{body{background:#fff}main{padding:0}}`;

const page = (title, sub, body) => `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>${CSS}</style></head><body><main><h1>${esc(title)}</h1><p class="sub">${esc(sub)}</p>${body}</main></body></html>`;
const card = (value, label) => `<div class="card"><b>${value}</b><span>${esc(label)}</span></div>`;
const bar = (x, cls = "") => `<span class="bar ${cls}" style="width:${Math.round((x ?? 0) * 140)}px"></span>${pct(x)}`;

export function intentHtml(res, items, baseRows) {
  const m = res.metrics, b = res.baseline, labels = ["question", "change_request", "ambiguous"], preds = ["question", "change_request", "unclear"];
  const max = Math.max(1, ...labels.flatMap((l) => preds.map((p) => m.confusion[l][p])));
  const cm = labels.map((l) => `<tr><th>${l}</th>${preds.map((p) => { const n = m.confusion[l][p]; const good = l === p || (l === "ambiguous" && p === "unclear"); return `<td class="n" style="background:${n ? (good ? `rgba(11,127,112,${0.12 + 0.5 * n / max})` : `rgba(182,65,11,${0.1 + 0.5 * n / max})`) : "#fff"}">${n}</td>`; }).join("")}</tr>`).join("");
  const cls = (c) => `<tr><td>${c}</td><td class="n">${m.perClass[c].support}</td><td>${bar(m.perClass[c].precision)}</td><td>${bar(m.perClass[c].recall)}</td><td>${bar(m.perClass[c].f1)}</td></tr><tr><td class="note">&nbsp;&nbsp;keyword rules</td><td class="n note">${b.perClass[c].support}</td><td>${bar(b.perClass[c].precision, "base")}</td><td>${bar(b.perClass[c].recall, "base")}</td><td>${bar(b.perClass[c].f1, "base")}</td></tr>`;
  const errs = m.errors.slice(0, 25).map((e) => `<tr><td>${esc(e.text)}</td><td>${e.label}</td><td class="bad">${e.pred}</td><td class="n">${e.confidence != null ? Number(e.confidence).toFixed(2) : ""}</td></tr>`).join("");
  return page("Question vs. change request: evaluation", `${m.n} labelled utterances  |  ${res.createdAt.slice(0, 10)}${res.failed ? `  |  ${res.failed} failed` : ""}`, `
<div class="cards">${card(pct(m.macroF1), "macro-F1 (AI)")}${card(pct(b.macroF1), "macro-F1 (keyword rules)")}${card(pct(m.answeredAccuracy), "accuracy when it answers")}${card(pct(m.deferralRate), "handed to a human")}</div>
<h2>Confusion matrix</h2><p class="note">Rows are the true label; columns are what the assistant decided. "unclear" means it handed the message to a human.</p>
<table><tr><th></th>${preds.map((p) => `<th>${p}</th>`).join("")}</tr>${cm}</table>
<h2>Precision, recall and F1 per class</h2><p class="note">Hand-overs count against recall but not against precision, because a human then decides. Grey bars: a simple keyword-rule baseline with no AI.</p>
<table><tr><th>Class</th><th>Support</th><th>Precision</th><th>Recall</th><th>F1</th></tr>${cls("question")}${cls("change_request")}</table>
<h2>Strict accuracy and hand-overs</h2><table><tr><td>Strict accuracy (a hand-over only counts as right for ambiguous messages)</td><td class="n">${pct(m.strictAccuracy)}</td></tr><tr><td>Hand-overs that were truly ambiguous</td><td class="n">${pct(m.deferralPrecision)}</td></tr></table>
<h2>Mistakes (most confident first)</h2>${errs ? `<table><tr><th>Utterance</th><th>True label</th><th>Assistant said</th><th>Confidence</th></tr>${errs}</table>` : "<p>No mistakes.</p>"}`);
}

export function qaHtml(res, m) {
  const pages = Object.entries(m.byPage).map(([p, v]) => `<tr><td>${esc(p)}</td><td class="n">${v.n}</td><td>${bar(v.top1 / v.n)}</td><td>${bar(v.top3 / v.n)}</td></tr>`).join("");
  const miss = m.derived.filter((d) => !d.top1 || (d.buttonRecall !== null && d.buttonRecall < 1)).slice(0, 30)
    .map((d) => `<tr><td>${esc(d.question)}</td><td>${esc(d.expectedPages.join(" or "))}</td><td class="${d.top1 ? "" : "bad"}">${esc(d.answered ? d.sources?.[0] ?? "-" : "(handed to a human)")}</td><td>${esc(d.expectedButtons.join(", "))}</td><td>${esc((d.answer ?? "").slice(0, 160))}</td></tr>`).join("");
  return page(`Answer quality: evaluation${res.ablate ? ` (without ${res.ablate})` : ""}`, `${m.n} questions  |  ${res.createdAt.slice(0, 10)}${m.errors ? `  |  ${m.errors} failed` : ""}`, `
<div class="cards">${card(pct(m.top1), "right page first")}${card(pct(m.top3), "right page in top 3")}${card(pct(m.buttonRecall), `buttons mentioned (${m.withButtonsN} questions)`)}${card(pct(m.allButtonsRate), "all expected buttons mentioned")}${card(m.similarity == null ? "n/a" : m.similarity.toFixed(2), "similarity to reference answer")}${card(sec(m.latency.median), "median time per answer")}</div>
<p class="note">Slowest 5% took ${sec(m.latency.p95)}. ${pct(m.answeredRate)} of questions were answered; the rest were treated as change requests or unclear.</p>
<h2>By page</h2><table><tr><th>Expected page</th><th>Questions</th><th>Right page first</th><th>Right page in top 3</th></tr>${pages}</table>
<h2>Where it fell short</h2>${miss ? `<table><tr><th>Question</th><th>Expected page</th><th>Found first</th><th>Expected buttons</th><th>Answer</th></tr>${miss}</table>` : "<p>Nothing missed.</p>"}`);
}
