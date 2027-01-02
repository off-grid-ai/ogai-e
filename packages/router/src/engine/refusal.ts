// What to tell a person when nothing here can do what they asked: what happened, why, and what to do next. The why is
// the reason an engine or the plan gave. When neither gave one, none is made up.
import { backendReasonText, type BackendReason } from '../backend-policy';
import type { EngineDevice, EngineRequest, EngineType } from './contract';
import type { UnavailablePair } from './hosts';
import type { RoutePlan } from './route';

/** NVIDIA's own driver page. Nobody installs a driver but the person. */
export const NVIDIA_DRIVERS_PAGE = 'www.nvidia.com/drivers';

/** Lemonade's words for an NVIDIA driver older than an engine needs. */
const OLD_NVIDIA_DRIVER = /NVIDIA driver (\S+) is too old(?:; (\S+) or newer)?/i;

/** Its words for an NVIDIA card without a driver. */
const NO_NVIDIA_DRIVER = /NVIDIA driver is not installed/i;

/** Lemonade's reason for a backend it refuses, in ours where there is one. Its advice to restart itself is left out. */
export function lemonadeReason({ state, message }: { state?: string; message?: string }): UnavailablePair['reason'] {
  const [, have, need] = OLD_NVIDIA_DRIVER.exec(message ?? '') ?? [];
  if (have && need) return { code: 'driver-too-old', have, need };
  const missing = NO_NVIDIA_DRIVER.test(message ?? '');
  return {
    code: have ? 'driver-too-old' : missing ? 'driver-missing' : `lemonade-${state ?? 'unknown'}`,
    detail: message?.replace(/[;.]\s*restart lemonade\b.*$/i, '') || undefined
  };
}

const KNOWN_REASONS: Readonly<Record<BackendReason['code'], true>> = {
  'needs-pack': true,
  'driver-too-old': true,
  'no-device': true,
  'not-installed': true,
  'failed-this-session': true,
  'probe-failed': true,
  'not-verified': true
};

/** Why an engine can't use a chip, in one line: its own words, else ours, else the bare code. */
export function unavailableText(reason: UnavailablePair['reason']): string {
  if ('detail' in reason && reason.detail) return reason.detail;
  return Object.hasOwn(KNOWN_REASONS, reason.code) ? backendReasonText(reason as BackendReason) : reason.code;
}

const JOBS: Readonly<Record<EngineType, string>> = {
  chat: 'answer this chat',
  embed: 'prepare this for search',
  rerank: 'sort these results',
  label: 'label this text',
  ocr: 'read this page',
  image: 'make this picture',
  video: 'make this video',
  stt: 'turn this speech into text',
  tts: 'say this out loud'
};

const sentence = (text: string): string => (/[.!?]$/.test(text) ? text : `${text}.`);

/** Most useful first: what the person can fix, then what went wrong, then what isn't there. */
function usefulness({ code }: UnavailablePair['reason']): number {
  const order = ['driver-too-old', 'driver-missing', 'needs-pack', 'failed-this-session', 'probe-failed'];
  const at = order.indexOf(code);
  if (at >= 0) return at;
  return code === 'no-device' ? order.length + 1 : order.length;
}

const mostUseful = (pairs: readonly UnavailablePair[]): UnavailablePair | undefined =>
  [...pairs].sort((a, b) => usefulness(a.reason) - usefulness(b.reason))[0];

/** The step that fixes a reason, where the person can take one. */
function fixFor({ device, reason }: UnavailablePair): string | undefined {
  if (reason.code === 'needs-pack') return 'Get it, then try again.';
  if (reason.code !== 'driver-too-old' && reason.code !== 'driver-missing') return undefined;
  return device === 'cuda'
    ? `Get the driver at ${NVIDIA_DRIVERS_PAGE}, then restart your computer.`
    : 'Update the driver, then restart your computer.';
}

/** Why this chip can't be used and how to fix it, or undefined when no engine said. */
export function whyNotOn(device: EngineDevice, unavailable: readonly UnavailablePair[]): string | undefined {
  const pair = mostUseful(unavailable.filter(one => one.device === device));
  return pair && [sentence(unavailableText(pair.reason)), fixFor(pair)].filter(Boolean).join(' ');
}

/** The answer to a request that no engine here can take. */
export function cannotRun(
  { type, engine, device }: Pick<EngineRequest, 'type' | 'engine' | 'device'>,
  { rejected }: Pick<RoutePlan, 'rejected'>,
  unavailable: readonly UnavailablePair[]
): string {
  const what = [`This computer can't ${JOBS[type]}`, engine && `with ${engine}`, device && `on ${device}`];
  const cannot = `${what.filter(Boolean).join(' ')}.`;
  if (rejected.some(({ code }) => code === 'model-type'))
    return `This model can't ${JOBS[type]}. Pick another model, then try again.`;
  // A request that names an engine hears only what that engine said.
  const asked = (runtime?: string): boolean => !engine || runtime === engine;
  if (rejected.some(({ code, runtime }) => code === 'too-big' && asked(runtime)))
    return `${cannot} The model needs more memory than there is. Pick a smaller one, then try again.`;
  const pair = mostUseful(
    unavailable.filter(
      one =>
        one.types.includes(type) &&
        asked(one.runtime) &&
        (device ? one.device === device : engine || one.reason.code !== 'no-device')
    )
  );
  const why = pair && sentence(unavailableText(pair.reason));
  const pinned = (engine && 'engine') ?? (device && 'chip');
  const next =
    (pair && fixFor(pair)) ??
    (pinned ? `Ask for another ${pinned}, or none, then try again.` : 'Pick another model, then try again.');
  return [cannot, why, next].filter(Boolean).join(' ');
}
