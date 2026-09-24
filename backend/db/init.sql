-- GuideVerse AI knowledge base schema (Module A)
CREATE EXTENSION IF NOT EXISTS vector;

-- One row per page/route captured by the SDK or the build-time mapper.
CREATE TABLE IF NOT EXISTS pages (
    id           SERIAL PRIMARY KEY,
    route        TEXT NOT NULL UNIQUE,       -- e.g. "/settings/billing"
    title        TEXT,                       -- e.g. "Billing settings"
    description  TEXT,                       -- short human/LLM-written summary
    actions      JSONB DEFAULT '[]'::jsonb,  -- e.g. [{"label": "Cancel plan", "selector": "#cancel-btn"}]
    embedding    vector(1536),               -- adjust dimension to match your embedding model
    updated_at   TIMESTAMPTZ DEFAULT now()
);

-- Requested changes captured by the "Log request" output channel (Module B),
-- before/after they're filed as tickets in Jira/Linear.
CREATE TABLE IF NOT EXISTS change_requests (
    id           SERIAL PRIMARY KEY,
    page_route   TEXT REFERENCES pages(route),
    summary      TEXT NOT NULL,
    raw_message  TEXT NOT NULL,
    ticket_url   TEXT,                       -- filled in once filed
    created_at   TIMESTAMPTZ DEFAULT now()
);
