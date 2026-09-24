import { Pool } from "pg";

// Points at the docker-compose Postgres by default. Override with DATABASE_URL in prod.
export const pool = new Pool({
  connectionString:
    process.env.DATABASE_URL ??
    "postgres://guideverse:guideverse_dev@localhost:5432/guideverse"
});
