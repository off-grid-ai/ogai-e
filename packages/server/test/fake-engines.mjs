// An engine folder whose `lemond` is a small script: it answers the way Lemonade does, and says no where a test tells
// it to. Only the engine program is fake; the server and the SDK in front of it are the real ones.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import './reports-off.mjs';

const PROGRAM = fileURLToPath(new URL('./fake-lemond.mjs', import.meta.url));

/**
 * `chips` are the ones llama.cpp is installed for. `blocked` maps a chip Lemonade refuses to its reason. `refuse` maps a chip to what the engine writes in its log when a
 * model does not load there; `{ when, log }` refuses only a load whose flags contain `when`, and `{ model, log }`
 * only a model whose name ends in `model`. A load `takes` that many ms.
 * `hears` maps a Whisper model's file name to its answer. `draws` maps a chip to what its picture engine does there:
 * `picture`, `blank`, `stuck` (it never ends on its own), `dies`, `killed` (by the system, for memory), or the words it
 * fails with. `chats` maps a chat model's file or folder name to how it answers: `after` ms, `wrong`, or `fails`.
 * `speaks` maps a chip to what its voice engine does there: `voice`, `silence`, or the words it fails with.
 */
export function fakeEngines({
  chips = ['vulkan', 'cpu'],
  blocked,
  refuse = {},
  takes = 0,
  hears,
  draws,
  speaks,
  chats
} = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ogai-e-fake-'));
  const calls = path.join(dir, 'calls.jsonl');
  fs.writeFileSync(path.join(dir, 'engine.json'), JSON.stringify({ backend: chips[0], models: [] }));
  fs.writeFileSync(
    path.join(dir, 'fake.json'),
    JSON.stringify({ chips, blocked, refuse, takes, hears, draws, speaks, chats, calls })
  );
  fs.writeFileSync(
    path.join(dir, 'lemond'),
    `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(PROGRAM)} ${JSON.stringify(dir)} "$@"\n`,
    { mode: 0o755 }
  );
  return {
    dir,
    home: path.join(dir, 'home'),
    /** Put another engine beside the running one, as an install does. */
    install(recipe, backend) {
      const file = path.join(dir, 'fake.json');
      const others = { [recipe]: { default_backend: backend, backends: { [backend]: { state: 'installed' } } } };
      fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), others }));
    },
    /** Every call the engine got on `route`, oldest first. */
    calls: route =>
      fs
        .readFileSync(calls, 'utf8')
        .trim()
        .split('\n')
        .map(line => JSON.parse(line))
        .filter(call => call.path === route)
        .map(call => call.body)
  };
}
