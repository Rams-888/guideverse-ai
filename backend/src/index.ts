import express from "express";
import cors from "cors";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pool } from "./db.js";
import { embed, toVectorLiteral } from "./embeddings.js";
import { classifyIntent } from "./intent.js";
import { fileTicket } from "./tickets.js";
import { login, requireRole, audit, ensureAuthSchema } from "./auth.js";
import { isReportRequest, prepareReport, saveReport, getReport, makePdf, makeDocx, fileName } from "./report.js";
import type { Session } from "./auth.js";

const app = express();
app.use(cors());
app.use(express.json({ limit: "2mb" }));

// Page uploads (the mapper and the SDK) only work from the seller's own laptop,
// never through a public link.
function localOnly(req: express.Request, res: express.Response, next: express.NextFunction) {
  if (req.headers["cf-connecting-ip"] || req.headers["x-forwarded-for"]) {
    return res.status(403).json({ error: "Only available on the seller's laptop for now." });
  }
  next();
}
app.post("/api/pages", localOnly);

const OLLAMA_URL = process.env.OLLAMA_URL ?? "http://localhost:11434";
const CHAT_MODEL = process.env.OLLAMA_CHAT_MODEL ?? "llama3.2";

app.get("/health", (_req, res) => {
  res.json({ ok: true, service: "guideverse-backend" });
});

// ---------------------------------------------------------------------------
// Knowledge base: pages reported by the SDK or the build-time mapper
// ---------------------------------------------------------------------------
app.post("/api/pages", async (req, res) => {
  const { route, title, description, actions } = req.body ?? {};
  if (!route) {
    return res.status(400).json({ error: "route is required" });
  }

  try {
    const actionLabels = Array.isArray(actions)
      ? actions.map((a: { label?: string }) => a.label).filter(Boolean).join(", ")
      : "";
    const textToEmbed = [title, description, route, actionLabels].filter(Boolean).join(" — ");
    const embedding = await embed(textToEmbed);

    await pool.query(
      `INSERT INTO pages (route, title, description, actions, embedding)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (route)
       DO UPDATE SET title = $2, description = COALESCE($3, pages.description), actions = $4, embedding = $5, updated_at = now()`,
      [
        route,
        title ?? null,
        description ?? null,
        JSON.stringify(actions ?? []),
        toVectorLiteral(embedding)
      ]
    );
    res.status(201).json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "failed to store page" });
  }
});

app.get("/api/pages", async (req, res) => {
  const q = String(req.query.q ?? "");
  try {
    const result = await pool.query(
      `SELECT route, title, description, actions
       FROM pages
       WHERE title ILIKE $1 OR description ILIKE $1
       LIMIT 5`,
      [`%${q}%`]
    );
    res.json({ results: result.rows });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "failed to query pages" });
  }
});

// ---------------------------------------------------------------------------
// Ask: classify, then either answer (question) or log (change request / unclear)
// ---------------------------------------------------------------------------
app.post("/api/ask", requireRole("client", "developer"), async (req, res) => {
  const question = String(req.body?.question ?? "").trim();
  if (!question) {
    return res.status(400).json({ error: "question is required" });
  }
  const session = res.locals.session as Session;
  // Evaluation runs (developer account only) are measured, not recorded: nothing is saved
  // or logged, and "ablate: actions" hides the button lists to show what they add.
  const evalMode = session.role === "developer" && req.headers["x-guideverse-eval"] === "1";
  const noActions = evalMode && req.headers["x-guideverse-ablate"] === "actions";
  if (!evalMode) await audit(session.sub, session.role, "ask", question);

  try {
    // "Give me a report on billing": built from the site map, no waiting for the AI model.
    if (isReportRequest(question)) {
      const data = await prepareReport(question, session.client);
      if (!data) {
        return res.json({
          intent: "report",
          answer: "I don't know this site well enough yet to write a report. Try again once the pages have been mapped.",
          sources: []
        });
      }
      const id = saveReport(session.sub, data);
      await audit(session.sub, session.role, "report_prepared", data.title);
      return res.json({
        intent: "report",
        answer: `I've prepared "${data.title}". Choose a format below to download it.`,
        report: { id, title: data.title },
        sources: []
      });
    }

    const intent = await classifyIntent(question);
    const questionEmbedding = await embed(question);

    if (intent.intent !== "question" && evalMode) {
      return res.json({
        intent: intent.intent,
        confidence: intent.confidence,
        answer: "(evaluation run: not saved)",
        sources: []
      });
    }

    if (intent.intent !== "question") {
      const near = await pool.query(
        `SELECT route FROM pages WHERE embedding IS NOT NULL ORDER BY embedding <=> $1 LIMIT 1`,
        [toVectorLiteral(questionEmbedding)]
      );
      const status = intent.intent === "change_request" ? "new" : "needs_review";
      const summary = intent.summary || question.slice(0, 120);
      const saved = await pool.query(
        `INSERT INTO change_requests (page_route, summary, raw_message, status, confidence, client_name)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [near.rows[0]?.route ?? null, summary, question, status, intent.confidence, session.client]
      );
      const requestId: number = saved.rows[0].id;

      if (intent.intent === "change_request") {
        // Confident change request: file the ticket straight away.
        const ticket = await fileAndRecord(requestId);
        return res.json({
          intent: intent.intent,
          requestId,
          answer: ticket
            ? `Thanks, I've passed this on to the team as ${ticket.key}: "${summary}".`
            : `Thanks, I've noted this for the team: "${summary}".`,
          sources: []
        });
      }

      return res.json({
        intent: intent.intent,
        requestId,
        answer:
          "I'm not sure if that's a question or a change you'd like, so I've sent it to the team to take a look.",
        sources: []
      });
    }

    const matches = await pool.query(
      `SELECT route, title, description, actions,
              1 - (embedding <=> $1) AS similarity
       FROM pages
       WHERE embedding IS NOT NULL
       ORDER BY embedding <=> $1
       LIMIT 4`,
      [toVectorLiteral(questionEmbedding)]
    );

    if (matches.rows.length === 0) {
      return res.json({
        intent: "question",
        answer: "I don't know about that yet — no pages have been indexed.",
        sources: []
      });
    }

    const context = matches.rows
      .map((r) => {
        const acts = Array.isArray(r.actions)
          ? (r.actions as { label: string; kind?: string }[])
          : [];
        const buttons = noActions ? [] : acts.filter((a) => a.kind === "button" || a.kind === "link").map((a) => a.label);
        const fields = noActions ? [] : acts.filter((a) => a.kind === "input").map((a) => a.label);
        const name = String(r.title ?? r.route).replace(/ – .*$/, "");
        return (
          `${name}\n` +
          `What it is: ${r.description ?? "(none)"}\n` +
          `Buttons you can click: ${buttons.join(", ") || "none"}\n` +
          `Boxes you can fill in: ${fields.join(", ") || "none"}`
        );
      })
      .join("\n\n");

    const chatRes = await fetch(`${OLLAMA_URL}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: CHAT_MODEL,
        stream: false,
        options: { temperature: 0.2 },
        messages: [
          {
            role: "system",
            content:
              "You are GuideVerse, a friendly helper inside a web app. " +
              "Talk like a helpful coworker: warm, plain and short. " +
              "Use ONLY the page information provided. " +
              "Answer in one to three short, natural sentences, like this example: " +
              "'Head to Billing, type your new card number in the Card number box, then click Update payment method.' " +
              "Use the exact names of buttons and boxes from the information. " +
              "Buttons are clicked; boxes are typed into. " +
              "Never write URLs, routes, brackets, numbered lists, or labels like 'Page:' or 'input'. " +
              "If the answer is not in the information, say you aren't sure and suggest checking the Help page."
          },
          {
            role: "user",
            content: `Pages:\n\n${context}\n\nQuestion: ${question}`
          }
        ]
      })
    });

    if (!chatRes.ok) {
      const body = await chatRes.text();
      throw new Error(
        `Ollama chat request failed (${chatRes.status}): ${body}. ` +
          `Is Ollama running, and have you run "ollama pull ${CHAT_MODEL}"?`
      );
    }

    const chatData = (await chatRes.json()) as { message: { content: string } };

    res.json({
      intent: "question",
      confidence: intent.confidence,
      answer: chatData.message.content,
      sources: matches.rows.slice(0, 3).map((r) => ({
        route: r.route,
        title: String(r.title ?? r.route).replace(/ – .*$/, ""),
        similarity: r.similarity
      }))
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "failed to answer question" });
  }
});

// Classify a message without saving anything (used later for evaluation).
app.post("/api/classify", requireRole("client", "developer"), async (req, res) => {
  const message = String(req.body?.message ?? "").trim();
  if (!message) return res.status(400).json({ error: "message is required" });
  try {
    res.json(await classifyIntent(message));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "failed to classify" });
  }
});

// ---------------------------------------------------------------------------
// Change requests and the human review queue
// ---------------------------------------------------------------------------
const REQUEST_COLUMNS =
  "id, page_route, summary, raw_message, status, confidence, client_name, ticket_url, created_at";

app.get("/api/requests", requireRole("developer"), async (req, res) => {
  const status = String(req.query.status ?? "");
  try {
    const r = status
      ? await pool.query(
          `SELECT ${REQUEST_COLUMNS} FROM change_requests WHERE status = $1 ORDER BY id DESC LIMIT 50`,
          [status]
        )
      : await pool.query(`SELECT ${REQUEST_COLUMNS} FROM change_requests ORDER BY id DESC LIMIT 50`);
    res.json(r.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "failed to list requests" });
  }
});

// A reviewer approves a request: optionally edit the summary, then file the ticket.
app.post("/api/requests/:id/approve", requireRole("developer"), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: "bad id" });
  const summary = String(req.body?.summary ?? "").trim();
  try {
    if (summary) {
      await pool.query(`UPDATE change_requests SET summary = $1 WHERE id = $2`, [summary, id]);
    }
    const ticket = await fileAndRecord(id);
    if (!ticket) return res.status(502).json({ error: "ticket could not be filed" });
    const who = res.locals.session as Session;
    await audit(who.sub, who.role, "approve_request", `#${id} ${ticket.key}`);
    res.json({ ok: true, ticket });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "failed to approve request" });
  }
});

// A reviewer decides it is not a change request.
app.post("/api/requests/:id/dismiss", requireRole("developer"), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: "bad id" });
  try {
    await pool.query(`UPDATE change_requests SET status = 'dismissed' WHERE id = $1`, [id]);
    const who = res.locals.session as Session;
    await audit(who.sub, who.role, "dismiss_request", `#${id}`);
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "failed to dismiss request" });
  }
});

// ---------------------------------------------------------------------------
// Login and the seller's activity feed
// ---------------------------------------------------------------------------
app.post("/api/auth/login", login);

app.get("/api/auth/me", requireRole("client", "developer"), (_req, res) => {
  res.json(res.locals.session);
});

app.get("/api/activity", requireRole("developer"), async (_req, res) => {
  try {
    const r = await pool.query(`SELECT id, at, actor, role, action, detail FROM audit_log ORDER BY id DESC LIMIT 60`);
    res.json(r.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "failed to read activity" });
  }
});

// ---------------------------------------------------------------------------
// Guided tour: the page list and a one-line summary of each page
// (the widget adds the visible buttons while it walks through the site)
// ---------------------------------------------------------------------------
app.get("/api/tour", requireRole("client", "developer"), async (req, res) => {
  const wanted = String(req.query.routes ?? "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
  try {
    const r = await pool.query(`SELECT route, title, description FROM pages WHERE route <> '/login' ORDER BY route`);
    const byRoute = new Map<string, { route: string; title: string | null; description: string | null }>(
      r.rows.map((p) => [p.route, p])
    );
    const rows = wanted.length ? wanted.map((rt) => byRoute.get(rt)).filter((p) => p !== undefined) : r.rows;
    const steps = rows.map((p) => ({
      route: p!.route,
      name: String(p!.title ?? p!.route).replace(/ – .*$/, ""),
      about: String(p!.description ?? "").split(/Sections:|Common questions:/)[0].trim()
    }));
    const who = res.locals.session as Session;
    await audit(who.sub, who.role, "tour_started", `${steps.length} pages`);
    res.json({ steps });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "failed to build the tour" });
  }
});

// The widget reports a few events so the seller's activity feed can show them.
const WIDGET_EVENTS = new Set(["tour_finished", "tour_stopped"]);
app.post("/api/events", requireRole("client", "developer"), async (req, res) => {
  const event = String(req.body?.event ?? "");
  if (!WIDGET_EVENTS.has(event)) return res.status(400).json({ error: "unknown event" });
  const who = res.locals.session as Session;
  await audit(who.sub, who.role, event, String(req.body?.detail ?? "").slice(0, 100));
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Reports: the person downloads what they asked for as a PDF or a Word file
// ---------------------------------------------------------------------------
app.get("/api/reports/:id/:format", requireRole("client", "developer"), async (req, res) => {
  const who = res.locals.session as Session;
  const format = req.params.format;
  if (format !== "pdf" && format !== "docx") return res.status(400).json({ error: "format must be pdf or docx" });
  const report = getReport(req.params.id);
  if (!report || report.owner !== who.sub) {
    return res.status(404).json({ error: "That report is no longer available. Please ask for it again." });
  }
  try {
    const bytes = format === "pdf" ? await makePdf(report.data) : await makeDocx(report.data);
    await audit(who.sub, who.role, "report_download", `${format}: ${report.data.title}`);
    res.setHeader(
      "Content-Type",
      format === "pdf" ? "application/pdf" : "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    );
    res.setHeader("Content-Disposition", `attachment; filename="${fileName(report.data.title)}.${format}"`);
    res.send(Buffer.from(bytes));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "failed to build the report" });
  }
});

// The review page itself: http://localhost:4000/admin (it asks the seller to log in)
app.get("/admin", (_req, res) => {
  const file = fileURLToPath(new URL("./admin.html", import.meta.url));
  res.type("html").send(fs.readFileSync(file, "utf8"));
});

// Files the ticket for a saved request and records the result.
// Returns null (and leaves the request unfiled) if filing fails.
async function fileAndRecord(id: number) {
  const r = await pool.query(
    `SELECT id, page_route, summary, raw_message, confidence FROM change_requests WHERE id = $1`,
    [id]
  );
  const row = r.rows[0];
  if (!row) return null;
  try {
    const ticket = await fileTicket({
      id: row.id,
      summary: row.summary,
      rawMessage: row.raw_message,
      pageRoute: row.page_route,
      confidence: row.confidence
    });
    await pool.query(`UPDATE change_requests SET ticket_url = $1, status = 'filed' WHERE id = $2`, [
      ticket.url,
      id
    ]);
    return ticket;
  } catch (err) {
    console.error("ticket filing failed", err);
    return null;
  }
}

// Adds the columns the review queue needs. Safe to run every time.
async function ensureSchema() {
  await pool.query(`ALTER TABLE change_requests ADD COLUMN IF NOT EXISTS status TEXT DEFAULT 'new'`);
  await pool.query(`ALTER TABLE change_requests ADD COLUMN IF NOT EXISTS confidence REAL`);
  await pool.query(`ALTER TABLE change_requests ADD COLUMN IF NOT EXISTS client_name TEXT`);
  await ensureAuthSchema();
}
ensureSchema().catch((err) => console.error("schema update failed", err));

// Serve the built pilot website (run "npm run build:pilot" first), so one address
// carries both the website and the assistant.
const pilotDist = fileURLToPath(new URL("../../pilot-app/dist/", import.meta.url));
if (fs.existsSync(pilotDist)) {
  app.use(express.static(pilotDist));
  app.use((req, res, next) => {
    if (req.method !== "GET" || req.path.startsWith("/api")) return next();
    res.sendFile(path.join(pilotDist, "index.html"));
  });
  console.log(`Serving the pilot website from ${pilotDist}`);
}

const PORT = process.env.PORT ? Number(process.env.PORT) : 4000;
app.listen(PORT, () => {
  console.log(`GuideVerse backend listening on http://localhost:${PORT}`);
});
