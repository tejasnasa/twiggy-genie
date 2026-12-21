import { getDb } from "@/lib/db/client";
import { AppError } from "@/lib/errors";
import { bearerFromRequest, resolveBearerToken } from "./service";
import { requireWebSession } from "./session";

/**
 * Resolve the caller for JSON API routes: accepts either `Authorization: Bearer <token>`
 * (same tokens as /mcp and /api/auth/token) or the web session cookie.
 */
export async function requireApiUser(req: Request): Promise<string> {
  const bearer = bearerFromRequest(req);
  if (bearer) {
    const { db } = await getDb();
    const principal = await resolveBearerToken(db, bearer);
    if (!principal) throw new AppError("UNAUTHENTICATED", "Invalid or expired bearer token", 401);
    return principal.userId;
  }
  const session = await requireWebSession();
  return session.userId;
}
