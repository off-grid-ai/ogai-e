#!/usr/bin/env node
// Load test for an OGAI-E server: throughput and p95 at 1, 8, 32 and 64 requests at once, mixed modalities.
// Usage: node benchmarks/load/many-at-once.mjs [--url http://127.0.0.1:17878] [--levels 1,8,32,64]
//        [--mix chat,embed,image,tts] [--per-level 4] [--chat-model lfm3] [--embed-model ...] [--out results.json]
//        [--retry 1]  (wait Retry-After on a 429 or 503 and send again, like a real client; time counts in full)
//        [--api openai] [--max-tokens 128]  (chat only, through /v1/chat/completions: the same request to OGAI-E,
//        Ollama, LM Studio or vLLM, so their numbers compare one to one; tokens come from each reply's usage)
// Each level sends levels × per-level requests (at least 16), keeping exactly `level` in flight. Every reply's
// ran_on (queued_ms, slot, device, fallback_from) is kept, so the numbers say where the time went.
import { writeFileSync } from 'node:fs';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((pairs, arg, i, all) => (arg.startsWith('--') ? [...pairs, [arg.slice(2), all[i + 1]]] : pairs), [])
);
const url = (args.url ?? 'http://127.0.0.1:17878').replace(/\/$/, '');
const levels = (args.levels ?? '1,8,32,64').split(',').map(Number);
const mix = (args.mix ?? 'chat,embed,image,tts').split(',');
const perLevel = Number(args['per-level'] ?? 4);
const retry = args.retry === '1';
const openai = args.api === 'openai';
const maxTokens = Number(args['max-tokens'] ?? 64);
const question = i => `Write one sentence about the number ${i}.`;

const bodies = {
  chat: i => ({
    type: 'chat',
    model: args['chat-model'] ?? 'lfm3',
    input: { messages: [{ role: 'user', content: question(i) }] },
    params: { max_tokens: maxTokens }
  }),
  embed: i => ({ type: 'embed', model: args['embed-model'] ?? 'minilm', input: { input: [`document ${i}`, `another text ${i}`] } }),
  image: i => ({ type: 'image', model: args['image-model'] ?? 'sd-turbo', input: { prompt: `a small red boat, ${i}`, size: '512x512', steps: 4, seed: i } }),
  tts: i => ({ type: 'tts', model: args['tts-model'] ?? 'kokoro', input: { input: `Request number ${i} is done.` } })
};

const pct = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)] : null);

/** One request; with --retry, a refused one waits Retry-After and goes again, and its time includes the waits. */
async function one(kind, i) {
  const start = performance.now();
  let retries = 0;
  for (;;) {
    const r = await attempt(kind, i, start);
    if (!retry || (r.status !== 429 && r.status !== 503) || retries >= 50) return { ...r, retries };
    retries += 1;
    await new Promise(resolve => setTimeout(resolve, Number(r.retryAfter ?? 1) * 1000));
  }
}

async function attempt(kind, i, start) {
  try {
    const res = openai
      ? await fetch(`${url}/v1/chat/completions`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            model: args['chat-model'] ?? 'lfm3',
            messages: [{ role: 'user', content: question(i) }],
            max_tokens: maxTokens,
            stream: false
          })
        })
      : await fetch(`${url}/v1/run`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(bodies[kind](i))
        });
    const type = res.headers.get('content-type') ?? '';
    const body = type.includes('json') ? await res.json().catch(() => ({})) : (await res.arrayBuffer(), {});
    const ranOn = body.ran_on ?? {};
    return {
      kind,
      status: res.status,
      ms: performance.now() - start,
      queued_ms: Number(res.headers.get('x-ogai-queued-ms') ?? ranOn.queued_ms ?? NaN),
      device: ranOn.device ?? res.headers.get('x-ogai-ran-device') ?? null,
      moved: (ranOn.fallback_from ?? []).length || (res.headers.get('x-ogai-fallback-from') ? 1 : 0),
      retryAfter: res.headers.get('retry-after'),
      tokens: Number(body.usage?.completion_tokens ?? NaN)
    };
  } catch (error) {
    return { kind, status: 0, ms: performance.now() - start, error: String(error) };
  }
}

async function level(n) {
  const total = Math.max(16, n * perLevel);
  const results = [];
  let next = 0;
  const start = performance.now();
  await Promise.all(
    Array.from({ length: n }, async () => {
      while (next < total) {
        const i = next++;
        results.push(await one(mix[i % mix.length], i));
      }
    })
  );
  const wall = (performance.now() - start) / 1000;
  const ok = results.filter(r => r.status === 200);
  const byKind = Object.fromEntries(
    mix.map(kind => {
      const rows = ok.filter(r => r.kind === kind).map(r => r.ms).sort((a, b) => a - b);
      return [kind, { n: rows.length, p50_ms: Math.round(pct(rows, 50) ?? 0), p95_ms: Math.round(pct(rows, 95) ?? 0) }];
    })
  );
  const all = ok.map(r => r.ms).sort((a, b) => a - b);
  const queued = ok.map(r => r.queued_ms).filter(Number.isFinite).sort((a, b) => a - b);
  const statuses = results.reduce((m, r) => ({ ...m, [r.status]: (m[r.status] ?? 0) + 1 }), {});
  const retries = results.reduce((n, r) => n + (r.retries ?? 0), 0);
  return {
    concurrency: n,
    requests: total,
    seconds: Number(wall.toFixed(2)),
    throughput_rps: Number((ok.length / wall).toFixed(2)),
    tokens_per_s: Number((ok.reduce((n, r) => n + (Number.isFinite(r.tokens) ? r.tokens : 0), 0) / wall).toFixed(1)),
    p50_ms: Math.round(pct(all, 50) ?? 0),
    p95_ms: Math.round(pct(all, 95) ?? 0),
    queued_p95_ms: queued.length ? Math.round(pct(queued, 95)) : null,
    moved: ok.filter(r => r.moved > 0).length,
    statuses,
    retries,
    byKind,
    devices: ok.reduce((m, r) => ({ ...m, [`${r.kind}:${r.device}`]: (m[`${r.kind}:${r.device}`] ?? 0) + 1 }), {})
  };
}

const report = { url, mix, at: new Date().toISOString(), levels: [] };
for (const n of levels) {
  const row = await level(n);
  report.levels.push(row);
  console.log(JSON.stringify(row));
}
if (args.out) writeFileSync(args.out, JSON.stringify(report, null, 2));
