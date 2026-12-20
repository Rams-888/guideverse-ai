// All the maths for the evaluation. Pure functions, so they can be unit-tested.

export const normalize = (t) => String(t ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

// Does the answer mention this button/field? A label like "Reopen / Mark done" counts if either part appears.
export function containsLabel(answer, label) {
  const a = ` ${normalize(answer)} `;
  return String(label).split(" / ").some((alt) => {
    const n = normalize(alt);
    return n !== "" && a.includes(` ${n} `);
  });
}

export function cosine(a, b) {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

export function percentile(values, p) {
  if (values.length === 0) return null;
  const s = [...values].sort((x, y) => x - y);
  const idx = Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1));
  return s[idx];
}
const mean = (v) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : null);
const ratio = (a, b) => (b === 0 ? null : a / b);
const f1 = (p, r) => (p == null || r == null || p + r === 0 ? (p === 0 || r === 0 ? 0 : null) : (2 * p * r) / (p + r));

// ---------------------------------------------------------------------------
// Question vs. change request
// rows: { text, label: question | change_request | ambiguous, pred: question | change_request | unclear, confidence }
// "unclear" means the assistant handed the message to a human (it abstained).
// ---------------------------------------------------------------------------
export const TRUE_LABELS = ["question", "change_request", "ambiguous"];
export const PREDICTIONS = ["question", "change_request", "unclear"];

export function intentMetrics(rows) {
  const confusion = Object.fromEntries(TRUE_LABELS.map((t) => [t, Object.fromEntries(PREDICTIONS.map((p) => [p, 0]))]));
  for (const r of rows) confusion[r.label][r.pred]++;

  const perClass = {};
  for (const c of ["question", "change_request"]) {
    const tp = rows.filter((r) => r.label === c && r.pred === c).length;
    const fp = rows.filter((r) => r.label !== c && r.pred === c).length;
    const fn = rows.filter((r) => r.label === c && r.pred !== c).length; // includes hand-overs to a human
    const precision = ratio(tp, tp + fp);
    const recall = ratio(tp, tp + fn);
    perClass[c] = { tp, fp, fn, support: tp + fn, precision, recall, f1: f1(precision, recall) };
  }
  const answered = rows.filter((r) => r.pred !== "unclear");
  const deferred = rows.filter((r) => r.pred === "unclear");
  const correct = (r) => r.label === r.pred || (r.label === "ambiguous" && r.pred === "unclear");
  const macro = [perClass.question.f1, perClass.change_request.f1].filter((x) => x != null);

  return {
    n: rows.length,
    confusion,
    perClass,
    macroF1: macro.length ? mean(macro) : null,
    strictAccuracy: ratio(rows.filter(correct).length, rows.length),
    answeredAccuracy: ratio(answered.filter((r) => r.label === r.pred).length, answered.length),
    deferralRate: ratio(deferred.length, rows.length),
    deferralPrecision: ratio(deferred.filter((r) => r.label === "ambiguous").length, deferred.length),
    errors: rows
      .filter((r) => !correct(r))
      .sort((a, b) => (b.confidence ?? 0) - (a.confidence ?? 0))
  };
}

// A simple rule-based classifier to compare against (no AI): the "is the AI worth it?" baseline.
const CHANGE_WORDS =
  /\b(please add|add (a|an|two|some|the)|add support|wish|would be (great|nice|good|helpful)|it would help|should (show|ask|have|be|let|work|also)|can you (add|make|change|remove|fix)|could you (add|make|change|remove|fix)|doesn'?t work|does not work|not working|broken|bug|freez\w*|fix the|too (slow|small|big)|make the|remove the|i'?d like|i need an option|need a|allow me|let me|support for|we need|i wish|why can'?t i)\b/i;
export const keywordBaseline = (text) => (CHANGE_WORDS.test(text) ? "change_request" : "question");

// ---------------------------------------------------------------------------
// Answer quality
// item: { expectedPages[], expectedButtons[], intent, sources[] (routes), answer, latencyMs, similarity, error }
// ---------------------------------------------------------------------------
export function qaMetrics(items) {
  const valid = items.filter((i) => !i.error);
  const derived = valid.map((i) => {
    const answered = i.intent === "question";
    const top1 = answered && i.expectedPages.includes(i.sources[0]);
    const top3 = answered && i.sources.some((s) => i.expectedPages.includes(s));
    const found = i.expectedButtons.filter((b) => containsLabel(i.answer, b)).length;
    const buttonRecall = answered && i.expectedButtons.length ? found / i.expectedButtons.length : i.expectedButtons.length ? 0 : null;
    return { ...i, answered, top1, top3, buttonRecall };
  });
  const withButtons = derived.filter((d) => d.buttonRecall !== null);
  const sims = derived.filter((d) => d.answered && d.similarity != null).map((d) => d.similarity);
  const lat = derived.map((d) => d.latencyMs).filter((x) => x != null);

  const byPage = {};
  for (const d of derived) {
    const page = d.expectedPages[0] ?? "(none)";
    byPage[page] ??= { n: 0, top1: 0, top3: 0 };
    byPage[page].n++;
    byPage[page].top1 += d.top1 ? 1 : 0;
    byPage[page].top3 += d.top3 ? 1 : 0;
  }
  return {
    n: items.length,
    errors: items.length - valid.length,
    answeredRate: ratio(derived.filter((d) => d.answered).length, derived.length),
    top1: ratio(derived.filter((d) => d.top1).length, derived.length),
    top3: ratio(derived.filter((d) => d.top3).length, derived.length),
    buttonRecall: mean(withButtons.map((d) => d.buttonRecall)),
    allButtonsRate: ratio(withButtons.filter((d) => d.buttonRecall === 1).length, withButtons.length),
    withButtonsN: withButtons.length,
    similarity: mean(sims),
    latency: { mean: mean(lat), median: percentile(lat, 50), p95: percentile(lat, 95) },
    byPage,
    derived
  };
}

// ---------------------------------------------------------------------------
// How much two people agree when labelling the same messages (Cohen's kappa).
// pairs: [[labelFromPersonA, labelFromPersonB], ...]
// 1.0 = perfect agreement, 0 = no better than chance.
// ---------------------------------------------------------------------------
export function cohenKappa(pairs, labels = TRUE_LABELS) {
  const n = pairs.length;
  if (n === 0) return { n: 0, agreement: null, kappa: null };
  const agree = pairs.filter(([a, b]) => a === b).length;
  const po = agree / n;
  const pe = labels.reduce((sum, l) => sum + (pairs.filter(([a]) => a === l).length / n) * (pairs.filter(([, b]) => b === l).length / n), 0);
  return { n, agreement: po, kappa: pe === 1 ? 1 : (po - pe) / (1 - pe) };
}

export function kappaMeaning(k) {
  // Landis and Koch (1977), the scale most reports quote. Upper edges are inclusive.
  if (k == null) return "n/a";
  const r = Math.round(k * 100) / 100;
  if (r < 0) return "poor (worse than chance)";
  if (r <= 0.2) return "slight";
  if (r <= 0.4) return "fair";
  if (r <= 0.6) return "moderate";
  if (r <= 0.8) return "substantial";
  return "almost perfect";
}
