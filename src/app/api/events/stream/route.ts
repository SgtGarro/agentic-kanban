import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { subscribeBoardEvents } from "@/server/events/sseBus";
import type { BoardSSEEvent } from "@/types/kanban";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: NextRequest): Promise<Response> {
  const projectIdFilter = req.nextUrl.searchParams.get("projectId");
  const encoder = new TextEncoder();

  let cleanupFn: (() => void) | null = null;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;

      const sendRaw = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          cleanup();
        }
      };

      const sendEvent = (event: BoardSSEEvent) => {
        sendRaw(`id: ${event.id}\ndata: ${JSON.stringify(event)}\n\n`);
      };

      const unsubscribe = subscribeBoardEvents((event) => {
        if (
          projectIdFilter &&
          event.type !== "project:created" &&
          event.projectId &&
          event.projectId !== projectIdFilter
        ) {
          return;
        }
        sendEvent(event);
      });

      const heartbeatInterval = setInterval(() => {
        sendRaw(": ping\n\n");
      }, 15_000);

      const cleanup = () => {
        if (closed) return;
        closed = true;
        clearInterval(heartbeatInterval);
        unsubscribe();
        try {
          controller.close();
        } catch {
          // Stream may already be closed
        }
      };

      cleanupFn = cleanup;
      req.signal.addEventListener("abort", cleanup);

      // Send initial connected handshake event
      sendEvent({
        id: randomUUID(),
        type: "connected",
        projectId: projectIdFilter ?? undefined,
        timestamp: new Date().toISOString(),
      });
    },
    cancel() {
      cleanupFn?.();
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
