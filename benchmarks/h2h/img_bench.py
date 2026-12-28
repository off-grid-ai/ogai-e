#!/usr/bin/env python3
"""Warm picture bench for the sd-server that OGAI-E's engine pack ships.

Starts sd-server with the given extra flags, sends one warm-up and --runs timed /sdapi/v1/txt2img requests
(FLUX.2 Klein 4B, 1024x1024, 4 steps, cfg 1, euler, fixed seed, a new prompt each run so no
conditioning cache helps), and reads the server log for the time each
phase took (prompt encoding, sampling, VAE decode). Prints one JSON summary line; appends every run to --raw;
saves the first timed picture to --save so its quality can be checked by eye.

  img_bench.py --label baseline --extra ""                  # as the shipped server launches Klein
  img_bench.py --label fa --extra "--diffusion-fa"          # plus flash attention
"""

import argparse
import base64
import json
import os
import re
import shlex
import statistics
import subprocess
import time
import urllib.request

PACK = "/data/home/ogai-e-fresh/engines/ogai-cuda-b13705-ogai10/engine/bin"
MODELS = "/data/home/.config/Off Grid AI Desktop/models"
PROMPTS = [
    "A red fox in fresh snow at sunrise, photograph",
    "A lighthouse on a rocky coast in a storm, photograph",
    "A bowl of ramen on a wooden table, overhead photograph",
    "An old tram on a rainy city street at night, photograph",
    "A hot air balloon over green hills at dawn, photograph",
]


def wait_up(url, proc, t=300):
    for _ in range(t * 2):
        if proc.poll() is not None:
            return False
        try:
            urllib.request.urlopen(url + "/v1/models", timeout=2)
            return True
        except Exception:
            time.sleep(0.5)
    return False


def txt2img(url, seed, size, prompt):
    body = {
        "prompt": prompt,
        "width": size,
        "height": size,
        "steps": 4,
        "cfg_scale": 1.0,
        "sampler_name": "euler",
        "seed": seed,
        "batch_size": 1,
    }
    req = urllib.request.Request(
        url + "/sdapi/v1/txt2img", data=json.dumps(body).encode(), headers={"content-type": "application/json"}
    )
    t0 = time.perf_counter()
    with urllib.request.urlopen(req, timeout=600) as r:
        data = json.loads(r.read())
    return time.perf_counter() - t0, data


PHASES = {
    "encode_s": r"encode_prompt completed in ([\d.]+) (ms|s)",
    "sample_s": r"sample completed in ([\d.]+) (ms|s)",
    "decode_s": r"vae_decode completed in ([\d.]+) (ms|s)",
}


def phases(log_text):
    out = {}
    for k, pat in PHASES.items():
        m = re.findall(pat, log_text)
        if m:
            v, unit = m[-1]
            out[k] = float(v) / (1000 if unit == "ms" else 1)
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--label", required=True)
    ap.add_argument("--extra", default="")
    ap.add_argument("--diffusion", default=f"{MODELS}/flux-2-klein-4b-Q8_0.gguf")
    ap.add_argument("--llm", default=f"{MODELS}/Qwen3-4B-Q4_K_M.gguf")
    ap.add_argument("--vae", default=f"{MODELS}/flux2-vae.safetensors")
    ap.add_argument("--size", type=int, default=1024)
    ap.add_argument("--runs", type=int, default=3)
    ap.add_argument("--port", type=int, default=18370)
    ap.add_argument("--sd-server", default=f"{PACK}/sd-cuda/sd-server")
    ap.add_argument("--raw", required=True)
    ap.add_argument("--log", required=True)
    ap.add_argument("--save")
    a = ap.parse_args()

    env = dict(os.environ)
    env["LD_LIBRARY_PATH"] = f"{os.path.dirname(a.sd_server)}:{PACK}/cuda-runtime"
    cmd = [
        a.sd_server,
        "--listen-port",
        str(a.port),
        "--diffusion-model",
        a.diffusion,
        "--llm",
        a.llm,
        "--vae",
        a.vae,
        "--backend",
        "gpu",
        *shlex.split(a.extra),
    ]
    logf = open(a.log, "w")
    logf.write("# " + " ".join(shlex.quote(c) for c in cmd) + "\n")
    logf.flush()
    proc = subprocess.Popen(cmd, stdout=logf, stderr=subprocess.STDOUT, env=env)
    url = f"http://127.0.0.1:{a.port}"
    try:
        if not wait_up(url, proc):
            raise SystemExit(f"sd-server did not start; see {a.log}")
        txt2img(url, 1, a.size, "A cat on a sofa")  # warm-up: loads every model
        runs = []
        for i in range(a.runs):
            before = len(open(a.log).read())
            dt, data = txt2img(url, 42, a.size, PROMPTS[i % len(PROMPTS)])
            time.sleep(0.2)
            ph = phases(open(a.log).read()[before:])
            ok = bool(data.get("images"))
            if a.save and i == 0 and ok:
                open(a.save, "wb").write(base64.b64decode(data["images"][0]))
            rec = dict(label=a.label, extra=a.extra, run=i, wall_s=dt, picture=ok, **ph)
            with open(a.raw, "a") as f:
                f.write(json.dumps(rec) + "\n")
            runs.append(rec)
    finally:
        proc.terminate()
        try:
            proc.wait(20)
        except subprocess.TimeoutExpired:
            proc.kill()
    med = lambda k: round(statistics.median(r[k] for r in runs if k in r), 3) if any(k in r for r in runs) else None
    print(
        json.dumps(
            {
                "label": a.label,
                "extra": a.extra,
                "wall_s": med("wall_s"),
                "encode_s": med("encode_s"),
                "sample_s": med("sample_s"),
                "decode_s": med("decode_s"),
                "pictures": f"{sum(r['picture'] for r in runs)}/{len(runs)}",
            }
        )
    )


if __name__ == "__main__":
    main()
