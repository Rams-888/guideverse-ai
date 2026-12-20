#!/usr/bin/env node
// Measures how much two people agree when they label the same utterances.
//
//   npm run eval:sample             makes eval/second-labeler.csv: 50 utterances WITHOUT labels for a second person
//   npm run eval:agree              compares their labels with yours and prints the agreement and kappa
//
// Options: --n 50   --seed 42   --a eval/intent.csv   --b eval/second-labeler.csv
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseCsv, toCsv } from "./csv.mjs";
import { normalize, cohenKappa, kappaMeaning, TRUE_LABELS } from "./metrics.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const mode = args[0];
const opt = (n, d) => { const i = args.indexOf(`--${n}`); return i >= 0 && args[i + 1] ? args[i + 1] : d; };
const A = opt("a", path.join(HERE, "intent.csv"));
const B = opt("b", path.join(HERE, "second-labeler.csv"));
const die = (m) => { console.error(`\n${m}\n`); process.exit(1); };

// Same shuffle every time for the same seed, so the sample can be recreated.
function seeded(seed) { let t = seed >>> 0; return () => { t += 0x6d2b79f5; let x = Math.imul(t ^ (t >>> 15), 1 | t); x ^= x + Math.imul(x ^ (x >>> 7), 61 | x); return ((x ^ (x >>> 14)) >>> 0) / 4294967296; }; }

if (mode === "sample") {
  const n = Number(opt("n", 50)), seed = Number(opt("seed", 42));
  const rows = parseCsv(fs.readFileSync(A, "utf8")).filter((r) => TRUE_LABELS.includes(r.label) && r.utterance);
  if (rows.length < n) die(`Only ${rows.length} labelled utterances so far; you need at least ${n} before taking a sample.`);
  const rnd = seeded(seed);
  // take the same share of each label as in the full set, so the second person sees every kind
  const picked = [];
  for (const label of TRUE_LABELS) {
    const group = rows.filter((r) => r.label === label).map((r) => [rnd(), r]).sort((x, y) => x[0] - y[0]).map((x) => x[1]);
    picked.push(...group.slice(0, Math.max(group.length ? 1 : 0, Math.round((group.length / rows.length) * n))));
  }
  // rounding can leave us a few short: top up with other utterances
  if (picked.length < n) {
    const left = rows.filter((r) => !picked.includes(r)).map((r) => [rnd(), r]).sort((x, y) => x[0] - y[0]).map((x) => x[1]);
    picked.push(...left.slice(0, n - picked.length));
  }
  const sample = picked.map((r) => [rnd(), r]).sort((x, y) => x[0] - y[0]).map((x) => x[1]).slice(0, n);
  fs.writeFileSync(B, toCsv(sample.map((r) => ({ utterance: r.utterance, label: "" })), ["utterance", "label"]));
  console.log(`\nWrote ${sample.length} utterances to ${path.relative(process.cwd(), B)} with the label column empty.`);
  console.log('Give this file to the second person. They fill the label column with question, change_request or ambiguous,\nwithout looking at intent.csv. Then run: npm run eval:agree\n');
} else if (mode === "compare") {
  if (!fs.existsSync(B)) die(`${B} not found. Run "npm run eval:sample" first.`);
  const mine = new Map(parseCsv(fs.readFileSync(A, "utf8")).map((r) => [normalize(r.utterance), r]));
  const theirs = parseCsv(fs.readFileSync(B, "utf8"));
  const pairs = [], differ = [], missing = [];
  theirs.forEach((r, i) => {
    const m = mine.get(normalize(r.utterance));
    if (!m) return missing.push(`line ${i + 2}: "${r.utterance}" is not in intent.csv (did you change the wording?)`);
    const label = r.label.trim().toLowerCase();
    if (!TRUE_LABELS.includes(label)) return missing.push(`line ${i + 2}: label "${r.label}" must be question, change_request or ambiguous`);
    pairs.push([m.label, label]);
    if (m.label !== label) differ.push({ utterance: r.utterance, you: m.label, them: label });
  });
  if (missing.length) { console.log("\nProblems:"); missing.forEach((x) => console.log("  " + x)); }
  if (!pairs.length) die("No usable labels found.");
  const k = cohenKappa(pairs);
  console.log(`\nCompared ${k.n} utterances`);
  console.log(`  agreement      ${(k.agreement * 100).toFixed(1)}%  (${pairs.filter(([a, b]) => a === b).length} of ${k.n} the same)`);
  console.log(`  Cohen's kappa  ${k.kappa.toFixed(2)}  (${kappaMeaning(k.kappa)} agreement)`);
  console.log("\nWho said what (rows: you, columns: second person)");
  console.log("                  " + TRUE_LABELS.map((l) => l.padEnd(15)).join(""));
  for (const a of TRUE_LABELS) console.log("  " + a.padEnd(16) + TRUE_LABELS.map((b) => String(pairs.filter(([x, y]) => x === a && y === b).length).padEnd(15)).join(""));
  if (differ.length) {
    console.log(`\nWhere you disagreed (${differ.length}). Talk each one through, agree the right label, and fix intent.csv if needed:`);
    differ.forEach((d) => console.log(`  "${d.utterance}"\n      you: ${d.you}   them: ${d.them}`));
  }
  console.log("");
} else die("Use: sample or compare.");
