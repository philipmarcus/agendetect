import { createRedisSubscriber } from '@/lib/redis';
import { buildFallbackOverview } from '@/lib/fallback-data';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(request: Request) {
  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    async start(controller) {
      let closed = false;
      const sub = createRedisSubscriber();
      let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
      let fallbackTimer: ReturnType<typeof setInterval> | null = null;

      const safeEnqueue = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          closed = true;
        }
      };

      const cleanup = () => {
        if (closed) return;
        closed = true;
        if (heartbeatTimer) clearInterval(heartbeatTimer);
        if (fallbackTimer) clearInterval(fallbackTimer);
        sub.unsubscribe('ag:live').catch(() => {});
        sub.quit().catch(() => {
          sub.disconnect();
        });
        try {
          controller.close();
        } catch {
          // already closed
        }
      };

      request.signal.addEventListener('abort', cleanup);

      heartbeatTimer = setInterval(() => {
        safeEnqueue(`: heartbeat ${Date.now()}\n\n`);
      }, 15_000);

      try {
        await sub.connect();
        await sub.subscribe('ag:live');

        safeEnqueue(
          `data: ${JSON.stringify({
            type: 'status',
            payload: { connected: true, demo_fallback: false, ts: Date.now() },
          })}\n\n`
        );

        sub.on('message', (channel, message) => {
          if (channel !== 'ag:live' || closed) return;
          safeEnqueue(`data: ${message}\n\n`);
        });

        sub.on('end', () => {
          if (!closed) {
            safeEnqueue(
              `data: ${JSON.stringify({
                type: 'status',
                payload: { connected: false, demo_fallback: true, ts: Date.now() },
              })}\n\n`
            );
          }
        });
      } catch {
        // Redis unavailable -> emit gentle synthetic demo events marked demo_fallback: true
        sub.disconnect();
        const fallback = buildFallbackOverview();
        let idx = 0;

        safeEnqueue(
          `data: ${JSON.stringify({
            type: 'status',
            payload: { connected: true, demo_fallback: true, ts: Date.now() },
          })}\n\n`
        );

        fallbackTimer = setInterval(() => {
          if (closed) return;
          const template = fallback.recent_events[idx % fallback.recent_events.length];
          idx += 1;
          const synthetic = {
            ...template,
            event_id: `evt_sim_${Date.now()}_${idx}`,
            ts_ms: Date.now(),
            edge_latency_us: Math.max(290, template.edge_latency_us + ((idx % 5) - 2) * 28),
          };
          safeEnqueue(
            `data: ${JSON.stringify({
              type: 'request',
              demo_fallback: true,
              payload: synthetic,
            })}\n\n`
          );
        }, 3500);
      }
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}
