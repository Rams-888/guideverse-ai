#!/usr/bin/env node
// GuideVerse build-time mapper
// Reads an app's SOURCE CODE (no browser, no scraping), finds every <Route>,
// and extracts each page's title, description and actions (buttons, links, fields).
// Then it writes site-map.json and sends the pages to the GuideVerse backend.
//
// Usage:
//   node sdk/bin/guideverse-map.mjs --src pilot-app/src --api http://localhost:4000
//   add --dry to only write site-map.json without calling the backend

import fs from "node:fs";
import path from "node:path";
import { parse } from "@babel/parser";
import traverseModule from "@babel/traverse";
const traverse = traverseModule.default ?? traverseModule;

// ---------- arguments ----------
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : fallback;
};
const SRC = opt("src", "src");
const API = opt("api", "http://localhost:4000");
const OUT = opt("out", "site-map.json");
const DRY = args.includes("--dry");

// ---------- read and parse all source files ----------
function listFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === "node_modules" ? [] : listFiles(p);
    return /\.(jsx|tsx|js|ts)$/.test(e.name) ? [p] : [];
  });
}
if (!fs.existsSync(SRC)) { console.error(`Source folder not found: ${SRC}`); process.exit(1); }

const asts = listFiles(SRC).map((file) => ({
  file,
  ast: parse(fs.readFileSync(file, "utf8"), { sourceType: "module", plugins: ["jsx", "typescript"] })
}));

// ---------- helpers ----------
const jsxName = (node) => node.openingElement.name.name ?? node.openingElement.name.property?.name ?? "";
const getAttr = (node, name) => node.openingElement.attributes.find((a) => a.type === "JSXAttribute" && a.name.name === name);
function attrString(node, name) {
  const a = getAttr(node, name);
  if (!a || !a.value) return null;
  if (a.value.type === "StringLiteral") return a.value.value;
  if (a.value.type === "JSXExpressionContainer" && a.value.expression.type === "StringLiteral") return a.value.expression.value;
  return null;
}
// all readable strings inside an expression (handles "a" and cond ? "a" : "b")
function exprStrings(e) {
  if (!e) return [];
  if (e.type === "StringLiteral") return [e.value];
  if (e.type === "TemplateLiteral" && e.expressions.length === 0) return [e.quasis[0].value.cooked];
  if (e.type === "ConditionalExpression") return [...exprStrings(e.consequent), ...exprStrings(e.alternate)];
  return [];
}
function textOf(node) {
  const parts = [];
  for (const c of node.children ?? []) {
    if (c.type === "JSXText") { const t = c.value.replace(/\s+/g, " ").trim(); if (t) parts.push(t); }
    else if (c.type === "JSXExpressionContainer") { const s = exprStrings(c.expression); if (s.length) parts.push(s.join(" / ")); }
    else if (c.type === "JSXElement") { const t = textOf(c); if (t) parts.push(t); }
  }
  return parts.join(" ").trim();
}

// components defined in the source, so <Login /> can be followed to its code
const components = new Map();
for (const { ast } of asts) {
  traverse(ast, {
    FunctionDeclaration(p) { if (/^[A-Z]/.test(p.node.id?.name ?? "")) components.set(p.node.id.name, p); },
    VariableDeclarator(p) {
      if (/^[A-Z]/.test(p.node.id?.name ?? "") && /Function/.test(p.node.init?.type ?? "")) components.set(p.node.id.name, p.get("init"));
    }
  });
}

// ---------- extract one page from a piece of code ----------
function extractPage(scopePath) {
  const page = { title: null, sub: null, sections: [], faq: [], actions: [] };
  const labels = new Map(); // htmlFor -> label text
  const inputs = [];
  const seen = new Set();
  const add = (kind, label) => {
    label = label.replace(/\s+/g, " ").trim().slice(0, 60);
    if (!label || seen.has(kind + label)) return;
    seen.add(kind + label);
    page.actions.push({ label, kind });
  };

  scopePath.traverse({
    JSXElement(p) {
      const n = p.node, name = jsxName(n);
      if (name === "label" && attrString(n, "htmlFor")) labels.set(attrString(n, "htmlFor"), textOf(n));
      if (n.openingElement.attributes.some((a) => a.type === "JSXAttribute" && a.name.name === "data-guideverse-ignore")) { p.skip(); return; }
      if (attrString(n, "title") && !page.title && /^[A-Z]/.test(name)) page.title = attrString(n, "title");
      if (attrString(n, "sub") && !page.sub) page.sub = attrString(n, "sub");
      if (name === "h1" && !page.title) page.title = textOf(n);
      if (name === "h2") { const t = textOf(n); if (t) page.sections.push(t); }
      if (name === "details") {
        const q = n.children.find((c) => c.type === "JSXElement" && jsxName(c) === "summary");
        const a = n.children.find((c) => c.type === "JSXElement" && jsxName(c) === "p");
        if (q && a) page.faq.push(`${textOf(q)} ${textOf(a)}`);
      }
      if (name === "button") add("button", attrString(n, "aria-label") ?? textOf(n));
      if (name === "a" || name === "Link" || name === "NavLink") add("link", textOf(n));
      if (name === "input" && attrString(n, "type") !== "hidden") {
        inputs.push({ id: attrString(n, "id"), placeholder: attrString(n, "placeholder"), name: attrString(n, "name"), wrap: p.findParent((x) => x.isJSXElement() && jsxName(x.node) === "label") });
      }
    }
  });
  for (const i of inputs) {
    const label = (i.id && labels.get(i.id)) || (i.wrap && textOf(i.wrap.node)) || i.placeholder || i.name || i.id;
    if (label) add("input", label);
  }
  return page;
}

// ---------- find every <Route> ----------
const pages = new Map();
for (const { file, ast } of asts) {
  traverse(ast, {
    JSXElement(p) {
      if (jsxName(p.node) !== "Route") return;
      const route = attrString(p.node, "path");
      if (!route || route === "*") return;
      const attr = getAttr(p.node, "element");
      const root = attr?.value?.expression;
      if (!root || root.type !== "JSXElement") return;
      const rootName = jsxName(root);
      if (rootName === "Navigate") return; // redirects are not pages

      let scope = p.get("openingElement").get("attributes").find((a) => a.node === attr).get("value");
      // <Login /> with no children: follow it to the component's own code
      if (components.has(rootName) && root.children.length === 0) scope = components.get(rootName);

      const pg = extractPage(scope);
      pages.set(route, { route, file: path.relative(process.cwd(), file), ...pg });
    }
  });
}

// ---------- build the site map ----------
const siteMap = [...pages.values()].map((pg) => {
  const description = [
    pg.sub,
    pg.sections.length ? `Sections: ${pg.sections.join(", ")}.` : null,
    pg.faq.length ? `Common questions: ${pg.faq.join(" ")}` : null
  ].filter(Boolean).join(" ") || `The ${pg.title ?? pg.route} page.`;
  return { route: pg.route, title: pg.title ?? pg.route, description, actions: pg.actions, source: pg.file };
});

fs.writeFileSync(OUT, JSON.stringify({ generatedAt: new Date().toISOString(), pages: siteMap }, null, 2));
console.log(`Mapped ${siteMap.length} pages from ${SRC} -> ${OUT}`);
for (const p of siteMap) console.log(`  ${p.route.padEnd(12)} ${String(p.actions.length).padStart(2)} actions   ${p.title}`);

if (DRY) { console.log("Dry run: backend not called."); process.exit(0); }

let failed = 0;
for (const p of siteMap) {
  try {
    const res = await fetch(`${API}/api/pages`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ route: p.route, title: p.title, description: p.description, actions: p.actions })
    });
    console.log(res.ok ? "sent  " : "FAILED", p.route, res.status);
    if (!res.ok) failed++;
  } catch (e) { console.log("FAILED", p.route, e.message); failed++; }
}
process.exit(failed ? 1 : 0);
