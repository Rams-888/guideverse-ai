// Runs every backend test file one after another and prints a summary.
//   npm run test:backend
// Uses a separate test database (guideverse_test) and a fake AI. Your real data is never touched.
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FILES = ["auth.test.mjs", "tour.test.mjs", "report.test.mjs", "evalmode.test.mjs"];
const rows = [];
for (const f of FILES) {
  const r = spawnSync(process.execPath, [path.join(HERE, f)], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 240_000 });
  process.stdout.write(r.stdout ?? "");
  if (r.stderr) process.stderr.write(r.stderr);
  const m = /(\d+) passed, (\d+) failed/.exec(r.stdout ?? "");
  rows.push({ f, passed: m ? Number(m[1]) : 0, failed: m ? Number(m[2]) : 1, ok: r.status === 0 && !!m });
}
console.log("\n" + "=".repeat(60) + "\nBackend test summary");
for (const r of rows) console.log(`  ${r.ok ? "PASS" : "FAIL"}  ${r.f.padEnd(20)} ${r.passed} passed, ${r.failed} failed`);
const total = rows.reduce((n, r) => n + r.passed, 0);
console.log(`\n  ${total} checks passed in ${rows.filter((r) => r.ok).length} of ${rows.length} files.\n`);
process.exit(rows.every((r) => r.ok) ? 0 : 1);
