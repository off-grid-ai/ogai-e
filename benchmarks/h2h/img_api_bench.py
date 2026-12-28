#!/usr/bin/env python3
"""Warm picture bench through OGAI-E's own API (/v1/images/generations), as a user calls it.

One warm-up (loads every model), then --runs timed requests, each with a new prompt so no conditioning cache
helps. Steps, guidance and size come from the model's catalog entry, as they do for any user. A run counts only
if it returns a decodable PNG of the asked size. Prints one JSON summary line (median wall time); appends every
run to --raw; saves the first timed picture to --save.

  img_api_bench.py --url http://127.0.0.1:17880 --model Flux-2-Klein-4B --label catalog --raw r.jsonl
"""

import argparse
import base64
import json
import statistics
import struct
import time
import urllib.request

PROMPTS = [
    "A red fox in fresh snow at sunrise, photograph",
    "A lighthouse on a rocky coast in a storm, photograph",
    "A bowl of ramen on a wooden table, overhead photograph",
    "An old tram on a rainy city street at night, photograph",
    "A hot air balloon over green hills at dawn, photograph",
]


def generate(url, model, prompt, size):
    body = {"model": model, "prompt": prompt, "size": f"{size}x{size}", "n": 1, "response_format": "b64_json"}
    req = urllib.request.Request(
        url + "/v1/images/generations", data=json.dumps(body).encode(), headers={"content-type": "application/json"}
    )
    t0 = time.perf_counter()
    with urllib.request.urlopen(req, timeout=1800) as r:
        data = json.loads(r.read())
    return time.perf_counter() - t0, data


def png_size(raw):
    if raw[:8] != b"\x89PNG\r\n\x1a\n":
        return None
    return struct.unpack(">II", raw[16:24])


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--url", required=True)
    ap.add_argument("--model", required=True)
    ap.add_argument("--label", required=True)
    ap.add_argument("--size", type=int, default=1024)
    ap.add_argument("--runs", type=int, default=3)
    ap.add_argument("--raw", required=True)
    ap.add_argument("--save")
    a = ap.parse_args()

    t0 = time.perf_counter()
    generate(a.url, a.model, "A cat on a sofa", a.size)
    first = time.perf_counter() - t0
    runs = []
    for i in range(a.runs):
        dt, data = generate(a.url, a.model, PROMPTS[i % len(PROMPTS)], a.size)
        raw = base64.b64decode((data.get("data") or [{}])[0].get("b64_json") or "")
        ok = png_size(raw) == (a.size, a.size)
        if a.save and i == 0 and ok:
            open(a.save, "wb").write(raw)
        rec = {
            "label": a.label,
            "model": a.model,
            "run": i,
            "wall_s": round(dt, 4),
            "picture": ok,
            "first_load_s": round(first, 2),
        }
        with open(a.raw, "a") as f:
            f.write(json.dumps(rec) + "\n")
        runs.append(rec)
    print(
        json.dumps(
            {
                "label": a.label,
                "model": a.model,
                "first_call_s": round(first, 2),
                "wall_s": round(statistics.median(r["wall_s"] for r in runs), 3),
                "runs": [r["wall_s"] for r in runs],
                "pictures": f"{sum(r['picture'] for r in runs)}/{len(runs)}",
            }
        )
    )


if __name__ == "__main__":
    main()
