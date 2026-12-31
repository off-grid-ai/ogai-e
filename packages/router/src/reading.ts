// Reading a request for a picture or a clip: its fields arrive as whatever the caller sent.
export type Fields = Record<string, unknown>;
export type Read<T> = { ok: true; value: T } | { ok: false; error: string };
export const bad = (error: string): { ok: false; error: string } => ({ ok: false, error });

export const fileName = (file: string): string => file.split(/[\\/:]/).at(-1) ?? file;

export const words = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined;

/** For a setting where 0 is a choice too, like guidance. */
export const atLeast0 = (value: unknown): number | undefined => {
  const number = typeof value === 'string' && value.trim() ? Number(value) : value;
  return typeof number === 'number' && Number.isFinite(number) && number >= 0 ? number : undefined;
};

export const above0 = (value: unknown): number | undefined => atLeast0(value) || undefined;

/** The one picture a request has to carry. */
export function readPicture(sent: unknown): Read<string> {
  const read = readPictures(sent);
  if (!read.ok) return read;
  return read.value.length === 1 ? { ok: true, value: read.value[0] } : bad('Send one picture in "image".');
}

/** The pictures sent with a request, as base64: a data: address, or plain base64, on its own or as OpenAI writes it. */
export function readPictures(sent: unknown): Read<string[]> {
  const list = sent === undefined || sent === null ? [] : Array.isArray(sent) ? sent : [sent];
  const read: string[] = [];
  for (const item of list) {
    const address = typeof item === 'string' ? item : (item as { image_url?: unknown } | null)?.image_url;
    const url = typeof address === 'string' ? address : (address as { url?: unknown } | undefined)?.url;
    if (typeof url !== 'string' || /^(?:https?|file):/i.test(url))
      return bad('Send a picture as a data: address or as base64.');
    read.push(url.startsWith('data:') ? url.slice(url.indexOf(',') + 1) : url);
  }
  return { ok: true, value: read };
}
