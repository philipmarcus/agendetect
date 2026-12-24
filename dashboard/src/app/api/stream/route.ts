import { getCloudState, isCloudEngineEnabled } from '@/lib/cloud-engine';
import { createRedisSubscriber } from '@/lib/redis';
import { buildFallbackOverview } from '@/lib/fallback-data';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(request: Request) {
  const encoder = new TextEncoder();

  if (isCloudEngineEnabled()) {
    const stream = new ReadableStream({
      async start(controller) {
        let closed = false;
        let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
        let pollTimer: ReturnType<typeof setInterval> | null = null;
        let polling = false;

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
          if (pollTimer) clearInterval(pollTimer);
          try {
            controller.close();
          } catch {
            // already closed
          }
        };

        request.signal.addEventListener('abort', cleanup);

        const initial = await getCloudState(true);
        const seenEvents = new Set(initial.recent_events.map((e) => e.event_id));
        const seenVerdicts = new Set(
          initial.recent_verdicts.map((v) => `${v.session_id}_${v.ts_ms}`)
        );
        let lastPolicyJson = JSON.stringify(initial.policy);

        safeEnqueue(
          `data: ${JSON.stringify({
            type: 'status',
            payload: {
              connected: true,
              demo_fallback: false,
              mode: 's3_serverless',
              ts: Date.now(),
            },
          })}\n\n`
        );

        heartbeatTimer = setInterval(() => {
          safeEnqueue(`: heartbeat ${Date.now()}\n\n`);
        }, 15_000);

        pollTimer = setInterval(async () => {
          if (closed || polling) return;
          polling = true;
          try {
            const state = await getCloudState(true);
            if (closed) return;

            const newEvents = state.recent_events
              .filter((e) => !seenEvents.has(e.event_id))
              .reverse();
            for (const evt of newEvents) {
              seenEvents.add(evt.event_id);
              safeEnqueue(
                `data: ${JSON.stringify({
                  type: 'request',
                  payload: evt,
                })}\n\n`
              );
            }

            const newVerdicts = state.recent_verdicts
              .filter((v) => !seenVerdicts.has(`${v.session_id}_${v.ts_ms}`))
              .reverse();
            for (const v of newVerdicts) {
              seenVerdicts.add(`${v.session_id}_${v.ts_ms}`);
              safeEnqueue(
                `data: ${JSON.stringify({
                  type: 'verdict',
                  payload: v,
                })}\n\n`
              );
            }

            const nextPolicyJson = JSON.stringify(state.policy);
            if (nextPolicyJson !== lastPolicyJson) {
              lastPolicyJson = nextPolicyJson;
              safeEnqueue(
                `data: ${JSON.stringify({
                  type: 'policy',
                  payload: state.policy,
                })}\n\n`
              );
            }
          } catch {
            // ignore transient S3 poll error
          } finally {
            polling = false;
          }
        }, 2_000);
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
