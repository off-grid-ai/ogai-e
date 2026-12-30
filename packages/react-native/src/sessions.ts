import type { LlamaContext } from '@ogai/llama.rn';
import { filesIfInstalled } from './files';

/**
 * What the engine has read of a chat, kept in a file, so going back to that chat does not read its whole history
 * again: minutes on a phone's CPU. A file belongs to one model and one chat. On restore llama.cpp keeps only the
 * start that still matches the new prompt, so an edited chat costs a partial read, never a wrong answer.
 */
const KEPT_CHATS = 3;

/** A short name for a model and a chat (FNV-1a, twice from different starts), so neither ends up in a file name. */
function keyOf(text: string): string {
  const hash = (start: number): string => {
    let value = start;
    for (let i = 0; i < text.length; i += 1) value = Math.imul(value ^ text.charCodeAt(i), 0x01000193);
    return (value >>> 0).toString(16).padStart(8, '0');
  };
  return hash(0x811c9dc5) + hash(0x050c5d1f);
}

/** The engine writes more files beside a chat's state, named after it: `.meta` for pictures, `.ckpt` for snapshots. */
const chatOf = (fileName: string): string => fileName.replace(/\.bin\..+$/, '.bin');

function place(
  model: string,
  chat: string
): { fs: NonNullable<ReturnType<typeof filesIfInstalled>>; dir: string; name: string } | undefined {
  const fs = filesIfInstalled();
  if (!fs) return undefined;
  return { fs, dir: `${fs.CachesDirectoryPath}/ogai-sessions`, name: `chat-${keyOf([model, chat].join('\n'))}.bin` };
}

async function removeChats(at: NonNullable<ReturnType<typeof place>>, keep: (name: string) => boolean): Promise<void> {
  const found = (await at.fs.readDir(at.dir)).filter(file => file.isFile() && file.name.startsWith('chat-'));
  await Promise.all(found.filter(f => !keep(chatOf(f.name))).map(f => at.fs.unlink(f.path).catch(() => {})));
}

/** Keep this chat's state. A chat that can't be kept is read again next time, so nothing here throws. */
export async function saveChat(context: LlamaContext, model: string, chat: string): Promise<void> {
  const at = place(model, chat);
  if (!at) return;
  try {
    if (!(await at.fs.exists(at.dir))) await at.fs.mkdir(at.dir);
    await context.saveSession(`${at.dir}/${at.name}`);
    // They run to hundreds of MB each: only the newest few stay.
    const states = (await at.fs.readDir(at.dir)).filter(f => f.isFile() && /^chat-.*\.bin$/.test(f.name));
    states.sort((a, b) => (b.mtime?.getTime() ?? 0) - (a.mtime?.getTime() ?? 0));
    const newest = new Set(states.slice(0, KEPT_CHATS).map(f => f.name));
    await removeChats(at, name => newest.has(name));
  } catch {
    // Read again next time.
  }
}

/** Whether this chat has a kept state for this model. */
export async function hasChat(model: string, chat: string): Promise<boolean> {
  const at = place(model, chat);
  return !!at && at.fs.exists(`${at.dir}/${at.name}`).catch(() => false);
}

/** Put a chat's state back. A file the engine can't read is removed, and the chat is read from the start. */
export async function restoreChat(context: LlamaContext, model: string, chat: string): Promise<void> {
  const at = place(model, chat);
  if (!at) return;
  try {
    await context.loadSession(`${at.dir}/${at.name}`);
  } catch {
    // What was half read must not be taken for the start of the chat.
    await context.clearCache(true).catch(() => {});
    await removeChats(at, name => name !== at.name).catch(() => {});
  }
}
