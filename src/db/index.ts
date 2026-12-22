import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";

export const DEFAULT_DATABASE_URL =
  "postgresql://kanban:kanban_local@localhost:5432/agent_kanban";

type GlobalDbState = {
  __kanbanPgPool?: Pool;
  __kanbanDb?: NodePgDatabase<typeof schema>;
};

const globalForDb = globalThis as unknown as GlobalDbState;

export const pool: Pool =
  globalForDb.__kanbanPgPool ??
  new Pool({
    connectionString: process.env.DATABASE_URL ?? DEFAULT_DATABASE_URL,
    max: 20,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  });

export const db: NodePgDatabase<typeof schema> =
  globalForDb.__kanbanDb ?? drizzle(pool, { schema });

if (process.env.NODE_ENV !== "production") {
  globalForDb.__kanbanPgPool = pool;
  globalForDb.__kanbanDb = db;
}

export type DbClient = typeof db;
export type DbTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type DbOrTx = DbClient | DbTransaction;

export { schema };
