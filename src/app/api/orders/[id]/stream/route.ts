import { getDb } from "@/lib/db/client";
import { requireApiUser } from "@/lib/auth/http";
import { trackOrder } from "@/lib/commerce/orders";
import { errorResponse } from "@/lib/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const POLL_MS = 1500;
const HEARTBEAT_MS = 15000;
const MAX_STREAM_MS = 180_000;

/** Server-Sent Events stream of order status updates, scoped to the order owner. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  let userId: string;
  let initial: Awaited<ReturnType<typeof trackOrder>>;
  try {
    userId = await requireApiUser(req);
    const { id } = await params;
    const { db } = await getDb();
    initial = await trackOrder(db, userId, id);
  } catch (err) {
    return errorResponse(err);
  }
  const { id } = await params;

  const encoder = new TextEncoder();
  let pollTimer: ReturnType<typeof setInterval> | undefined;
  let heartbeatTimer: ReturnType<typeof setInterval> | undefined;
  let maxTimer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const close = () => {
        if (closed) return;
        closed = true;
        if (pollTimer) clearInterval(pollTimer);
        if (heartbeatTimer) clearInterval(heartbeatTimer);
        if (maxTimer) clearTimeout(maxTimer);
        try {
          controller.close();
        } catch {
          // already closed
        }
      };
      const send = (event: string, data: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${data}\n\n`));
        } catch {
          close();
        }
      };

      let lastSerialized = JSON.stringify(initial);
      send("order", lastSerialized);
      if (initial.status === "DELIVERED" || initial.status === "CANCELLED") {
        send("done", JSON.stringify({ status: initial.status }));
        close();
        return;
      }

      req.signal.addEventListener("abort", close);

      pollTimer = setInterval(async () => {
        if (closed) return;
        try {
          const { db } = await getDb();
          const fresh = await trackOrder(db, userId, id);
          const serialized = JSON.stringify(fresh);
          if (serialized !== lastSerialized) {
            lastSerialized = serialized;
            send("order", serialized);
          }
          if (fresh.status === "DELIVERED" || fresh.status === "CANCELLED") {
            send("done", JSON.stringify({ status: fresh.status }));
            close();
          }
        } catch {
          close();
        }
      }, POLL_MS);

      heartbeatTimer = setInterval(() => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`: ping\n\n`));
        } catch {
          close();
        }
      }, HEARTBEAT_MS);

      maxTimer = setTimeout(close, MAX_STREAM_MS);
    },
    cancel() {
      closed = true;
      if (pollTimer) clearInterval(pollTimer);
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      if (maxTimer) clearTimeout(maxTimer);
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
