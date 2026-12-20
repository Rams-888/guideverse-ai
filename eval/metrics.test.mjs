import test from "node:test";
import assert from "node:assert/strict";
import { parseCsv, toCsv } from "./csv.mjs";
import { normalize, containsLabel, cosine, percentile, intentMetrics, keywordBaseline, qaMetrics, cohenKappa, kappaMeaning } from "./metrics.mjs";

const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} !== ${b}`);

test("csv: quotes, commas, doubled quotes, line breaks and a BOM", () => {
  const rows = parseCsv('\uFEFFa,b\n"x, y","say ""hi"""\n"two\nlines",ok\n');
  assert.deepEqual(rows, [{ a: "x, y", b: 'say "hi"' }, { a: "two\nlines", b: "ok" }]);
  assert.equal(toCsv([{ a: 'q"1', b: "x,y" }], ["a", "b"]), 'a,b\n"q""1","x,y"\n');
});

test("containsLabel: ignores case and punctuation, needs whole words, accepts either half of A / B", () => {
  assert.ok(containsLabel("Click Add task, then confirm.", "Add task"));
  assert.ok(containsLabel("click 'Cancel plan'!", "cancel plan"));
  assert.ok(!containsLabel("Add tasks quickly", "Add task"));
  assert.ok(containsLabel("Press Mark done.", "Reopen / Mark done"));
  assert.ok(!containsLabel("nothing here", "Reopen / Mark done"));
  assert.equal(normalize("  Hello,   WORLD! "), "hello world");
});

test("cosine and percentile", () => {
  close(cosine([1, 0], [1, 0]), 1);
  close(cosine([1, 0], [0, 1]), 0);
  assert.equal(percentile([5, 1, 3, 2, 4], 50), 3);
  assert.equal(percentile([1, 2, 3, 4, 100], 95), 100);
  assert.equal(percentile([], 50), null);
});

test("intent metrics: hand-checked example, and hand-overs count as misses (not wrong answers)", () => {
  const rows = [
    { label: "question", pred: "question" }, { label: "question", pred: "question" }, { label: "question", pred: "change_request" },
    { label: "question", pred: "unclear" },
    { label: "change_request", pred: "change_request" }, { label: "change_request", pred: "change_request" },
    { label: "change_request", pred: "question" },
    { label: "ambiguous", pred: "unclear" }, { label: "ambiguous", pred: "question" }
  ].map((r) => ({ text: "x", confidence: 0.9, ...r }));
  const m = intentMetrics(rows);
  assert.equal(m.n, 9);
  // question: tp=2, fp=2 (change->question, ambiguous->question), fn=2 (->change, ->unclear)
  close(m.perClass.question.precision, 2 / 4); close(m.perClass.question.recall, 2 / 4);
  // change_request: tp=2, fp=1, fn=1
  close(m.perClass.change_request.precision, 2 / 3); close(m.perClass.change_request.recall, 2 / 3);
  close(m.perClass.change_request.f1, 2 / 3);
  close(m.macroF1, (0.5 + 2 / 3) / 2);
  close(m.strictAccuracy, 5 / 9);            // 2 + 2 + 1 ambiguous->unclear
  close(m.answeredAccuracy, 4 / 7);          // 7 answered, 4 right
  close(m.deferralRate, 2 / 9);
  close(m.deferralPrecision, 1 / 2);
  assert.equal(m.confusion.question.unclear, 1);
  assert.equal(m.errors.length, 4);
});

test("intent metrics: empty classes give null, not a crash", () => {
  const m = intentMetrics([{ label: "question", pred: "question", text: "a", confidence: 1 }]);
  assert.equal(m.perClass.change_request.precision, null);
  close(m.perClass.question.f1, 1);
});

test("keyword baseline catches obvious requests and passes plain questions", () => {
  assert.equal(keywordBaseline("Please add a dark mode"), "change_request");
  assert.equal(keywordBaseline("The save button doesn't work"), "change_request");
  assert.equal(keywordBaseline("How do I cancel my plan?"), "question");
  assert.equal(keywordBaseline("Where can I change my password?"), "question");
});

test("qa metrics: page hit, top-3, button recall, hand-overs, errors and latency", () => {
  const base = { expectedPages: ["/billing"], expectedButtons: ["Cancel plan"], intent: "question", sources: ["/billing", "/help", "/tasks"], answer: "Click Cancel plan.", latencyMs: 1000, similarity: 0.8 };
  const m = qaMetrics([
    base,
    { ...base, sources: ["/help", "/billing", "/tasks"], answer: "Go to Billing." },          // top3 only, no button
    { ...base, intent: "change_request", sources: [], answer: "(not saved)" },              // handed over
    { ...base, expectedPages: ["/tasks", "/dashboard"], sources: ["/dashboard"], expectedButtons: [], latencyMs: 3000 },
    { ...base, error: "timeout" }
  ]);
  assert.equal(m.n, 5); assert.equal(m.errors, 1);
  close(m.answeredRate, 3 / 4); close(m.top1, 2 / 4); close(m.top3, 3 / 4);
  close(m.buttonRecall, (1 + 0 + 0) / 3);        // 3 items expected buttons: found, missed, handed over
  assert.equal(m.withButtonsN, 3);
  close(m.allButtonsRate, 1 / 3);
  assert.equal(m.latency.median, 1000); assert.equal(m.latency.p95, 3000);
  assert.equal(m.byPage["/billing"].n, 3);
});

test("kappa: hand-worked example (yes/yes 20, yes/no 5, no/yes 10, no/no 15 gives 0.4)", () => {
  const pairs = [...Array(20).fill(["question", "question"]), ...Array(5).fill(["question", "change_request"]), ...Array(10).fill(["change_request", "question"]), ...Array(15).fill(["change_request", "change_request"])];
  const k = cohenKappa(pairs);
  close(k.agreement, 0.7); close(k.kappa, 0.4);
  assert.equal(kappaMeaning(k.kappa), "fair");   // 0.40 is the top of "fair" on the Landis and Koch scale
  assert.equal(kappaMeaning(0.41), "moderate");
  assert.equal(kappaMeaning(0.71), "substantial");
});

test("kappa: perfect agreement is 1, and empty input does not crash", () => {
  close(cohenKappa([["question", "question"], ["change_request", "change_request"]]).kappa, 1);
  assert.equal(cohenKappa([]).kappa, null);
  assert.equal(kappaMeaning(0.85), "almost perfect");
});
