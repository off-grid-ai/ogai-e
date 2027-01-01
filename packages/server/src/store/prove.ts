// A new engine folder answers once, for real, before an app moves to it.
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readEngineFolder } from '../lemonade.js';
import { serve } from '../server.js';

interface Embedded {
  data?: { embedding?: number[] }[];
  ran_on?: { device: string };
  error?: { message?: string };
}

/** Has the search model that comes in an engine folder embed a word, in a place of its own so nothing of the person's
 *  is touched. The chip it ran on, or undefined when the folder carries no such model. */
async function askFolder(engineDir: string): Promise<string | undefined> {
  const model = readEngineFolder(engineDir).models.find(({ kind }) => kind === 'embedding');
  if (!model) return undefined;
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ogai-e-engine-check-'));
  try {
    const apiKey = randomBytes(24).toString('hex');
    const server = await serve({ engineDir, home, port: 0, apiKey, vllm: 'off', log: () => {} });
    try {
      const response = await fetch(`${server.url}/v1/run`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({ type: 'embed', model: model.id, input: { input: ['hello'] } })
      });
      const reply = (await response.json()) as Embedded;
      if (!response.ok) throw new Error(reply.error?.message ?? `it answered HTTP ${response.status}`);
      if (!reply.data?.[0]?.embedding?.some(value => value !== 0 && Number.isFinite(value)))
        throw new Error('it gave an empty answer');
      return reply.ran_on?.device;
    } finally {
      await server.stop();
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

/** Throws when the engines in `engineDir` can't answer here, or only on the processor where those in `current` use the
 *  graphics card: a graphics engine that does not start is gone round, so the answer alone would hide it. */
export async function proveEngine(engineDir: string, current: string | null): Promise<void> {
  if ((await askFolder(engineDir)) !== 'cpu' || !current) return;
  const now = await askFolder(current);
  if (now && now !== 'cpu') throw new Error(`it ran on the processor, where the engine in use runs on ${now}`);
}
