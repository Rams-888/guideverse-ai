// Decides whether a user's message is a QUESTION about the app, a CHANGE REQUEST
// for the development team, or UNCLEAR (needs a human to look at it).
// Runs on the same local Ollama model as the rest of GuideVerse.

const OLLAMA_URL = process.env.OLLAMA_URL ?? "http://localhost:11434";
const CHAT_MODEL = process.env.OLLAMA_CHAT_MODEL ?? "llama3.2";

export type Intent = "question" | "change_request" | "unclear";

export interface IntentResult {
  intent: Intent;
  confidence: number; // 0 to 1
  summary: string; // one-line developer-style summary (change requests only)
}

// Below this confidence, the message goes to a human reviewer instead.
export const MIN_CONFIDENCE = 0.6;

const SYSTEM_PROMPT = `You sort messages that users type into an assistant inside a web app.
Pick exactly one intent:
- "question": the user wants to know how to do something, where something is, or what something means.
- "change_request": the user wants the product itself changed: a new feature, a modification, a bug fix, or reports something broken that the developers should fix.
- "unclear": greetings, small talk, nonsense, or a message that could be either.

Reply with JSON only, in this shape:
{"intent": "question" | "change_request" | "unclear", "confidence": a number from 0 to 1, "summary": "short one-line description for developers if change_request, otherwise empty"}

Examples:
"How do I cancel my plan?" -> {"intent":"question","confidence":0.97,"summary":""}
"Where can I change my password?" -> {"intent":"question","confidence":0.96,"summary":""}
"Please add a dark mode" -> {"intent":"change_request","confidence":0.97,"summary":"Add a dark mode option"}
"The save button does nothing when I click it" -> {"intent":"change_request","confidence":0.85,"summary":"Save button does not respond to clicks"}
"I wish tasks had due dates" -> {"intent":"change_request","confidence":0.9,"summary":"Add due dates to tasks"}
"hello" -> {"intent":"unclear","confidence":0.9,"summary":""}
"billing" -> {"intent":"unclear","confidence":0.6,"summary":""}`;

export function parseIntent(raw: string): IntentResult {
  try {
    const data = JSON.parse(raw);
    const intent: Intent =
      data.intent === "question" || data.intent === "change_request" ? data.intent : "unclear";
    let confidence = Number(data.confidence);
    if (!Number.isFinite(confidence)) confidence = 0;
    confidence = Math.min(1, Math.max(0, confidence));
    const summary = typeof data.summary === "string" ? data.summary.trim() : "";
    // Not sure enough? Send it to a human.
    if (intent !== "unclear" && confidence < MIN_CONFIDENCE) {
      return { intent: "unclear", confidence, summary };
    }
    return { intent, confidence, summary };
  } catch {
    return { intent: "unclear", confidence: 0, summary: "" };
  }
}

export async function classifyIntent(message: string): Promise<IntentResult> {
  const res = await fetch(`${OLLAMA_URL}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: CHAT_MODEL,
      stream: false,
      format: "json",
      options: { temperature: 0, num_predict: 120 },
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: message }
      ]
    })
  });
  if (!res.ok) {
    throw new Error(`Ollama intent request failed (${res.status}): ${await res.text()}`);
  }
  const data = (await res.json()) as { message: { content: string } };
  return parseIntent(data.message.content);
}
