// A limit on how long the server may stay silent, not on how long its work takes: a long reply that keeps coming is
// never cut off. The clock runs only while the SDK is waiting for the server, never while your code is busy.

export class Silence {
  private readonly controller = new AbortController();
  private timer: ReturnType<typeof setTimeout> | undefined;

  /** `ms` of silence ends the call with `error`. 0 or Infinity waits forever. */
  constructor(
    private readonly ms: number,
    private readonly error: () => Error
  ) {}

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  /** Wait for one answer from the server. */
  async during<T>(answer: Promise<T>): Promise<T> {
    if (this.ms > 0 && Number.isFinite(this.ms))
      this.timer = setTimeout(() => this.controller.abort(this.error()), this.ms);
    try {
      return await answer;
    } finally {
      clearTimeout(this.timer);
    }
  }

  /** The same reply, with the clock restarted for each piece of its body. */
  watch(reply: Response): Response {
    if (!reply.body) return reply;
    const reader = reply.body.getReader();
    const body = new ReadableStream<Uint8Array>(
      {
        pull: async controller => {
          const { value, done } = await this.during(reader.read());
          if (done) controller.close();
          else controller.enqueue(value);
        },
        cancel: reason => reader.cancel(reason)
      },
      { highWaterMark: 0 }
    );
    return new Response(body, { status: reply.status, statusText: reply.statusText, headers: reply.headers });
  }
}
