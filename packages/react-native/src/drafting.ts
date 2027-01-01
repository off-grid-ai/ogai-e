import { MTP_DRAFT_TOKENS } from '@ogai/router';
import type { LoadSettings } from './settings';

/** Whether a model can write several words at once, and with what. */

type Header = Readonly<Record<string, unknown>> | null | undefined;
export type Drafting = NonNullable<LoadSettings['speculative']>;

/**
 * MTP layers are declared in the architecture's own keys, and each family has its own name for them. A name missed is a
 * model that is never sped up and nobody sees why, so this looks for the marker in any key.
 */
const MTP_MARKERS = ['nextn', 'mtp', 'multi_token'];

/** Whether a model carries layers that write ahead (MTP), from its header. A count of 0 is none. */
export function writesAhead(header: Header): boolean {
  return Object.entries(header ?? {}).some(([key, value]) => {
    if (!MTP_MARKERS.some(marker => key.toLowerCase().includes(marker))) return false;
    const count = typeof value === 'number' ? value : Number.parseInt(String(value), 10);
    return Number.isFinite(count) ? count > 0 : Boolean(value);
  });
}

const HEADS: Readonly<Record<string, 'dflash' | 'eagle3'>> = { dflash: 'dflash', eagle3: 'eagle3' };
const architectureOf = (header: Header): string => {
  const said = header?.['general.architecture'];
  return typeof said === 'string' ? said : '';
};
const sizeIn = (header: Header, field: string): number | undefined => {
  const size = Number.parseInt(String(header?.[`${architectureOf(header)}.${field}`]), 10);
  return Number.isFinite(size) ? size : undefined;
};

/** What a draft head file is, when it was made for this model: it reads hidden states of the model's own size. */
export function draftHeadFor(model: Header, head: Header): 'dflash' | 'eagle3' | undefined {
  const size = sizeIn(model, 'embedding_length');
  const reads = sizeIn(head, 'target_hidden_size') ?? sizeIn(head, 'embedding_length');
  return size !== undefined && reads === size ? HEADS[architectureOf(head)] : undefined;
}

/** What the person asked for, and the files the app found beside the model. */
export interface DraftingAsked {
  mode: 'mtp' | 'ngram' | 'head';
  /** Words written ahead at a time. */
  max?: number;
  header: Header;
  /** An MTP head downloaded for this model. */
  mtpHead?: string;
  /** A draft head that draftHeadFor matched. */
  head?: { kind: 'dflash' | 'eagle3'; path: string };
}

/**
 * How a load writes ahead, or undefined when this model can't the way it was asked. MTP on a model without the layers is
 * not harmless: on an iPhone every reply then failed with "Context is busy". The text so far needs nothing of a model.
 */
export function draftingFor({
  mode,
  max = MTP_DRAFT_TOKENS,
  header,
  mtpHead,
  head
}: DraftingAsked): Drafting | undefined {
  if (mode === 'ngram') return { kind: 'ngram', max };
  if (mode === 'head') return head && { kind: head.kind, max, model: head.path };
  // A downloaded head brings its own layers.
  if (mtpHead) return { kind: 'mtp', max, model: mtpHead };
  return writesAhead(header) ? { kind: 'mtp', max } : undefined;
}
