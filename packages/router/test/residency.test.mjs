// Model residency policy: which resident models stay loaded, and which one goes first when the
// next model does not fit. One policy for every platform (desktop and mobile), so these cases are
// the contract both apps run on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import pkg from '../dist/index.js';
const {
  runsAloneFits,
  RUNS_ALONE_MARGIN_MB,
  planEviction,
  selectEvictionVictim,
  liveBudgetMB,
  SIDECAR_TYPES,
  fitsWithoutEviction,
  hasDirtyPressure,
  admissionBudgetMB,
  dirtyHeadroomMB,
  exceedsDirtyCeiling,
  memoryWarningVictims,
  freesIdleSpeechForGeneration
} = pkg;

const R = (key, type, sizeMB, lastUsedAt = 0, extra = {}) => ({ key, type, sizeMB, lastUsedAt, ...extra });
const keys = plan => plan.evict.map(r => r.key);

test('fits: residents stay loaded beside the incoming model while all of them fit', () => {
  const plan = planEviction([R('text', 'text', 5000), R('tts', 'tts', 330)], R('image', 'image', 4500), 10000);
  assert.deepEqual(keys(plan), []);
  assert.equal(plan.fits, true);
  assert.equal(plan.freedMB, 0);
});

test('fits: exactly at the budget still fits', () => {
  const plan = planEviction([R('text', 'text', 5500)], R('image', 'image', 4500), 10000);
  assert.deepEqual(keys(plan), []);
  assert.equal(plan.fits, true);
});

test('fits: an incoming model that is already resident costs nothing more', () => {
  const plan = planEviction([R('text', 'text', 5000), R('image', 'image', 4500)], R('text', 'text', 5000), 9500);
  assert.deepEqual(keys(plan), []);
  assert.equal(plan.fits, true);
});

test('eviction order: lowest priority goes first, one at a time, only as many as needed', () => {
  const current = [R('text', 'text', 5000, 1), R('whisper', 'whisper', 500, 9), R('grounding', 'grounding', 2000, 9)];
  // 7500 used + 3000 incoming = 10500 against 10000: freeing the 500 MB sidecar is enough.
  const plan = planEviction(current, R('image', 'image', 3000), 10000);
  assert.deepEqual(keys(plan), ['whisper']);
  assert.equal(plan.fits, true);
  assert.equal(plan.freedMB, 500);
});

test('eviction order: sidecars, then task specialists, then image, and text last', () => {
  const current = [
    R('text', 'text', 1000, 1),
    R('image', 'image', 1000, 1),
    R('decision', 'decision', 1000, 1),
    R('embedding', 'embedding', 1000, 9),
    R('classifier', 'classifier', 100, 9)
  ];
  const plan = planEviction(current, R('big', 'text', 10000), 10000);
  assert.deepEqual(keys(plan), ['classifier', 'embedding', 'decision', 'image', 'text']);
  assert.equal(plan.fits, true);
});

test('eviction order: within one priority, least recently used goes first', () => {
  const current = [R('tts', 'tts', 500, 300), R('whisper', 'whisper', 500, 100), R('embedding', 'embedding', 500, 200)];
  const plan = planEviction(current, R('text', 'text', 1000), 1600);
  assert.deepEqual(keys(plan), ['whisper', 'embedding']);
});

test('sidecar rule: an incoming sidecar reclaims only from other sidecars, never a generation model', () => {
  const current = [R('text', 'text', 5000, 1), R('tts', 'tts', 300, 1)];
  const plan = planEviction(current, R('whisper', 'whisper', 800), 5500);
  assert.deepEqual(keys(plan), ['tts']);
  assert.equal(plan.fits, false); // the text model stays; the caller does not load the sidecar
});

test('sidecar rule: the sidecar set is speech, TTS and embedding', () => {
  assert.deepEqual([...SIDECAR_TYPES].sort(), ['embedding', 'tts', 'whisper']);
});

test('pinned residents are never evicted, even when nothing else fits', () => {
  const current = [
    R('text', 'text', 5000, 1, { pinned: true }),
    R('classifier', 'classifier', 100, 1, { pinned: true })
  ];
  const plan = planEviction(current, R('image', 'image', 4500), 6000);
  assert.deepEqual(keys(plan), []);
  assert.equal(plan.fits, false);
});

test('the incoming model is never evicted to make room for itself', () => {
  // The incoming image is already resident and is the lowest-priority, least-recently-used entry.
  const current = [R('image', 'image', 4500, 1), R('text', 'text', 5000, 9, { pinned: true })];
  const plan = planEviction(current, R('image', 'image', 4500), 4000);
  assert.deepEqual(keys(plan), []);
  assert.equal(plan.fits, false);
});

test('single model: evicts every evictable resident, but not pinned ones', () => {
  const current = [
    R('text', 'text', 1000),
    R('tts', 'tts', 300),
    R('classifier', 'classifier', 100, 0, { pinned: true })
  ];
  const plan = planEviction(current, R('image', 'image', 500), 100000, { singleModel: true });
  assert.deepEqual(keys(plan).sort(), ['text', 'tts']);
  assert.equal(plan.fits, true);
});

test('nothing evictable left: reports that the model does not fit', () => {
  const plan = planEviction([], R('text', 'text', 12000), 8000);
  assert.deepEqual(keys(plan), []);
  assert.equal(plan.fits, false);
});

test('selectEvictionVictim skips residents already chosen', () => {
  const current = [R('tts', 'tts', 300, 1), R('text', 'text', 5000, 1)];
  const victim = selectEvictionVictim(current, R('image', 'image', 1000), r => r.key === 'tts');
  assert.equal(victim?.key, 'text');
  assert.equal(
    selectEvictionVictim(current, R('image', 'image', 1000), () => true),
    undefined
  );
});

test('liveBudgetMB: what residents hold plus what is still free, less the headroom', () => {
  assert.equal(liveBudgetMB({ residentMB: 7000, availableMB: 3000, headroomMB: 3300 }), 6700);
  assert.equal(liveBudgetMB({ residentMB: 0, availableMB: 20000, headroomMB: 3000 }), 17000);
});

test('liveBudgetMB: never negative when memory is already short', () => {
  assert.equal(liveBudgetMB({ residentMB: 0, availableMB: 1000, headroomMB: 3000 }), 0);
});

test('liveBudgetMB drives the plan: a busy machine evicts what an idle one keeps', () => {
  const current = [R('text', 'text', 7000, 1)];
  const incoming = R('image', 'image', 5500);
  const idle = liveBudgetMB({ residentMB: 7000, availableMB: 20000, headroomMB: 3300 });
  const busy = liveBudgetMB({ residentMB: 7000, availableMB: 3000, headroomMB: 3300 });
  assert.deepEqual(keys(planEviction(current, incoming, idle)), []);
  assert.deepEqual(keys(planEviction(current, incoming, busy)), ['text']);
});

test('fitsWithoutEviction: true only when the model fits beside every resident', () => {
  const current = [R('text', 'text', 5000), R('tts', 'tts', 300)];
  assert.equal(fitsWithoutEviction(current, R('whisper', 'whisper', 700), 6000), true);
  assert.equal(fitsWithoutEviction(current, R('whisper', 'whisper', 701), 6000), false);
  assert.equal(fitsWithoutEviction(current, R('text', 'text', 5000), 1), true); // already resident
});

test('dirty memory: pressure comes from the incoming model or any resident', () => {
  assert.equal(hasDirtyPressure([R('text', 'text', 5000)], R('tts', 'tts', 300)), false);
  assert.equal(hasDirtyPressure([R('text', 'text', 5000)], R('image', 'image', 2000, 0, { dirtyMemory: true })), true);
  assert.equal(hasDirtyPressure([R('image', 'image', 2000, 0, { dirtyMemory: true })], R('tts', 'tts', 300)), true);
});

test('admissionBudgetMB: pageable loads use the physical cap, floored', () => {
  const base = { physicalCapMB: 7000, floorMB: 1024, residentMB: 3000, availableMB: 500, headroomMB: 1024 };
  assert.equal(admissionBudgetMB({ ...base, dirtyPressure: false }), 7000);
  assert.equal(admissionBudgetMB({ ...base, physicalCapMB: 600, dirtyPressure: false }), 1024);
});

test('admissionBudgetMB: dirty loads are also bounded by live memory, with no floor', () => {
  const base = { physicalCapMB: 7000, floorMB: 1024, dirtyPressure: true, headroomMB: 1024 };
  assert.equal(admissionBudgetMB({ ...base, residentMB: 3000, availableMB: 500 }), 2476);
  assert.equal(admissionBudgetMB({ ...base, residentMB: 0, availableMB: 500 }), 0);
  assert.equal(admissionBudgetMB({ ...base, residentMB: 3000, availableMB: 9000 }), 7000);
});

test('dirtyHeadroomMB: a large Android phone keeps less live memory back; iOS keeps the full margin', () => {
  assert.equal(dirtyHeadroomMB(11297, 'balanced', 'android'), 512); // OnePlus Nord 5, 12 GB
  assert.equal(dirtyHeadroomMB(7600, 'balanced', 'android'), 1024); // 8 GB
  assert.equal(dirtyHeadroomMB(7600, 'conservative', 'android'), 1024);
  assert.equal(dirtyHeadroomMB(11297, 'aggressive', 'android'), 384);
  assert.equal(dirtyHeadroomMB(7600, 'aggressive', 'android'), 512);
  assert.equal(dirtyHeadroomMB(12 * 1024, 'balanced', 'ios'), 1024);
  assert.equal(dirtyHeadroomMB(12 * 1024, 'aggressive', 'ios'), 512);
  // The 2.8 GB clip the Nord refused with 3,856 MB available now fits.
  const budget = admissionBudgetMB({
    physicalCapMB: 7900,
    floorMB: 1024,
    dirtyPressure: true,
    residentMB: 0,
    availableMB: 3856,
    headroomMB: dirtyHeadroomMB(11297, 'balanced', 'android')
  });
  assert.ok(budget >= 2838);
});

test('exceedsDirtyCeiling: dirty incoming plus the dirty residents that stay', () => {
  const current = [R('image-a', 'image', 3000, 0, { dirtyMemory: true }), R('text', 'text', 5000)];
  const incoming = R('image-b', 'image', 2500, 0, { dirtyMemory: true });
  const keep = { evict: [], fits: true, freedMB: 0 };
  const evictA = { evict: [current[0]], fits: true, freedMB: 3000 };
  assert.equal(exceedsDirtyCeiling(current, incoming, keep, 5000), true);
  assert.equal(exceedsDirtyCeiling(current, incoming, evictA, 5000), false);
  assert.equal(exceedsDirtyCeiling(current, R('text2', 'text', 9000), keep, 1000), false); // pageable
  // A reload of the same model replaces its own entry and is counted once.
  assert.equal(exceedsDirtyCeiling(current, R('image-a', 'image', 3000, 0, { dirtyMemory: true }), keep, 3000), false);
});

test('memoryWarningVictims: idle sidecars only, never generation or pinned models', () => {
  const current = [
    R('text', 'text', 5000),
    R('tts', 'tts', 300),
    R('whisper', 'whisper', 500, 0, { pinned: true }),
    R('embedding', 'embedding', 100),
    R('classifier', 'classifier', 100)
  ];
  assert.deepEqual(
    memoryWarningVictims(current).map(r => r.key),
    ['tts', 'embedding']
  );
});

test('freesIdleSpeechForGeneration: only on devices with 6 GB or less', () => {
  assert.equal(freesIdleSpeechForGeneration(4 * 1024), true);
  assert.equal(freesIdleSpeechForGeneration(6 * 1024), true);
  assert.equal(freesIdleSpeechForGeneration(8 * 1024), false);
});

test('swapping the text model for a different one charges the new model in full', () => {
  // 3 GB model A loaded; 30 GB model B wanted on an 8.6 GB budget: B alone does not fit.
  const loaded = [R('text', 'text', 3072, 0, { modelId: 'A' })];
  const swap = planEviction(loaded, R('text', 'text', 30720, 0, { modelId: 'B' }), 8602);
  assert.equal(swap.fits, false);
  // A smaller B fits once A's memory comes back.
  const small = planEviction(loaded, R('text', 'text', 6000, 0, { modelId: 'B' }), 8602);
  assert.equal(small.fits, true);
  // The same model again costs nothing.
  const same = planEviction(loaded, R('text', 'text', 3072, 0, { modelId: 'A' }), 3500);
  assert.equal(same.fits, true);
});

test('a model that runs alone fits on headroom measured after the unload, with its margin kept', () => {
  // iPhone 17 Pro Max, 27 Dec 2026, Wan 2.2 Turbo (estimate 4963 MB, worst measured rise 4843 MB).
  // Nothing else loaded, 5234 MB of headroom: the clip ran with about 390 MB to spare.
  assert.equal(runsAloneFits(5234, 4963), true);
  // Chat model unloaded, 5147 MB and 5097 MB: both clips ran (peaks 5647 and 5606 MB of a 6144 MB limit).
  assert.equal(runsAloneFits(5147, 4963), true);
  assert.equal(runsAloneFits(5097, 4963), true);
  // Chat model unloaded with a larger app footprint, 5046 MB: fits (worst rise leaves 203 MB).
  assert.equal(runsAloneFits(5046, 4963), true);
  // Below the worst measured rise plus 184 MB, a clip could be killed: refused.
  assert.equal(runsAloneFits(5020, 4963), false);
  // A big model that stays loaded leaves about 3000 MB: refused.
  assert.equal(runsAloneFits(3000, 4963), false);
  assert.equal(RUNS_ALONE_MARGIN_MB, 64);
});
