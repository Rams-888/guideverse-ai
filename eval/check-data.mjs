#!/usr/bin/env node
// Checks your two datasets before you spend hours running them.
//   npm run eval:check
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseCsv } from "./csv.mjs";
import { normalize } from "./metrics.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(`--${n}`); return i >= 0 && args[i + 1] ? args[i + 1] : d; };
const SITEMAP = opt("sitemap", "site-map.json");
const TARGET_INTENT = 300, TARGET_QA = 100;
let problems = 0, warnings = 0;
const bad = (m) => { problems++; console.log(`  PROBLEM  ${m}`); };
const warn = (m) => { warnings++; console.log(`  warning  ${m}`); };
const bar = (n, t) => `${"#".repeat(Math.round((Math.min(n, t) / t) * 20)).padEnd(20, ".")} ${n} of ${t}`;

function read(file) {
  if (!fs.existsSync(file)) { bad(`${path.basename(file)} not found`); return null; }
  return parseCsv(fs.readFileSync(file, "utf8"));
}

// ---------- question vs. change request ----------
console.log("\nQuestion vs. change request  (eval/intent.csv)");
const intent = read(path.join(HERE, "intent.csv"));
if (intent) {
  if (intent.length && !("utterance" in intent[0] && "label" in intent[0])) bad('the first row must be: utterance,label');
  else {
    const counts = { question: 0, change_request: 0, ambiguous: 0 };
    const seen = new Map();
    intent.forEach((r, i) => {
      const line = i + 2;
      if (!r.utterance) return bad(`line ${line}: empty utterance`);
      if (!(r.label in counts)) return bad(`line ${line}: label "${r.label}" must be question, change_request or ambiguous`);
      counts[r.label]++;
      const key = normalize(r.utterance);
      if (seen.has(key)) warn(`line ${line} repeats line ${seen.get(key)}: "${r.utterance}"`);
      else seen.set(key, line);
      if (r.utterance.length > 300) warn(`line ${line}: very long (${r.utterance.length} characters)`);
    });
    console.log(`  total        ${bar(intent.length, TARGET_INTENT)}`);
    console.log(`  question     ${counts.question}\n  change_request  ${counts.change_request}\n  ambiguous    ${counts.ambiguous}`);
    const main = counts.question + counts.change_request;
    if (main && (counts.question / main > 0.7 || counts.question / main < 0.3)) warn("the two main classes are lopsided; aim for roughly half and half");
    if (counts.ambiguous === 0) warn("no ambiguous examples; add a few (greetings, one-word messages) to test the hand-over to a human");
    if (intent.length < TARGET_INTENT) warn(`${TARGET_INTENT - intent.length} more utterances needed to reach ${TARGET_INTENT}`);
  }
}

// ---------- answers ----------
console.log("\nAnswer quality  (eval/qa.csv)");
const qa = read(path.join(HERE, "qa.csv"));
let pages = null;
if (fs.existsSync(SITEMAP)) {
  pages = new Map(JSON.parse(fs.readFileSync(SITEMAP, "utf8")).pages.map((p) => [p.route, p]));
} else warn(`${SITEMAP} not found: run "npm run map:pilot:dry" first so expected pages and buttons can be checked`);
if (qa) {
  const need = ["question", "expected_page", "expected_buttons", "reference_answer"];
  if (qa.length && need.some((k) => !(k in qa[0]))) bad(`the first row must be: ${need.join(",")}`);
  else {
    const seen = new Map(), perPage = {};
    qa.forEach((r, i) => {
      const line = i + 2;
      if (!r.question) return bad(`line ${line}: empty question`);
      if (!r.reference_answer) warn(`line ${line}: no reference_answer`);
      const key = normalize(r.question);
      if (seen.has(key)) warn(`line ${line} repeats line ${seen.get(key)}`); else seen.set(key, line);
      const ep = r.expected_page.split(";").map((x) => x.trim()).filter(Boolean);
      if (ep.length === 0) return bad(`line ${line}: expected_page is empty (use a route such as /billing; separate several with ;)`);
      perPage[ep[0]] = (perPage[ep[0]] ?? 0) + 1;
      if (pages) {
        for (const p of ep) if (!pages.has(p)) bad(`line ${line}: page "${p}" is not in the site map (known: ${[...pages.keys()].join(" ")})`);
        const known = ep.flatMap((p) => (pages.get(p)?.actions ?? []).flatMap((a) => a.label.split(" / ")));
        for (const b of r.expected_buttons.split(";").map((x) => x.trim()).filter(Boolean)) {
          if (!known.some((k) => normalize(k) === normalize(b))) warn(`line ${line}: "${b}" is not a button or field on ${ep.join(" or ")} in the site map`);
        }
      }
    });
    console.log(`  total        ${bar(qa.length, TARGET_QA)}`);
    console.log("  per page     " + Object.entries(perPage).map(([p, n]) => `${p}: ${n}`).join("   "));
    if (qa.length < TARGET_QA) warn(`${TARGET_QA - qa.length} more questions needed to reach ${TARGET_QA}`);
  }
}

console.log(`\n${problems} problem(s), ${warnings} warning(s).${problems ? " Fix the problems before running the evaluation." : " Ready to run."}\n`);
process.exit(problems ? 1 : 0);
