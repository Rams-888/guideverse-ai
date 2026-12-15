// Command line tool for the seller: create, list and revoke accounts.
//
//   npm run account -- create --role client --name "Staff 1" --days 7
//   npm run account -- create --role developer --name "Rams"
//   npm run account -- list
//   npm run account -- revoke <username>

import crypto from "node:crypto";
import { pool } from "./db.js";
import { ensureAuthSchema, hashPassword, audit } from "./auth.js";

const args = process.argv.slice(2);
const cmd = args[0];
const opt = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : undefined;
};

const ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"; // no look-alike letters
function randomText(n: number) {
  return Array.from(crypto.randomBytes(n), (b) => ALPHABET[b % ALPHABET.length]).join("");
}

async function main() {
  await ensureAuthSchema();

  if (cmd === "create") {
    const role = opt("role");
    const name = opt("name");
    if ((role !== "client" && role !== "developer") || !name) {
      console.log('Usage: npm run account -- create --role client|developer --name "Staff 1" [--days 7]');
      return;
    }
    const days = opt("days") ? Number(opt("days")) : role === "client" ? 7 : null;
    if (days !== null && (!Number.isFinite(days) || days <= 0)) {
      console.log("--days must be a positive number.");
      return;
    }
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 16) || "user";
    const username = opt("username")?.toLowerCase() ?? `${slug}-${randomText(3)}`;
    const password = opt("password") ?? randomText(10);
    const expires = days ? new Date(Date.now() + days * 86400000) : null;
    await pool.query(
      `INSERT INTO accounts (username, password_hash, role, client_name, expires_at) VALUES ($1, $2, $3, $4, $5)`,
      [username, hashPassword(password), role, name, expires]
    );
    await audit("cli", "developer", "account_created", `${username} (${role})`);
    console.log("");
    console.log("  Account created. Give these to the person (the password cannot be shown again):");
    console.log(`    Username : ${username}`);
    console.log(`    Password : ${password}`);
    console.log(`    Role     : ${role}`);
    console.log(`    Expires  : ${expires ? expires.toLocaleString() : "never"}`);
    console.log("");
  } else if (cmd === "list") {
    const r = await pool.query(
      `SELECT username, role, client_name, expires_at, revoked FROM accounts ORDER BY id`
    );
    if (!r.rows.length) console.log("No accounts yet.");
    for (const a of r.rows) {
      const ended = a.revoked || (a.expires_at && new Date(a.expires_at) < new Date());
      console.log(
        `${a.username.padEnd(24)} ${a.role.padEnd(10)} ${String(a.client_name).padEnd(18)} ` +
          `${a.expires_at ? new Date(a.expires_at).toLocaleString() : "never".padEnd(10)}  ${ended ? "ENDED" : "active"}`
      );
    }
  } else if (cmd === "revoke") {
    const username = args[1]?.toLowerCase();
    if (!username) return console.log("Usage: npm run account -- revoke <username>");
    const r = await pool.query(`UPDATE accounts SET revoked = true WHERE username = $1`, [username]);
    if (r.rowCount) await audit("cli", "developer", "account_revoked", username);
    console.log(r.rowCount ? `Revoked ${username}.` : `No account named ${username}.`);
  } else {
    console.log("Commands: create, list, revoke");
  }
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
