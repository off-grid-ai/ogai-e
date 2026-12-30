import { EngineStepError, type EngineRanOn } from '@ogai/router';

/** A request this phone can't run, with the reason and everything the router tried. */
export class OgaiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly tried: EngineRanOn['fallback_from'] = [],
    /**
     * For code to branch on. A model that does not look like it fits: 'not_enough_memory' (`force` loads it anyway).
     * A model that did not load: 'out_of_memory', 'model_corrupt', 'engine_outdated',
     * 'load_timed_out'… A request that broke inside the engine, not because of what was asked: 'engine_failed'.
     * A chip that took down the process it was measured in: 'chip_crashed'. A picture or video engine that failed for
     * none of these reasons: its own code.
     */
    readonly code?: string,
    /** The engine's own last lines, when a model did not load. They never quote a prompt or a reply. */
    readonly log?: string
  ) {
    super(message);
    this.name = 'OgaiError';
  }
}

/** An engine's failure on one chip, with the code it gave itself. */
export class EngineSaid extends EngineStepError {
  readonly code?: string;
  constructor(error: unknown) {
    super(error instanceof Error ? error.message : String(error));
    const code = engineCode(error);
    if (code) this.code = code;
  }
}
export const engineCode = (error: unknown): string | undefined => {
  const code = (error as { code?: unknown } | null | undefined)?.code;
  return typeof code === 'string' ? code : undefined;
};

const ENGINE_FAILED = /ggml|abort|tensor|alloc|out of memory|\boom\b/i;
/** Whether the engine itself broke (memory, a chip, its own check), from what it said. */
export const engineFailed = (said: string): boolean => ENGINE_FAILED.test(said);
