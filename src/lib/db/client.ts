import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { migrate as migratePglite } from "drizzle-orm/pglite/migrator";
import { drizzle as drizzleNodePg, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { migrate as migrateNodePg } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";
import * as schema from "./schema";

/**
 * Both drivers expose the same Drizzle query builder API. We type the handle as
 * NodePgDatabase to avoid union-call-signature friction; the runtime object is
 * either a PGlite or node-postgres Drizzle instance.
 */
export type Database = NodePgDatabase<typeof schema>;

export type DbHandle = {
  db: Database;
  kind: "pglite" | "pg";
  migrate: () => Promise<void>;
  close: () => Promise<void>;
};

const MIGRATIONS_DIR = path.resolve(process.cwd(), "drizzle");

export async function openDb(opts: { driver?: "pglite" | "pg"; url?: string; dataDir?: string } = {}): Promise<DbHandle> {
  const url = opts.url ?? process.env.DATABASE_URL;
  const usePg = (opts.driver ?? (url ? "pg" : "pglite")) === "pg";

  if (usePg) {
    if (!url) throw new Error("DATABASE_URL is required for the postgres driver");
    const pool = new Pool({ connectionString: url, max: 5 });
    const db = drizzleNodePg(pool, { schema }) as unknown as Database;
    return {
      db,
      kind: "pg",
      migrate: async () => {
        await migrateNodePg(db as unknown as NodePgDatabase<typeof schema>, { migrationsFolder: MIGRATIONS_DIR });
      },
      close: async () => {
        await pool.end();
      },
    };
  }

  const dataDir = opts.dataDir ?? process.env.PGLITE_DIR ?? path.resolve(process.cwd(), ".data", "pglite");
  if (dataDir !== "memory://") {
    const fs = await import("node:fs");
    fs.mkdirSync(path.dirname(dataDir), { recursive: true });
  }
  const client = dataDir === "memory://" ? new PGlite() : new PGlite(dataDir);
  await client.waitReady;
  const pgliteDb = drizzlePglite(client, { schema });
  const db = pgliteDb as unknown as Database;
  return {
    db,
    kind: "pglite",
    migrate: async () => {
      await migratePglite(pgliteDb, { migrationsFolder: MIGRATIONS_DIR });
    },
    close: async () => {
      await client.close();
    },
  };
}

declare global {
  // eslint-disable-next-line no-var
  var __twiggyDbPromise: Promise<DbHandle> | undefined;
}

/** Singleton handle for the Next.js server (survives HMR in dev). */
export function getDb(): Promise<DbHandle> {
  if (!globalThis.__twiggyDbPromise) {
    globalThis.__twiggyDbPromise = openDb();
  }
  return globalThis.__twiggyDbPromise;
}

export { schema };
