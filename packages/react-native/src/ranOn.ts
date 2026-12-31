import type { EngineRanOn } from '@ogai/router';
import type { Loaded } from './engine';

/** Where a run ran, for its result. `share` is how much of the work the processor did, when that was measured. */
export const ranOn = (loaded: Loaded, share: number | undefined): EngineRanOn => ({
  ...loaded.ranOn,
  ...(share !== undefined ? { processor_share: share } : {})
});
