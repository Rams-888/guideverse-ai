import express from "express";
import cors from "cors";
import { pool } from "./db.js";
import { embed, toVectorLiteral } from "./embeddings.js";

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
    const questionEmbedding = await embed(question);

    const matches = await pool.query(
      `SELECT route, title, description, actions,
              1 - (embedding <=> $1) AS similarity
       FROM pages
       WHERE embedding IS NOT NULL
       ORDER BY embedding <=> $1
       LIMIT 5`,
      [toVectorLiteral(questionEmbedding)]
    );

    if (matches.rows.length === 0) {
      return res.json({
        answer: "I don't know about that yet — no pages have been indexed.",
        sources: []
      });
    }

    const context = matches.rows
  .map((r, i) => {
    const acts = Array.isArray(r.actions)
      ? r.actions.map((a: { label: string }) => a.label).join(", ")
      : "";
    return `[${i + 1}] Route: ${r.route}\nTitle: ${r.title ?? "(untitled)"}\nDescription: ${
      r.description ?? "(none)"
    }\nButtons and fields on this page: ${acts || "(none)"}`;
  })
  .join("\n\n");

    const chatRes = await fetch(`${OLLAMA_URL}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: CHAT_MODEL,
        stream: false,
        messages: [
          {
            role: "system",
            content:
              "You are GuideVerse, an in-app assistant that helps users understand this website. " +
              "Answer the user's question using ONLY the page information provided below. " +
              "If the answer isn't in the provided pages, say you don't know. " +
              "When relevant, mention which page (by title or route) the user should go to. " +
              "Keep answers short and conversational."
          },
          {
            role: "user",
            content: `Known pages:\n\n${context}\n\nUser question: ${question}`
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
      answer: chatData.message.content,
      sources: matches.rows.map(r => ({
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

const PORT = process.env.PORT ? Number(process.env.PORT) : 4000;
app.listen(PORT, () => {
  console.log(`GuideVerse backend listening on http://localhost:${PORT}`);
});