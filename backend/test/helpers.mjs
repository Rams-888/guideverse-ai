// Shared tools for the backend tests.
//
// SAFETY: these tests only ever touch a database whose name ends in "_test" (default: guideverse_test).
// It is created next to your real database the first time and wiped at the start of every suite.
// Your real database (guideverse) is never touched. They also use a fake AI and never call Jira.
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import pg from "pg";

const execP = promisify(execFile);
const HERE = path.dirname(fileURLToPath(import.meta.url));
export const BACKEND = path.resolve(HERE, "..");
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const SERVER_URL = process.env.DATABASE_URL ?? "postgres://guideverse:guideverse_dev@localhost:5432/guideverse";
const TEST_DB = process.env.TEST_DB_NAME ?? "guideverse_test";
if (!/^[a-z0-9_]+_test$/.test(TEST_DB)) {
  console.error(`Refusing to run: the test database name must end in "_test" (got "${TEST_DB}").`);
  process.exit(1);
}
const withDb = (name) => { const u = new URL(SERVER_URL); u.pathname = `/${name}`; return u.toString(); };
export const TEST_DATABASE_URL = withDb(TEST_DB);
export const MOCK_PORT = Number(process.env.TEST_OLLAMA_PORT ?? 11499);
const SECRET = "test-secret-0123456789-abcdef";

// ---------------------------------------------------------------------------
// database
// ---------------------------------------------------------------------------
export async function prepareDatabase() {
  const admin = new pg.Client({ connectionString: SERVER_URL });
  await admin.connect();
  const has = await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [TEST_DB]);
  if (!has.rowCount) await admin.query(`CREATE DATABASE "${TEST_DB}"`);
  await admin.end();
  const pool = new pg.Pool({ connectionString: TEST_DATABASE_URL });
  const name = (await pool.query("SELECT current_database() AS d")).rows[0].d;
  if (!name.endsWith("_test")) throw new Error(`Refusing to continue: connected to "${name}", not a test database.`);
  if (!(await pool.query("SELECT to_regclass('public.pages') AS t")).rows[0].t) {
    await pool.query(fs.readFileSync(path.join(BACKEND, "db", "init.sql"), "utf8"));
  }
  return pool;
}
// The backend answers "ready" a moment BEFORE it has finished creating its own tables
// (accounts, audit_log and some extra columns), especially on a brand-new database.
// So wait until they exist before touching them.
async function waitForSchema(pool) {
  for (let i = 0; i < 120; i++) {
    const { rows } = await pool.query(`
      SELECT to_regclass('public.accounts') IS NOT NULL AS accounts,
             to_regclass('public.audit_log') IS NOT NULL AS audit_log,
             EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'change_requests' AND column_name = 'client_name') AS client_name`);
    if (rows[0].accounts && rows[0].audit_log && rows[0].client_name) return;
    await sleep(250);
  }
  throw new Error("The backend did not finish creating its tables in time (30 seconds).");
}
export async function resetData(pool) {
  const name = (await pool.query("SELECT current_database() AS d")).rows[0].d;
  if (!name.endsWith("_test")) throw new Error("Refusing to wipe a database that is not a test database.");
  await waitForSchema(pool);
  await pool.query("TRUNCATE pages, accounts, audit_log, change_requests RESTART IDENTITY CASCADE");
}

// ---------------------------------------------------------------------------
// fake AI (stands in for Ollama)
// ---------------------------------------------------------------------------
export async function startMock({ embed, classify, chat } = {}) {
  const flat = () => Array(768).fill(0.01);
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => (raw += d));
    req.on("end", () => {
      const j = JSON.parse(raw || "{}");
      res.setHeader("Content-Type", "application/json");
      if (req.url === "/api/embeddings") return res.end(JSON.stringify({ embedding: (embed ?? flat)(j.prompt ?? "") }));
      if (req.url === "/api/tags") return res.end(JSON.stringify({ models: [] }));
      const last = j.messages?.at(-1)?.content ?? "";
      if (j.format === "json") {
        const out = classify ? classify(last) : { intent: "question", confidence: 0.95, summary: "" };
        return res.end(JSON.stringify({ message: { content: JSON.stringify(out) } }));
      }
      res.end(JSON.stringify({ message: { content: chat ? chat(j) : "OK" } }));
    });
  });
  await new Promise((ok, bad) => { server.once("error", bad); server.listen(MOCK_PORT, ok); });
  return { close: () => server.close() };
}

// ---------------------------------------------------------------------------
// the real backend, started on its own port
// ---------------------------------------------------------------------------
export async function startBackend({ port, env = {} }) {
  const child = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], {
    cwd: BACKEND,
    env: {
      ...process.env, PORT: String(port), DATABASE_URL: TEST_DATABASE_URL, OLLAMA_URL: `http://localhost:${MOCK_PORT}`,
      GUIDEVERSE_SECRET: SECRET, REPORT_AI_OVERVIEW: "false",
      JIRA_BASE_URL: "", JIRA_EMAIL: "", JIRA_API_TOKEN: "", JIRA_PROJECT_KEY: "", // never reach a real Jira
      ...env
    }
  });
  let log = "";
  child.stdout.on("data", (d) => (log += d));
  child.stderr.on("data", (d) => (log += d));
  const base = `http://localhost:${port}`;
  for (let i = 0; i < 120; i++) {
    try { if ((await fetch(`${base}/health`)).ok) return { base, stop: () => child.kill("SIGKILL"), log: () => log }; } catch { /* not ready yet */ }
    if (child.exitCode !== null) throw new Error(`The backend stopped while starting:\n${log.slice(-800)}`);
    await sleep(250);
  }
  child.kill("SIGKILL");
  throw new Error(`The backend did not start in time:\n${log.slice(-800)}`);
}

// The account command-line tool, run against the test database.
export async function cli(args) {
  const { stdout } = await execP(process.execPath, ["--import", "tsx", "src/accounts-cli.ts", ...args], {
    cwd: BACKEND, env: { ...process.env, DATABASE_URL: TEST_DATABASE_URL, GUIDEVERSE_SECRET: SECRET }
  });
  return { out: stdout, username: /Username : (\S+)/.exec(stdout)?.[1], password: /Password : (\S+)/.exec(stdout)?.[1] };
}

// ---------------------------------------------------------------------------
// calling the backend, and a tiny test recorder
// ---------------------------------------------------------------------------
export function client(base) {
  return async function call(p, { method = "GET", token, body, headers = {}, raw } = {}) {
    const r = await fetch(base + p, {
      method, body: body ? JSON.stringify(body) : undefined,
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers }
    });
    if (raw) return { status: r.status, type: r.headers.get("content-type"), disp: r.headers.get("content-disposition"), buf: Buffer.from(await r.arrayBuffer()) };
    let data = null;
    try { data = await r.json(); } catch { /* no body */ }
    return { status: r.status, data };
  };
}
export async function login(call, account) {
  return (await call("/api/auth/login", { method: "POST", body: { username: account.username, password: account.password } })).data?.token;
}
export function suite(title) {
  let pass = 0, fail = 0;
  console.log(`\n${title}`);
  return {
    check(name, ok, detail = "") { ok ? pass++ : fail++; console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `\n        got: ${String(detail).slice(0, 500)}`}`); },
    done() { console.log(`\n${pass} passed, ${fail} failed`); return fail; }
  };
}

// ---------------------------------------------------------------------------
// reading the text inside generated PDF and Word files
// ---------------------------------------------------------------------------
export function pdfText(buf) {
  const s = buf.toString("latin1"), out = [];
  const re = /stream\r?\n/g;
  let m;
  while ((m = re.exec(s))) {
    const start = m.index + m[0].length, end = s.indexOf("endstream", start);
    if (end < 0) break;
    const chunk = buf.subarray(start, end);
    let text;
    try { text = zlib.inflateSync(chunk).toString("latin1"); } catch { text = chunk.toString("latin1"); }
    for (const t of text.matchAll(/<([0-9A-Fa-f]+)>\s*Tj|\(((?:\\.|[^\\)])*)\)\s*Tj/g)) out.push(t[1] ? Buffer.from(t[1], "hex").toString("latin1") : t[2]);
    re.lastIndex = end;
  }
  return out.join("\n");
}
export async function docxText(buf) {
  // A .docx is a zip file. Read it with the same zip library that the "docx" package itself uses.
  const here = createRequire(import.meta.url);
  const { unzipSync, strFromU8 } = createRequire(here.resolve("docx"))("fflate");
  const xml = strFromU8(unzipSync(new Uint8Array(buf))["word/document.xml"]);
  return xml.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
}
