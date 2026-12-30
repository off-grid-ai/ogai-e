// Reading text off a page: a scan, a photo or a screenshot goes in, and its words come out with where each stands. The
// words for that are here, so a computer and a phone take and give the same thing.
import { bad, readPicture, type Fields, type Read } from './reading';

export interface OcrInput {
  /** A PNG or JPEG, as a data: address or as base64. */
  image?: string | { image_url: { url: string } };
  /** A PDF as base64, or as a data: address. Only a reader that takes PDFs reads one; for others, send its scans. */
  pdf?: string;
  /** Which pages of the PDF to read, from 1. */
  pages?: number[];
  /** Say `words` for a box around each word, where the computer's own reader gives them. Default: `lines`. */
  detail?: 'lines' | 'words';
  [key: string]: unknown;
}

/** A piece of text and where it stands, in the picture's own pixels from its top left corner. */
export interface OcrBlock {
  text: string;
  /** How sure the reader is, 0 to 1. */
  confidence: number;
  bounds: { x: number; y: number; width: number; height: number };
}

export interface OcrPage {
  /** Its number in the PDF; 1 for a picture. */
  page: number;
  /** The whole page, as a person reads it. */
  text: string;
  /** The picture's size, when a picture was read. */
  width?: number;
  height?: number;
  /** Empty for the page of a PDF. */
  blocks: OcrBlock[];
}

export interface OcrAsk {
  image?: string;
  pdf?: string;
  pages: number[];
  words: boolean;
}

/** What to read, with its picture or PDF as base64. */
export function readOcrInput({ image, pdf, pages = [], detail = 'lines' }: Fields): Read<OcrAsk> {
  if (detail !== 'lines' && detail !== 'words') return bad('"detail" is "lines" or "words".');
  const words = detail === 'words';
  if (pdf === undefined) {
    const picture = readPicture(image);
    return picture.ok ? { ok: true, value: { image: picture.value, pages: [], words } } : picture;
  }
  if (image !== undefined) return bad('Send "image" or "pdf", not both.');
  const file = readPicture(pdf);
  if (!file.ok) return bad('Send the PDF as base64 in "pdf".');
  if (!Array.isArray(pages) || !pages.length || !pages.every(page => Number.isInteger(page) && page > 0))
    return bad('Say which pages to read in "pages", such as [1, 2].');
  return { ok: true, value: { pdf: file.value, pages: pages as number[], words } };
}
