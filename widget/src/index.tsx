// GuideVerse Widget — v0.2 (Module B, Phase 2)
// Now calls the real /api/ask endpoint (embeddings + local LLM) instead
// of the placeholder keyword search.

import { useState } from "react";

interface GuideVerseWidgetProps {
  apiUrl: string;
}

export function GuideVerseWidget({ apiUrl }: GuideVerseWidgetProps) {
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState<string | null>(null);
  const [sources, setSources] = useState<{ route: string; title: string }[]>([]);
  const [loading, setLoading] = useState(false);

  async function handleAsk() {
    if (!question.trim()) return;
    setLoading(true);
    setAnswer(null);
    try {
      const res = await fetch(`${apiUrl}/api/ask`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question })
      });
      const data = await res.json();
      setAnswer(data.answer ?? "Something went wrong.");
      setSources(data.sources ?? []);
    } catch (err) {
      setAnswer("Couldn't reach the assistant. Is the backend running?");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div style={{ border: "1px solid #ddd", borderRadius: 8, padding: 16, maxWidth: 380, fontFamily: "sans-serif" }}>
      <div style={{ fontWeight: 600, marginBottom: 8 }}>Ask GuideVerse</div>
      <input
        value={question}
        onChange={e => setQuestion(e.target.value)}
        onKeyDown={e => e.key === "Enter" && handleAsk()}
        placeholder="How do I..."
        style={{ width: "100%", padding: 8, marginBottom: 8, boxSizing: "border-box" }}
      />
      <button onClick={handleAsk} disabled={loading}>
        {loading ? "Thinking..." : "Ask"}
      </button>

      {answer && (
        <div style={{ marginTop: 12, padding: 10, background: "#f7f7f7", borderRadius: 6 }}>
          <div style={{ whiteSpace: "pre-wrap" }}>{answer}</div>
          {sources.length > 0 && (
            <div style={{ marginTop: 8, fontSize: 12, color: "#666" }}>
              Sources: {sources.map(s => s.title ?? s.route).join(", ")}
            </div>
          )}
        </div>
      )}
    </div>
  );
}