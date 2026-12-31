// The fake llama-server for the Intel NPU: it "compiles" by writing a file where OpenVINO is told to keep them, and is
// healthy once that is done. While the file `hold` is there it is still compiling; what `fails` holds is why it stops.
import './reports-off-check.cjs';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const [dir, ...argv] = process.argv.slice(2);
const cache = process.env.GGML_OPENVINO_COMPILED_MODEL_CACHE_DIR;
const model = path.basename(argv[argv.indexOf('-m') + 1]);
fs.appendFileSync(
  path.join(dir, 'compiles.jsonl'),
  `${JSON.stringify({ model, argv, pid: process.pid, device: process.env.GGML_OPENVINO_DEVICE })}\n`
);
const fails = path.join(dir, 'fails');
if (fs.existsSync(fails)) {
  process.stderr.write(fs.readFileSync(fails), () => process.exit(1));
} else {
  const compiled = () => {
    if (fs.existsSync(path.join(dir, 'hold'))) return false;
    if (!fs.existsSync(path.join(dir, 'writes-nothing'))) fs.writeFileSync(path.join(cache, `${model}.blob`), 'x');
    return true;
  };
  http
    .createServer((_, res) => res.writeHead(compiled() ? 200 : 503).end('{}'))
    .listen(Number(argv[argv.indexOf('--port') + 1]), '127.0.0.1');
}
