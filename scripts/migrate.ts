import "dotenv/config";
import { openDb } from "../src/lib/db/client";

const handle = await openDb();
console.log(`[migrate] driver=${handle.kind} applying migrations from ./drizzle`);
await handle.migrate();
console.log("[migrate] done");
await handle.close();
