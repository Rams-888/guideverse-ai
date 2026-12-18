// Reports: turns what GuideVerse knows about a page (or the whole site) into a
// formatted PDF or Word document. Tables come straight from the site map; a short
// overview is written by the local AI model, with a plain fallback if it is slow or off.

import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import type { PDFFont, PDFPage } from "pdf-lib";
import { Document, Packer, Paragraph, HeadingLevel, Table, TableRow, TableCell, TextRun, WidthType, ShadingType } from "docx";
import "./env.js";
import crypto from "node:crypto";
import { pool } from "./db.js";
import { embed, toVectorLiteral } from "./embeddings.js";

const OLLAMA_URL = process.env.OLLAMA_URL ?? "http://localhost:11434";
const CHAT_MODEL = process.env.OLLAMA_CHAT_MODEL ?? "llama3.2";

// ---------------------------------------------------------------------------
// Data
// ---------------------------------------------------------------------------
export interface ReportItem {
  name: string;
  kind: string;
  does: string;
}
export interface ReportSection {
  name: string;
  route: string;
  about: string;
  items: ReportItem[];
}
export interface ReportData {
  title: string;
  siteName: string;
  preparedFor: string;
  date: string;
  overview: string;
  sections: ReportSection[];
  related: string[];
}

const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);

export function explainItem(kind: string, label: string): string {
  const l = label.replace(/\s+/g, " ").trim();
  if (kind === "input") return "A field you fill in or tick.";
  if (kind === "link") return "Takes you to another page.";
  const words = l.split(" ");
  const first = words[0].toLowerCase();
  const rest = words.slice(1).join(" ").replace(/^(a|an|the|your)\s+/i, "");
  switch (first) {
    case "add":
    case "create":
    case "new":
      return `Adds a new ${rest || "item"}.`;
    case "delete":
      return "Deletes that item.";
    case "remove":
      return "Takes that item away.";
    case "save":
      return rest ? `Saves what you changed in your ${rest}.` : "Saves what you changed.";
    case "update":
      return `Saves your new ${rest || "details"}.`;
    case "change":
      return `Changes your ${rest || "details"} to what you typed.`;
    case "cancel":
      return `Cancels your ${rest || "request"}.`;
    case "yes,":
      return "Confirms the action you just chose.";
    case "keep":
      return `Keeps your ${rest || "settings"} as ${rest ? "it is" : "they are"}.`;
    case "mark":
      return `Marks it as ${rest || "done"}.`;
    case "reopen":
      return "Brings a finished item back.";
    case "subscribe":
      return `Starts your ${rest.replace(/^to\s+/i, "") || "new"} subscription.`;
    case "show":
    case "open":
    case "view":
    case "see":
      return `Opens ${rest || "more details"}.`;
    case "submit":
    case "send":
      return "Sends what you filled in.";
    default:
      return "A button you can click.";
  }
}

function itemsOf(actions: unknown): ReportItem[] {
  const out: ReportItem[] = [];
  const seen = new Set<string>();
  if (!Array.isArray(actions)) return out;
  for (const a of actions as { label?: string; kind?: string }[]) {
    for (const part of String(a.label ?? "").split(" / ")) {
      const name = part.trim();
      const kind = a.kind ?? "button";
      if (!name || seen.has(`${kind}:${name}`)) continue;
      seen.add(`${kind}:${name}`);
      out.push({ name, kind, does: explainItem(kind, name) });
    }
  }
  return out;
}

function aboutOf(description: string | null): string {
  return String(description ?? "").split(/Sections:|Common questions:/)[0].trim();
}
const cleanTitle = (t: string | null, route: string) => String(t ?? route).replace(/ – .*$/, "");

// ---------------------------------------------------------------------------
// Asking for a report
// ---------------------------------------------------------------------------
export function isReportRequest(question: string): boolean {
  const t = question.toLowerCase();
  if (/^\s*(how|where|what|why|when|which)\b/.test(t)) return false;
  const noun = /\b(report|user guide|guide|manual|summary|document|pdf|docx|word document|write-?up)\b/.test(t);
  const verb = /\b(give|make|create|generate|prepare|write|send|need|want|get|download|export|produce|can i have|could i have)\b/.test(t);
  return (noun && verb) || /\breport (on|about|for|of)\b/.test(t);
}

function wantsWholeSite(question: string): boolean {
  const t = question.toLowerCase();
  return (
    /\b(whole|entire|full|complete|all (the )?(pages|features)|every (page|feature))\b/.test(t) ||
    (/\b(user guide|manual)\b/.test(t) && !/\b(for|on|about)\b/.test(t))
  );
}

async function writeOverview(subject: string, about: string, things: string[]): Promise<string> {
  const fallback = `${about}${about && !/[.!?]$/.test(about) ? "." : ""} ${
    things.length ? `It has ${things.length} things you can use.` : ""
  }`.trim();
  // The AI-written overview is optional, because on a CPU it can take a minute.
  // Turn it on with REPORT_AI_OVERVIEW=true in backend/.env.
  if (process.env.REPORT_AI_OVERVIEW !== "true") return fallback;
  try {
    const res = await fetch(`${OLLAMA_URL}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(90_000),
      body: JSON.stringify({
        model: CHAT_MODEL,
        stream: false,
        options: { temperature: 0.2, num_predict: 140 },
        messages: [
          {
            role: "system",
            content:
              "You write short, friendly overviews for a user guide. Use ONLY the facts given. " +
              "Never invent buttons, pages or features. Write two or three plain sentences in one paragraph."
          },
          { role: "user", content: `Subject: ${subject}\nWhat it is: ${about}\nThings on it: ${things.join(", ") || "none listed"}` }
        ]
      })
    });
    if (!res.ok) return fallback;
    const data = (await res.json()) as { message?: { content?: string } };
    const text = String(data.message?.content ?? "").replace(/\s+/g, " ").trim();
    return text.length > 20 ? text : fallback;
  } catch {
    return fallback;
  }
}

export async function prepareReport(question: string, preparedFor: string): Promise<ReportData | null> {
  const all = await pool.query(`SELECT route, title, description, actions FROM pages WHERE route <> '/login' ORDER BY route`);
  if (all.rows.length === 0) return null;

  // The site name is the part after the dash in page titles ("Billing – TaskFlow").
  const suffixes = new Map<string, number>();
  for (const r of all.rows) {
    const m = / – (.+)$/.exec(String(r.title ?? ""));
    if (m) suffixes.set(m[1], (suffixes.get(m[1]) ?? 0) + 1);
  }
  const siteName = [...suffixes.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "this site";
  const date = new Date().toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });

  let rows = all.rows;
  let related: string[] = [];
  let title: string;
  let subject: string;
  if (wantsWholeSite(question)) {
    title = `${siteName} user guide`;
    subject = `The whole ${siteName} website`;
  } else {
    const near = await pool.query(
      `SELECT route, title, description, actions FROM pages
       WHERE embedding IS NOT NULL AND route <> '/login' ORDER BY embedding <=> $1 LIMIT 3`,
      [toVectorLiteral(await embed(question))]
    );
    if (near.rows.length === 0) return null;
    rows = [near.rows[0]];
    related = near.rows.slice(1).map((r) => cleanTitle(r.title, r.route));
    title = `How ${cleanTitle(near.rows[0].title, near.rows[0].route)} works`;
    subject = `The ${cleanTitle(near.rows[0].title, near.rows[0].route)} page of ${siteName}`;
  }

  const sections: ReportSection[] = rows.map((r) => ({
    name: cleanTitle(r.title, r.route),
    route: r.route,
    about: aboutOf(r.description),
    items: itemsOf(r.actions)
  }));
  const aboutText =
    sections.length === 1
      ? sections[0].about
      : `A guide to the ${sections.length} pages of ${siteName}: ${sections.map((s) => s.name).join(", ")}.`;
  const things = sections.length === 1 ? sections[0].items.map((i) => i.name) : sections.map((s) => s.name);
  const overview = await writeOverview(subject, aboutText, things);
  return { title, siteName, preparedFor, date, overview, sections, related };
}

// ---------------------------------------------------------------------------
// Keeping reports for a while so the person can download both formats
// ---------------------------------------------------------------------------
const store = new Map<string, { owner: string; data: ReportData; at: number }>();
export function saveReport(owner: string, data: ReportData): string {
  const now = Date.now();
  for (const [k, v] of store) if (now - v.at > 60 * 60 * 1000) store.delete(k);
  const id = crypto.randomBytes(9).toString("base64url");
  store.set(id, { owner, data, at: now });
  return id;
}
export function getReport(id: string) {
  return store.get(id);
}
export const fileName = (title: string) => title.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").toLowerCase() || "report";

// ---------------------------------------------------------------------------
// PDF
// ---------------------------------------------------------------------------
const INK = rgb(0.106, 0.153, 0.251);
const TEAL = rgb(0.043, 0.498, 0.439);
const GREY = rgb(0.357, 0.404, 0.502);
const LINE = rgb(0.847, 0.871, 0.91);

// Standard PDF fonts only cover Western characters; swap anything else for "?".
const safe = (t: string) => t.replace(/[^\x20-\x7E\u00A0-\u00FF\u2013\u2014\u2018\u2019\u201C\u201D\u2022\u2026]/g, "?");

function wrapText(text: string, font: PDFFont, size: number, maxWidth: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of safe(text).split(/\s+/).filter(Boolean)) {
    const trial = line ? `${line} ${word}` : word;
    if (font.widthOfTextAtSize(trial, size) <= maxWidth) line = trial;
    else {
      if (line) lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  return lines.length ? lines : [""];
}

export async function makePdf(d: ReportData): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(d.title);
  pdf.setAuthor("GuideVerse AI");
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const W = 595.28, H = 841.89, M = 50, CW = W - 2 * M;
  let page: PDFPage = pdf.addPage([W, H]);
  let y = H - M;

  const ensure = (need: number) => {
    if (y - need < M + 20) {
      page = pdf.addPage([W, H]);
      y = H - M;
    }
  };
  const paragraph = (text: string, size = 10.5, font = regular, color = INK, gap = 8) => {
    const lines = wrapText(text, font, size, CW);
    for (const ln of lines) {
      ensure(size + 4);
      page.drawText(ln, { x: M, y: y - size, size, font, color });
      y -= size + 4;
    }
    y -= gap;
  };
  const heading = (text: string, size: number, color = TEAL) => {
    ensure(size + 24);
    y -= 6;
    page.drawText(safe(text), { x: M, y: y - size, size, font: bold, color });
    y -= size + 8;
  };

  // title block
  page.drawText(safe(d.title), { x: M, y: y - 24, size: 24, font: bold, color: INK });
  y -= 34;
  page.drawText(safe(`Prepared for ${d.preparedFor}  |  ${d.date}`), { x: M, y: y - 10, size: 10, font: regular, color: GREY });
  y -= 20;
  page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 1.2, color: LINE });
  y -= 14;

  heading("Overview", 14);
  paragraph(d.overview);

  const colW = [150, 70, CW - 220];
  for (const s of d.sections) {
    heading(s.name, 14);
    if (s.about) paragraph(s.about, 10.5, regular, INK, 6);
    if (s.items.length === 0) {
      paragraph("There is nothing to click on this page. It is for reading.", 10, regular, GREY);
      continue;
    }
    // table header
    ensure(26);
    page.drawRectangle({ x: M, y: y - 20, width: CW, height: 20, color: INK });
    let x = M;
    ["Item", "Type", "What it does"].forEach((h, i) => {
      page.drawText(h, { x: x + 6, y: y - 14, size: 9.5, font: bold, color: rgb(1, 1, 1) });
      x += colW[i];
    });
    y -= 20;
    s.items.forEach((it, n) => {
      const cells = [it.name, it.kind === "input" ? "field" : it.kind, it.does];
      const wrapped = cells.map((c, i) => wrapText(c, regular, 9.5, colW[i] - 12));
      const rowH = Math.max(...wrapped.map((w) => w.length)) * 13 + 8;
      ensure(rowH);
      if (n % 2 === 1) page.drawRectangle({ x: M, y: y - rowH, width: CW, height: rowH, color: rgb(0.96, 0.97, 0.98) });
      let cx = M;
      wrapped.forEach((lines, i) => {
        lines.forEach((ln, k) => page.drawText(ln, { x: cx + 6, y: y - 15 - k * 13, size: 9.5, font: regular, color: INK }));
        cx += colW[i];
      });
      page.drawLine({ start: { x: M, y: y - rowH }, end: { x: W - M, y: y - rowH }, thickness: 0.5, color: LINE });
      y -= rowH;
    });
    y -= 12;
  }

  if (d.related.length) {
    heading("Related pages", 13);
    paragraph(d.related.join(", "));
  }
  paragraph(`Generated by GuideVerse AI from the site's source code on ${d.date}.`, 9, regular, GREY, 0);

  const pages = pdf.getPages();
  pages.forEach((p, i) => {
    p.drawText(`GuideVerse AI   |   Page ${i + 1} of ${pages.length}`, { x: M, y: 26, size: 8.5, font: regular, color: GREY });
  });
  return pdf.save();
}

// ---------------------------------------------------------------------------
// Word
// ---------------------------------------------------------------------------
export async function makeDocx(d: ReportData): Promise<Buffer> {
  const cell = (text: string, opts: { head?: boolean; width: number }) =>
    new TableCell({
      width: { size: opts.width, type: WidthType.PERCENTAGE },
      shading: opts.head ? { type: ShadingType.CLEAR, color: "auto", fill: "1B2740" } : undefined,
      margins: { top: 60, bottom: 60, left: 100, right: 100 },
      children: [
        new Paragraph({
          children: [new TextRun({ text, bold: !!opts.head, color: opts.head ? "FFFFFF" : "1B2740", size: 20 })]
        })
      ]
    });

  const children: (Paragraph | Table)[] = [
    new Paragraph({ heading: HeadingLevel.TITLE, children: [new TextRun({ text: d.title, bold: true, color: "1B2740" })] }),
    new Paragraph({ spacing: { after: 200 }, children: [new TextRun({ text: `Prepared for ${d.preparedFor}  |  ${d.date}`, color: "5B6780", size: 20 })] }),
    new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun({ text: "Overview", color: "0B7F70" })] }),
    new Paragraph({ spacing: { after: 160 }, children: [new TextRun({ text: d.overview, size: 22 })] })
  ];

  for (const s of d.sections) {
    children.push(new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun({ text: s.name, color: "0B7F70" })] }));
    if (s.about) children.push(new Paragraph({ spacing: { after: 120 }, children: [new TextRun({ text: s.about, size: 22 })] }));
    if (s.items.length === 0) {
      children.push(new Paragraph({ children: [new TextRun({ text: "There is nothing to click on this page. It is for reading.", italics: true, color: "5B6780" })] }));
      continue;
    }
    children.push(
      new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        rows: [
          new TableRow({ tableHeader: true, children: [cell("Item", { head: true, width: 28 }), cell("Type", { head: true, width: 14 }), cell("What it does", { head: true, width: 58 })] }),
          ...s.items.map(
            (it) =>
              new TableRow({
                children: [cell(it.name, { width: 28 }), cell(it.kind === "input" ? "field" : it.kind, { width: 14 }), cell(it.does, { width: 58 })]
              })
          )
        ]
      })
    );
    children.push(new Paragraph({ text: "" }));
  }
  if (d.related.length) {
    children.push(new Paragraph({ heading: HeadingLevel.HEADING_2, children: [new TextRun({ text: "Related pages", color: "0B7F70" })] }));
    children.push(new Paragraph({ children: [new TextRun({ text: d.related.join(", "), size: 22 })] }));
  }
  children.push(
    new Paragraph({
      spacing: { before: 240 },
      children: [new TextRun({ text: `Generated by GuideVerse AI from the site's source code on ${d.date}.`, color: "5B6780", size: 18 })]
    })
  );

  const doc = new Document({ creator: "GuideVerse AI", title: d.title, sections: [{ children }] });
  return Packer.toBuffer(doc);
}
