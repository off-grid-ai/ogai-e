import { BuildInfo } from '@ogai/llama.rn';

/** An engine pack's build, once this launch runs one. BuildInfo only knows the bundled engine's. */
let packBuild: number | null = null;

export function setPackBuild(build: number | null): void {
  packBuild = build;
}

/** The llama.cpp build this app runs, or undefined when the engine does not say. A new model can need a newer one. */
export function llamaBuild(): number | undefined {
  if (packBuild) return packBuild;
  const build = Number.parseInt(BuildInfo?.number ?? '', 10);
  return Number.isFinite(build) ? build : undefined;
}
