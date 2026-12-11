import express from "express";
import cors from "cors";
import { pool } from "./db.js";
import { embed, toVectorLiteral } from "./embeddings.js";
import { classifyIntent } from "./intent.js";

const app = express();
app.use(cors());
app.use(express.json({ limit: "2mb" }));

const OLLAMA_URL = process.env.OLLAMA_URL ?? "http://localhost:11434";
const CHAT_MODEL = process.env.OLLAMA_CHAT_MODEL ?? "llama3.2";

app.get("/health", (_req, res) => {
  res.json({ ok: true, service: "guideverse-backend" });
});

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

app.post("/api/ask", async (req, res) => {
  const question = String(req.body?.question ?? "").trim();
  if (!question) {
    return res.status(400).json({ error: "question is required" });
  }

  try {
    const intent = await classifyIntent(question);
const questionEmbedding = await embed(question);

if (intent.intent !== "question") {
  const near = await pool.query(
    `SELECT route FROM pages WHERE embedding IS NOT NULL ORDER BY embedding <=> $1 LIMIT 1`,
    [toVectorLiteral(questionEmbedding)]
  );
  const status = intent.intent === "change_request" ? "new" : "needs_review";
  const summary = intent.summary || question.slice(0, 120);
  const saved = await pool.query(
    `INSERT INTO change_requests (page_route, summary, raw_message, status, confidence)
     VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [near.rows[0]?.route ?? null, summary, question, status, intent.confidence]
  );
  return res.json({
    answer:
      intent.intent === "change_request"
        ? `Thanks, I've passed this on to the team: "${summary}".`
        : "I'm not sure if that's a question or a change you'd like, so I've sent it to the team to take a look.",
    intent: intent.intent,
    requestId: saved.rows[0].id,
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
        answer: "I don't know about that yet — no pages have been indexed.",
        sources: []
      });
    }

    const context = matches.rows
  .map((r) => {
    const acts = Array.isArray(r.actions)
      ? (r.actions as { label: string; kind?: string }[])
      : [];
    const buttons = acts.filter((a) => a.kind === "button" || a.kind === "link").map((a) => a.label);
    const fields = acts.filter((a) => a.kind === "input").map((a) => a.label);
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
      answer: chatData.message.content,
      sources: matches.rows.slice(0, 3).map(r => ({
        route: r.route,
        title: r.title,
        similarity: r.similarity
      }))
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "failed to answer question" });
  }
});
// Classify a message without saving anything (used later for evaluation).
app.post("/api/classify", async (req, res) => {
  const message = String(req.body?.message ?? "").trim();
  if (!message) return res.status(400).json({ error: "message is required" });
  try {
    res.json(await classifyIntent(message));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "failed to classify" });
  }
});

// List the latest logged requests.
app.get("/api/requests", async (_req, res) => {
  const r = await pool.query(
    `SELECT id, page_route, summary, raw_message, status, confidence, created_at
     FROM change_requests ORDER BY id DESC LIMIT 20`
  );
  res.json(r.rows);
});
// Adds the columns the review queue needs. Safe to run every time.
async function ensureSchema() {
  await pool.query(`ALTER TABLE change_requests ADD COLUMN IF NOT EXISTS status TEXT DEFAULT 'new'`);
  await pool.query(`ALTER TABLE change_requests ADD COLUMN IF NOT EXISTS confidence REAL`);
}
ensureSchema().catch((err) => console.error("schema update failed", err));

const PORT = process.env.PORT ? Number(process.env.PORT) : 4000;
app.listen(PORT, () => {
  console.log(`GuideVerse backend listening on http://localhost:${PORT}`);
});