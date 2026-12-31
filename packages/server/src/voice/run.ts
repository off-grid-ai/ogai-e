// Words into speech. A voice model reads only so much at once and drops the rest, so a long text is spoken in parts and
// joined. The first part is one short sentence: a caller that follows along can play it while the others are made.
import type http from 'node:http';
import type { EngineRanOn, EngineRequest, Lease, RouteStep, Scheduler } from '@ogai/router';
import { engineRanOn, schedulerErrorResponse } from '@ogai/router';
import { askEngine, type LemonadeBody, type LemonadeHost } from '@ogai/router/lemonade';
import { RECIPE_ENGINE, ranHeaders, send } from '../lemonade-run.js';
import { phonemesOf } from './espeak.js';
import { kokoroSymbols, speakKokoro } from './kokoro-onnx.js';
import { voicePasses } from './passes.js';
import { kokoroPhonemes } from './phonemes.js';
import { isOnnxVoice, speakPiper } from './piper.js';
import { isSilent, joinWavs } from './wav.js';

export interface VoiceModel {
  id: string;
  recipe?: string;
  labels?: string[];
  checkpoint?: string;
  checkpoints?: Record<string, string>;
}

interface VoiceHost {
  lemonade: LemonadeHost;
  scheduler: Scheduler;
  espeak: string | undefined;
  /** Loads the model on a chip that is not its own first choice. */
  loadOn(device: string): Promise<boolean>;
  /** The chip an ONNX voice was loaded for, or undefined when it is not in memory. */
  loadedOn(model: string): Promise<string | undefined>;
  /** The engine that holds the model, or an error with status 409 when none does. */
  engineOf(model: string): Promise<LemonadeHost>;
}

interface Spoken {
  audio: Buffer;
  backend: string;
}

interface VoiceRun {
  model: VoiceModel;
  request: EngineRequest;
  steps: RouteStep[];
  /** The caller named the engine or chip, and nothing else may speak. */
  pinned: boolean;
  caller: string;
  before: EngineRanOn['fallback_from'];
  left: AbortSignal;
  headers: Record<string, string>;
}

/**
 * The eSpeak voice for each language Kokoro reads as phonemes, by the first letter of its voices' names. English
 * (a, b) it reads as written. Japanese and Chinese (j, z) need a phonemizer of their own.
 */
const KOKORO_LANGUAGES: Readonly<Record<string, string>> = { e: 'es', f: 'fr', h: 'hi', i: 'it', p: 'pt-br' };
const KOKORO_VOICE = /^[a-z][fm]_[a-z]+$/;

const refuse = (status: number, message: string): Error => Object.assign(new Error(message), { status });

/** The words to speak, when this can speak them in parts. A format it can't join goes to the engine as it is. */
export function wordsToSpeak({ input }: EngineRequest): string | undefined {
  const words = input.input ?? input.text;
  const plain = (input.response_format ?? 'wav') === 'wav' && !input.raw_prompt && !input.stream_format;
  return typeof words === 'string' && plain ? words : undefined;
}

/** What the engine is asked, for one part of the words. */
async function bodyFor(host: VoiceHost, { model, request, left }: VoiceRun, words: string): Promise<LemonadeBody> {
  const input: Record<string, unknown> = { ...request.input };
  delete input.text;
  delete input.type;
  const voice = typeof input.voice === 'string' ? input.voice : '';
  // ExecuTorch turns words into phonemes itself, for every language it has.
  const espeakVoice =
    model.recipe !== 'executorch' && KOKORO_VOICE.test(voice) ? KOKORO_LANGUAGES[voice[0]] : undefined;
  if (espeakVoice && !host.espeak) throw refuse(501, `This build can't read text aloud in the language of ${voice}.`);
  const said = espeakVoice
    ? { input: await phonemesOf(host.espeak!, espeakVoice, words, kokoroPhonemes, left), raw_prompt: true }
    : { input: words };
  return {
    body: JSON.stringify({ ...input, ...said, model: model.id, response_format: 'wav' }),
    contentType: 'application/json'
  };
}

/** One part, spoken. */
async function speak(host: VoiceHost, run: VoiceRun, { device }: RouteStep, words: string): Promise<Spoken> {
  const { model, request, left } = run;
  if (!isOnnxVoice(model)) {
    const reply = await askEngine(host.lemonade, 'tts', model.id, await bodyFor(host, run, words), left);
    return { audio: reply.body, backend: reply.backend };
  }
  const { espeak } = host;
  if (!espeak) throw refuse(501, "This build can't speak with this voice: it has no eSpeak NG.");
  // An earlier request may have left it on another chip. It speaks there, and the reply says so, unless the caller
  // insists on this one.
  let backend = await host.loadedOn(model.id);
  if (!backend || (run.pinned && backend !== device)) {
    if (!(await host.loadOn(device))) throw new Error('This voice could not load.');
    backend = device;
  }
  const engine = await host.engineOf(model.id);
  const speed = Number(request.input.speed) || 1;
  const symbols = await kokoroSymbols(model.checkpoints?.main ?? model.checkpoint ?? '');
  if (!symbols) return { audio: await speakPiper(engine, espeak, model, words, speed, left), backend };
  const { voice = 'af_heart' } = request.input as { voice?: string };
  // Its name picks a file.
  if (!KOKORO_VOICE.test(voice)) throw refuse(400, `Kokoro has no voice called ${voice}.`);
  const text = { espeak, voice, language: KOKORO_LANGUAGES[voice[0]], words, speed };
  return { audio: await speakKokoro(engine, symbols, text, left), backend };
}

export async function answerVoice(
  host: VoiceHost,
  run: VoiceRun,
  words: string,
  res: http.ServerResponse
): Promise<void> {
  const { model, request, left, headers } = run;
  const parts = voicePasses(words);
  if (!parts.length) throw refuse(400, 'There is nothing to speak.');
  const follow = request.stream === true;
  const event = (body: unknown): void => {
    if (!res.headersSent)
      res.writeHead(200, { ...headers, 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
    res.write(`data: ${JSON.stringify(body)}\n\n`);
  };

  const moves = [...run.before];
  let failed: unknown;
  for (const step of run.steps) {
    let lease: Lease;
    try {
      lease = await host.scheduler.acquire({
        steps: [step],
        type: 'tts',
        model: model.id,
        allowFallbacks: false,
        caller: run.caller,
        priority: 'default',
        signal: left
      });
    } catch (error) {
      if (left.aborted) return;
      const busy = schedulerErrorResponse(error);
      if (!busy) throw error;
      return send(res, busy.status, busy.body, { ...headers, ...busy.headers });
    }
    try {
      if (step !== run.steps[0] && !(await host.loadOn(step.device)))
        throw new Error(`It could not load on ${step.device}.`);
      const spoken: Buffer[] = [];
      let backend = '';
      for (const [index, part] of parts.entries()) {
        const reply = await speak(host, run, step, part);
        // Some graphics chips give back a clip with no sound in it, and call that a success.
        if (isSilent(reply.audio)) throw new Error('The voice came back silent.');
        backend = reply.backend;
        const { device } = ranOnFor(host, model, step, backend, [], lease);
        if (run.pinned && device !== 'unknown' && device !== step.device)
          throw refuse(409, `Pinned to ${step.device}, but the engine ran it on ${device}.`);
        spoken.push(reply.audio);
        if (follow) event({ progress: { audio: reply.audio.toString('base64'), index, count: parts.length } });
      }
      const audio = joinWavs(spoken);
      const ranOn = ranOnFor(host, model, step, backend, moves, lease);
      if (follow) {
        event({ audio: audio.toString('base64'), contentType: 'audio/wav', ran_on: ranOn });
        res.end();
      } else {
        res.writeHead(200, { ...headers, ...ranHeaders(ranOn), 'Content-Type': 'audio/wav' });
        res.end(audio);
      }
      return;
    } catch (error) {
      if (left.aborted) return;
      if ((error as { status?: number }).status) throw error;
      failed ??= error;
      moves.push({ runtime: step.runtime, device: step.device, reason: (error as Error).message });
      // Someone is already listening to the first part: another chip would start it again from the top.
      if (res.headersSent) break;
    } finally {
      lease.release();
    }
  }
  const message = failed instanceof Error ? failed.message : 'No chip here can speak it.';
  const body = { error: { message, type: 'server_error' }, fallback_from: moves };
  if (!res.headersSent) return send(res, 502, body, headers);
  event({ ...body, status: 502 });
  res.end();
}

function ranOnFor(
  { lemonade }: VoiceHost,
  { recipe }: VoiceModel,
  step: RouteStep,
  backend: string,
  moves: EngineRanOn['fallback_from'],
  { queued_ms, slot }: Lease
): EngineRanOn {
  const engine = (recipe && RECIPE_ENGINE[recipe]) || step.runtime;
  const planned = { runtime: engine, device: step.device };
  const ran = engineRanOn(planned, backend, undefined, engine, undefined, lemonade.build);
  return { ...ran, fallback_from: [...moves, ...ran.fallback_from], queued_ms, slot };
}
