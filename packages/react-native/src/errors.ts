import type { EngineRanOn } from '@ogai/router';

/** A request this phone can't run, with the reason and everything the router tried. */
export class OgaiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly tried: EngineRanOn['fallback_from'] = [],
    /** Why a model did not load, for code to branch on: 'out_of_memory', 'model_corrupt', 'engine_outdated'… */
    readonly code?: string,
    /** The engine's own last lines, when a model did not load. They never quote a prompt or a reply. */
    readonly log?: string
  ) {
    super(message);
    this.name = 'OgaiError';
  }
}
