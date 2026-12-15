// Demo access: accounts, password hashing, signed tokens, roles and the audit log.
// Uses only Node's built-in crypto, so no extra packages are needed.

import "./env.js";
import crypto from "node:crypto";
import type { Request, Response, NextFunction } from "express";
import { pool } from "./db.js";

export type Role = "developer" | "client";

export interface Session {
  sub: string; // username
  role: Role;
  client: string; // client name, e.g. "Staff 1"
  exp: number; // expiry, seconds since 1970
}

// ---------- secret ----------
let fallbackSecret: string | null = null;
function secret(): string {
  const s = process.env.GUIDEVERSE_SECRET;
  if (s && s.length >= 16) return s;
  if (!fallbackSecret) {
    fallbackSecret = crypto.randomBytes(32).toString("hex");
    console.warn(
      "[auth] GUIDEVERSE_SECRET is not set in backend/.env, so logins stop working whenever the backend restarts."
    );
  }
  return fallbackSecret;
}

// ---------- passwords (scrypt) ----------
export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64);
  return `scrypt$${salt.toString("hex")}$${hash.toString("hex")}`;
}

const DUMMY_HASH = hashPassword("not-a-real-password");

export function verifyPassword(password: string, stored: string): boolean {
  const [kind, saltHex, hashHex] = stored.split("$");
  if (kind !== "scrypt" || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, "hex");
  const actual = crypto.scryptSync(password, Buffer.from(saltHex, "hex"), expected.length);
  return crypto.timingSafeEqual(actual, expected);
}

// ---------- tokens (HMAC-signed, like a small JWT) ----------
const b64 = (b: Buffer | string) => Buffer.from(b).toString("base64url");

export function signToken(s: Session): string {
  const body = b64(JSON.stringify(s));
  const sig = crypto.createHmac("sha256", secret()).update(body).digest();
  return `${body}.${b64(sig)}`;
}

export function verifyToken(token: string): Session | null {
  const [body, sig] = token.split(".");
  if (!body || !sig) return null;
  const expected = crypto.createHmac("sha256", secret()).update(body).digest();
  const given = Buffer.from(sig, "base64url");
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
  try {
    const s = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as Session;
    return s.exp > Math.floor(Date.now() / 1000) ? s : null;
  } catch {
    return null;
  }
}

// ---------- database ----------
export async function ensureAuthSchema() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS accounts (
      id SERIAL PRIMARY KEY,
      username TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('developer', 'client')),
      client_name TEXT NOT NULL,
      expires_at TIMESTAMPTZ,
      revoked BOOLEAN NOT NULL DEFAULT false,
      created_at TIMESTAMPTZ DEFAULT now()
    )`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS audit_log (
      id SERIAL PRIMARY KEY,
      at TIMESTAMPTZ DEFAULT now(),
      actor TEXT,
      role TEXT,
      action TEXT NOT NULL,
      detail TEXT
    )`);
}

export async function audit(actor: string, role: string, action: string, detail = "") {
  try {
    await pool.query(`INSERT INTO audit_log (actor, role, action, detail) VALUES ($1, $2, $3, $4)`, [
      actor,
      role,
      action,
      detail.slice(0, 300)
    ]);
  } catch (err) {
    console.error("audit log failed", err);
  }
}

// ---------- login ----------
const attempts = new Map<string, { count: number; resetAt: number }>();
const MAX_ATTEMPTS = 8;
const WINDOW_MS = 5 * 60 * 1000;
const MAX_SESSION_SECONDS = 12 * 60 * 60;

export async function login(req: Request, res: Response) {
  const username = String(req.body?.username ?? "").trim().toLowerCase();
  const password = String(req.body?.password ?? "");
  if (!username || !password) return res.status(400).json({ error: "Enter your username and password." });

  const ip = String(req.headers["cf-connecting-ip"] ?? req.ip ?? "?");
  const key = `${ip}|${username}`;
  const now = Date.now();
  const rec = attempts.get(key);
  if (rec && rec.resetAt > now && rec.count >= MAX_ATTEMPTS) {
    return res.status(429).json({ error: "Too many attempts. Please wait a few minutes and try again." });
  }

  try {
    const r = await pool.query(
      `SELECT username, password_hash, role, client_name, expires_at, revoked FROM accounts WHERE username = $1`,
      [username]
    );
    const a = r.rows[0];
    const passwordOk = verifyPassword(password, a ? a.password_hash : DUMMY_HASH);
    const active = a && !a.revoked && (!a.expires_at || new Date(a.expires_at).getTime() > now);

    if (!a || !passwordOk || !active) {
      const next = rec && rec.resetAt > now ? { count: rec.count + 1, resetAt: rec.resetAt } : { count: 1, resetAt: now + WINDOW_MS };
      attempts.set(key, next);
      await audit(username, "none", "login_failed", a && passwordOk ? "access ended" : "wrong details");
      return res.status(401).json({ error: "Wrong username or password, or this access has ended." });
    }

    attempts.delete(key);
    const accountEnd = a.expires_at ? Math.floor(new Date(a.expires_at).getTime() / 1000) : Infinity;
    const exp = Math.min(accountEnd, Math.floor(now / 1000) + MAX_SESSION_SECONDS);
    const session: Session = { sub: a.username, role: a.role, client: a.client_name, exp };
    await audit(a.username, a.role, "login", a.client_name);
    res.json({ token: signToken(session), role: a.role, client: a.client_name, expiresAt: new Date(exp * 1000).toISOString() });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Login failed. Please try again." });
  }
}

// ---------- route protection ----------
export function requireRole(...roles: Role[]) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const header = String(req.headers.authorization ?? "");
    const token = header.startsWith("Bearer ") ? header.slice(7) : "";
    const session = token ? verifyToken(token) : null;
    if (!session) return res.status(401).json({ error: "Please log in." });
    if (!roles.includes(session.role)) return res.status(403).json({ error: "You don't have access to this." });

    // Check the account is still valid, so revoking takes effect immediately.
    try {
      const r = await pool.query(`SELECT revoked, expires_at FROM accounts WHERE username = $1`, [session.sub]);
      const a = r.rows[0];
      if (!a || a.revoked || (a.expires_at && new Date(a.expires_at).getTime() <= Date.now())) {
        return res.status(401).json({ error: "This access has ended." });
      }
    } catch (err) {
      console.error(err);
      return res.status(500).json({ error: "Could not check access." });
    }
    res.locals.session = session;
    next();
  };
}
