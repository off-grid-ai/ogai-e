// A picture made larger by an upscaler model (Real-ESRGAN and its kin), on the picture engine's own command.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { readPicture, type EngineDevice, type EngineRanOn, type RouteStep, type Scheduler } from '@ogai/router';
import { RECIPE_ENGINE } from '../lemonade-run.js';
import { chipsFor, engineBin, engineEnv, type EngineFolder } from '../lemonade.js';

const run = promisify(execFile);
const runtime = RECIPE_ENGINE['sd-cpp'];

export interface Upscaled {
  b64_json: string;
  mime_type: 'image/png';
  ran_on: Pick<EngineRanOn, 'runtime' | 'device' | 'fallback_from'>;
}

const wrong = (message: string): Error => Object.assign(new Error(message), { status: 400 });

/** `input.image` is the picture, as base64; `input.model` is the upscaler's file on this computer. */
export async function upscale(
  folder: EngineFolder,
  scheduler: Scheduler,
  input: Record<string, unknown>,
  caller: string,
  signal: AbortSignal
): Promise<Upscaled> {
  const picture = readPicture(input.image);
  if (!picture.ok) throw wrong(picture.error);
  const model = input.model;
  if (typeof model !== 'string' || !path.isAbsolute(model) || !fs.existsSync(model))
    throw wrong('"model" is the whole path of an upscaler file on this computer.');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ogai-upscale-'));
  const from = path.join(dir, 'from.png');
  const to = path.join(dir, 'to.png');
  const moves: EngineRanOn['fallback_from'] = [];
  try {
    fs.writeFileSync(from, Buffer.from(picture.value, 'base64'));
    for (const chip of chipsFor(folder, 'sd')) {
      const device = chip as EngineDevice;
      const server = engineBin(folder, 'sd', chip);
      const program = path.join(path.dirname(server), path.basename(server).replace('sd-server', 'sd-cli'));
      if (!fs.existsSync(program)) continue;
      const lease = await scheduler.acquire({
        steps: [{ runtime, device } as RouteStep],
        type: 'image',
        model: path.basename(model),
        allowFallbacks: false,
        caller,
        priority: 'default',
        signal
      });
      try {
        const env = engineEnv(folder);
        // Its own libraries first: another chip's build of the same ones finds no device.
        if (process.platform === 'linux') env.LD_LIBRARY_PATH = `${path.dirname(program)}:${env.LD_LIBRARY_PATH}`;
        const { stdout, stderr } = await run(
          program,
          ['-M', 'upscale', '--upscale-model', model, '-i', from, '-o', to],
          {
            env,
            signal,
            windowsHide: true,
            maxBuffer: 2 ** 26
          }
        );
        // With an upscaler it can't read, the engine saves the picture as it was and reports success.
        const failed = /\[E\] (.+?)(?: ---.*)?$/m.exec(`${stdout}\n${stderr}`)?.[1];
        if (failed) throw new Error(failed);
        const b64_json = fs.readFileSync(to).toString('base64');
        return { b64_json, mime_type: 'image/png', ran_on: { runtime, device, fallback_from: moves } };
      } catch (error) {
        signal.throwIfAborted();
        moves.push({ runtime, device, reason: (error as Error).message.trim().split('\n').at(-1) ?? 'It failed.' });
      } finally {
        lease.release();
      }
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  throw Object.assign(new Error('No chip here could upscale it.'), {
    status: 502,
    body: { error: { message: moves.at(-1)?.reason ?? 'The picture engine is not installed.' }, fallback_from: moves }
  });
}
