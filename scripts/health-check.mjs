#!/usr/bin/env node
// Looks at the whole project and says what is working, what needs attention and what is broken.
//   npm run check:all
// Run it from the inner guideverse-scaffold folder. It only READS things; it never changes anything.
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { parseCsv } from "../eval/csv.mjs";

const run = promisify(execFile);
const ROOT = process.cwd();
const at = (...p) => path.join(ROOT, ...p);
const counts = { PASS: 0, WARN: 0, FAIL: 0 };
const add = (status, name, detail = "", hint = "") => {
  counts[status]++;
  console.log(`  ${status}  ${name}${detail ? `  (${detail})` : ""}`);
  if (hint && status !== "PASS") console.log(`        -> ${hint}`);
};
const head = (t) => console.log(`\n${t}`);
const exists = (...p) => fs.existsSync(at(...p));

async function sql(q) {
  const { stdout } = await run("docker", ["exec", "guideverse-db", "psql", "-U", "guideverse", "-d", "guideverse", "-tA", "-c", q], { timeout: 20000 });
  return stdout.trim();
}
async function get(url) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(4000) });
    return { ok: r.ok, status: r.status, body: await r.text() };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
console.log("\nGuideVerse AI: project check\n");
if (!exists("package.json")) {
  console.log("  FAIL  No package.json here. Open the terminal in the INNER guideverse-scaffold folder\n        (the one that contains backend, sdk, widget and pilot-app), then run this again.\n");
  process.exit(1);
}
const pkg = JSON.parse(fs.readFileSync(at("package.json"), "utf8"));
if (!pkg.workspaces) {
  console.log("  FAIL  This is not the project root. Use the INNER guideverse-scaffold folder (it has backend, sdk, widget, pilot-app).\n");
  process.exit(1);
}

head("1. Your files");
const FILES = ["backend/src/index.ts", "backend/src/auth.ts", "backend/src/intent.ts", "backend/src/tickets.ts", "backend/src/report.ts", "backend/src/admin.html",
  "widget/src/index.tsx", "sdk/src/index.ts", "sdk/bin/guideverse-map.mjs", "pilot-app/src/App.jsx", "pilot-app/src/config.js",
  "eval/run-eval.mjs", "eval/check-data.mjs", "eval/agreement.mjs", "eval/metrics.mjs", "eval/intent.csv", "eval/qa.csv"];
const missingFiles = FILES.filter((f) => !exists(...f.split("/")));
missingFiles.length === 0
  ? add("PASS", "all project files are present", `${FILES.length} checked`)
  : add("FAIL", "missing files", missingFiles.join(", "), "Copy them again from the matching zip I gave you.");
const SCRIPTS = ["dev:backend", "dev:pilot", "build:pilot", "map:pilot", "map:pilot:dry", "account", "eval:check", "eval:intent", "eval:qa", "eval:qa:noactions", "eval:compare", "eval:test", "eval:sample", "eval:agree", "db:backup", "db:restore"];
const missingScripts = SCRIPTS.filter((s) => !(pkg.scripts ?? {})[s]);
missingScripts.length === 0
  ? add("PASS", "all npm commands are set up", `${SCRIPTS.length} checked`)
  : add("FAIL", "missing npm commands", missingScripts.join(", "), "Add those lines to `scripts` in the root package.json.");
exists("node_modules/pdf-lib") && exists("node_modules/docx")
  ? add("PASS", "report libraries installed (pdf-lib, docx)")
  : add("FAIL", "report libraries missing", "", "Run: npm install pdf-lib docx --workspace backend");
if (exists("backend", ".env")) {
  const env = fs.readFileSync(at("backend", ".env"), "utf8");
  /^\s*GUIDEVERSE_SECRET\s*=\s*\S{16,}/m.test(env)
    ? add("PASS", "backend/.env has a login secret")
    : add("FAIL", "backend/.env has no GUIDEVERSE_SECRET", "", 'Create it again (see the "secret key" step); without it, logins break whenever the backend restarts.');
} else add("FAIL", "backend/.env is missing", "", "Create it with the secret key step I gave you.");
exists("pilot-app", "dist", "index.html")
  ? add("PASS", "the website is built (pilot-app/dist)")
  : add("WARN", "the website is not built yet", "", "Run: npm run build:pilot");

head("2. Database (Docker)");
let dbUp = false;
try {
  const { stdout } = await run("docker", ["ps", "--filter", "name=guideverse-db", "--format", "{{.Status}}"], { timeout: 15000 });
  dbUp = /^Up/m.test(stdout);
  dbUp ? add("PASS", "database container is running") : add("FAIL", "database container is not running", "", "Open Docker Desktop, then run: docker compose up -d");
} catch {
  add("FAIL", "cannot talk to Docker", "", "Open Docker Desktop and wait until it says it is running.");
}
if (dbUp) {
  try {
    const tables = (await sql("SELECT string_agg(table_name, ',') FROM information_schema.tables WHERE table_schema='public'")).split(",");
    const needed = ["pages", "change_requests", "accounts", "audit_log"];
    const lacking = needed.filter((t) => !tables.includes(t));
    lacking.length === 0
      ? add("PASS", "all tables exist", needed.join(", "))
      : add("FAIL", "tables missing", lacking.join(", "), "Start the backend once (npm run dev:backend); it creates accounts and audit_log. If pages is missing, run docker compose down then up -d (init.sql builds it on an empty database).");
    if (tables.includes("pages")) {
      const ext = await sql("SELECT extversion FROM pg_extension WHERE extname='vector'");
      ext ? add("PASS", "pgvector is installed", `version ${ext}`) : add("FAIL", "pgvector is missing", "", "The database was not made from docker-compose.yml. Recreate it with docker compose up -d on an empty database.");
      const dim = await sql("SELECT atttypmod FROM pg_attribute WHERE attrelid='pages'::regclass AND attname='embedding'");
      dim === "768" ? add("PASS", "page embeddings are the right size", "768") : add("FAIL", "page embeddings are the wrong size", dim ? `${dim}, need 768` : "", "Open backend/db/init.sql, change vector(1536) to vector(768), then recreate the database.");
      const total = Number(await sql("SELECT count(*) FROM pages"));
      const withVec = Number(await sql("SELECT count(*) FROM pages WHERE embedding IS NOT NULL"));
      total >= 7 && withVec === total
        ? add("PASS", "the assistant has learned the website", `${total} pages`)
        : add("FAIL", "the assistant has not learned the website", `${total} pages, ${withVec} searchable`, "Start the backend, then run: npm run map:pilot");
    }
    if (tables.includes("accounts")) {
      const dev = Number(await sql("SELECT count(*) FROM accounts WHERE role='developer' AND NOT revoked"));
      const cl = Number(await sql("SELECT count(*) FROM accounts WHERE role='client' AND NOT revoked AND (expires_at IS NULL OR expires_at > now())"));
      dev > 0 ? add("PASS", "a developer login exists", `${dev}`) : add("FAIL", "no developer login", "", 'Run: npm run account -- create --role developer --name "Rams"');
      cl > 0 ? add("PASS", "a working client login exists", `${cl}`) : add("WARN", "no working client login", "", 'Run: npm run account -- create --role client --name "Staff 1" --days 7');
    }
  } catch (e) {
    add("FAIL", "could not read the database", String(e.message ?? e).split("\n")[0], "Check that the database finished starting (wait 15 seconds after docker compose up -d).");
  }
}

head("3. AI models (Ollama)");
const tags = await get("http://localhost:11434/api/tags");
if (!tags) add("FAIL", "Ollama is not running", "", "Open Ollama from the Start menu.");
else {
  const names = (JSON.parse(tags.body).models ?? []).map((m) => m.name);
  for (const m of ["llama3.2", "nomic-embed-text"]) {
    names.some((n) => n.startsWith(m)) ? add("PASS", `model ${m} is installed`) : add("FAIL", `model ${m} is missing`, "", `Run: ollama pull ${m}`);
  }
}

head("4. Backend and website");
const health = await get("http://localhost:4000/health");
if (!health || !health.ok) add("WARN", "the backend is not running right now", "", "Start it with: npm run dev:backend  (this is fine if you are not working today)");
else {
  add("PASS", "backend is running", "http://localhost:4000");
  const site = await get("http://localhost:4000/");
  site && site.ok ? add("PASS", "the website is served at http://localhost:4000") : add("WARN", "the backend is not serving the website", "", "Run: npm run build:pilot, then restart the backend.");
  const admin = await get("http://localhost:4000/admin");
  admin && admin.ok ? add("PASS", "the seller dashboard page loads (/admin)") : add("FAIL", "the seller dashboard page does not load", "", "Check backend/src/admin.html exists, then restart the backend.");
  const found = await get("http://localhost:4000/api/pages?q=Billing");
  try {
    const hit = JSON.parse(found.body).results?.[0];
    hit && Array.isArray(hit.actions) && hit.actions.length > 0
      ? add("PASS", "Billing page knows its buttons", `${hit.actions.length} actions`)
      : add("FAIL", "Billing page has no buttons stored", "", "Run: npm run map:pilot");
  } catch {
    add("WARN", "could not read the Billing page");
  }
}

head("5. Backup");
if (exists("backups", "guideverse.sql")) {
  const f = at("backups", "guideverse.sql");
  const size = fs.statSync(f).size;
  const text = fs.readFileSync(f, "utf8");
  size > 2000 && /accounts/.test(text)
    ? add("PASS", "database backup exists", `${(size / 1024).toFixed(0)} KB, ${new Date(fs.statSync(f).mtime).toLocaleString()}`)
    : add("WARN", "the backup file looks empty or incomplete", `${size} bytes`, "Run: npm run db:backup");
} else add("WARN", "no database backup yet", "", "Run: npm run db:backup");

head("6. Evaluation tools");
try {
  // Newer versions of Node print "ℹ pass 9" instead of "# pass 9", so read both.
  const result = await run(process.execPath, ["--test", "eval/metrics.test.mjs"], { cwd: ROOT, timeout: 60000 }).catch((e) => ({ stdout: e.stdout ?? "", stderr: e.stderr ?? "" }));
  const text = `${result.stdout}\n${result.stderr}`;
  const num = (word) => /^\s*(?:#|\u2139)\s*/m.test(text) ? new RegExp(`^\\s*(?:#|\\u2139)\\s*${word}\\s+(\\d+)`, "m").exec(text)?.[1] : undefined;
  const pass = num("pass"), fail = num("fail");
  if (pass === "9" && fail === "0") add("PASS", "evaluation maths tests pass", "9 of 9");
  else if (pass !== undefined && fail !== undefined) add("FAIL", "evaluation tests", `${pass} passed, ${fail} failed`, "Copy the eval folder files again from eval-agreement.zip, then run: npm run eval:test");
  else {
    const last = text.split("\n").map((l) => l.trim()).filter(Boolean).slice(-3).join(" | ");
    add("FAIL", "could not read the evaluation test results", last.slice(0, 160), "Run: npm run eval:test  and send me what it prints.");
  }
} catch {
  add("FAIL", "could not run the evaluation tests");
}
try {
  const intent = parseCsv(fs.readFileSync(at("eval", "intent.csv"), "utf8")).length;
  const qa = parseCsv(fs.readFileSync(at("eval", "qa.csv"), "utf8")).length;
  add(intent >= 300 && qa >= 100 ? "PASS" : "WARN", "datasets", `intent.csv ${intent} of 300, qa.csv ${qa} of 100`, "Keep writing them (Stage 1). Check with: npm run eval:check");
} catch {
  add("FAIL", "could not read the datasets");
}

head("7. Git (your safety net)");
try {
  const { stdout: status } = await run("git", ["status", "--porcelain"], { cwd: ROOT, timeout: 15000 });
  const changed = status.split("\n").filter(Boolean).length;
  changed === 0 ? add("PASS", "everything is saved to Git") : add("WARN", `${changed} change(s) not saved to Git yet`, "", 'Run: git add .  then  git commit -m "your note"  then  git push');
  const { stdout: tracked } = await run("git", ["ls-files", "backend/.env", "backups"], { cwd: ROOT, timeout: 15000 });
  tracked.trim() === "" ? add("PASS", "secrets and backups are not tracked by Git") : add("FAIL", "a secret or backup is tracked by Git", tracked.trim().split("\n").join(", "), "Run: git rm --cached -r backend/.env backups  then add them to .gitignore and commit.");
  const ign = fs.existsSync(at(".gitignore")) ? fs.readFileSync(at(".gitignore"), "utf8") : "";
  /^backups\/?$/m.test(ign) && /\.partial-/.test(ign) ? add("PASS", ".gitignore covers backups and evaluation progress files") : add("WARN", ".gitignore is missing a line", "", "Add the lines: backups/  and  eval/results/.partial-*");
} catch {
  add("WARN", "could not run git here", "", "Is Git installed, and is this a Git folder?");
}

// ---------------------------------------------------------------------------
console.log(`\n${"-".repeat(60)}\n  ${counts.PASS} passed, ${counts.WARN} to look at, ${counts.FAIL} broken\n`);
if (counts.FAIL) console.log("  Fix the FAIL lines first (top to bottom), then run: npm run check:all\n");
else if (counts.WARN) console.log("  Nothing is broken. The WARN lines are things to do when convenient.\n");
else console.log("  Everything is in order. You are ready for the next step.\n");
process.exit(counts.FAIL ? 1 : 0);
