// Server-sent events for work that takes a while: what it is doing now, then its result. A line goes out every few
// seconds even when nothing happened, so no client or proxy in between takes a long load for a dead server.
import type http from 'node:http';

const HEARTBEAT_MS = 15_000;

/** Start a reply that is a stream of events. */
export function openEvents(
  res: http.ServerResponse,
  headers: Record<string, string>
): { send: (event: object) => void; end: () => void } {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', ...headers });
  res.write(': working\n\n');
  const heartbeat = setInterval(() => res.write(': working\n\n'), HEARTBEAT_MS);
  return {
    send: event => {
      res.write(`data: ${JSON.stringify(event)}\n\n`);
    },
    end: () => {
      clearInterval(heartbeat);
      res.end('data: [DONE]\n\n');
    }
  };
}

/** Run `work` and stream what it reports. Its result, or its error, is the last event. */
export async function streamWork(
  res: http.ServerResponse,
  headers: Record<string, string>,
  work: (send: (event: object) => void) => Promise<object>
): Promise<void> {
  const events = openEvents(res, headers);
  try {
    events.send(await work(events.send));
  } catch (error) {
    events.send(errorBody(error as WorkError));
  } finally {
    events.end();
  }
}

export type WorkError = Error & { status?: number; body?: unknown };

/** The error as the API says it: its own body when it has one. */
export function errorBody({ status, body, message }: WorkError): object {
  const said = body as { error?: unknown } | undefined;
  if (said?.error && typeof said.error === 'object') return { status, ...said };
  return { status, error: { message, type: status && status < 500 ? 'invalid_request_error' : 'server_error' } };
}
