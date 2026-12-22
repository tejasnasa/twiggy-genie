import path from "node:path";
import { config } from "dotenv";

// Scripts load .env.local first (developer overrides), then .env; real env vars always win.
config({ path: path.resolve(process.cwd(), ".env.local"), quiet: true });
config({ path: path.resolve(process.cwd(), ".env"), quiet: true });
