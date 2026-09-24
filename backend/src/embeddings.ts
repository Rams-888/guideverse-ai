// Embeddings via a local Ollama instance — completely free, no API key,
// runs entirely on your machine. Uses nomic-embed-text (768 dimensions).

const OLLAMA_URL = process.env.OLLAMA_URL ?? "http://localhost:11434";
const EMBEDDING_MODEL = "nomic-embed-text";
export const EMBEDDING_DIMENSION = 768; // must match the pgvector column

export async function embed(text: string): Promise<number[]> {
  const res = await fetch(`${OLLAMA_URL}/api/embeddings`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model: EMBEDDING_MODEL, prompt: text })
  });

  if (!res.ok) {
    const body = await res.text();
    throw new Error(
      `Ollama embeddings request failed (${res.status}): ${body}. ` +
        `Is Ollama running, and have you run "ollama pull ${EMBEDDING_MODEL}"?`
    );
  }

  const data = (await res.json()) as { embedding: number[] };
  return data.embedding;
}

export function toVectorLiteral(embedding: number[]): string {
  return `[${embedding.join(",")}]`;
}