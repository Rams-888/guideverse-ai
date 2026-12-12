// Files a change request as a ticket.
// With Jira credentials in backend/.env it creates a real Jira issue.
// Without them it runs in MOCK mode, so the whole flow can be demoed offline.

import fs from "node:fs";
import path from "node:path";

// Tiny .env reader (no extra package). Existing environment variables win.
function loadEnvFile() {
  const file = path.resolve(process.cwd(), ".env");
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && process.env[m[1]] === undefined) {
      process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
  }
}
loadEnvFile();

export interface TicketInput {
  id: number;
  summary: string;
  rawMessage: string;
  pageRoute: string | null;
  confidence: number | null;
}

export interface TicketResult {
  key: string;
  url: string;
  mode: "jira" | "mock";
}

const para = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });

export async function fileTicket(t: TicketInput): Promise<TicketResult> {
  const base = process.env.JIRA_BASE_URL?.replace(/\/+$/, "");
  const email = process.env.JIRA_EMAIL;
  const token = process.env.JIRA_API_TOKEN;
  const project = process.env.JIRA_PROJECT_KEY;

  if (!base || !email || !token || !project) {
    return { key: `MOCK-${t.id}`, url: `http://localhost:4000/admin#request-${t.id}`, mode: "mock" };
  }

  const confidence = t.confidence == null ? "n/a" : `${Math.round(t.confidence * 100)}%`;
  const res = await fetch(`${base}/rest/api/3/issue`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      Authorization: "Basic " + Buffer.from(`${email}:${token}`).toString("base64")
    },
    body: JSON.stringify({
      fields: {
        project: { key: project },
        summary: t.summary.slice(0, 250),
        issuetype: { name: process.env.JIRA_ISSUE_TYPE ?? "Task" },
        labels: ["guideverse"],
        description: {
          type: "doc",
          version: 1,
          content: [
            para(`User message: "${t.rawMessage}"`),
            para(`Related page: ${t.pageRoute ?? "unknown"}`),
            para(`Classifier confidence: ${confidence}`),
            para("Filed automatically by GuideVerse AI.")
          ]
        }
      }
    })
  });

  if (!res.ok) {
    throw new Error(`Jira request failed (${res.status}): ${await res.text()}`);
  }
  const data = (await res.json()) as { key: string };
  return { key: data.key, url: `${base}/browse/${data.key}`, mode: "jira" };
}
