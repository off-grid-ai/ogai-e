#!/usr/bin/env python3
"""LocalScore's nine tests, sent through an OpenAI-style server (here: OGAI-E's /v1/chat/completions).

LocalScore (localscore.ai, llamafile's `localscore` CLI) runs nine single-request tests, prompt tokens + generated
tokens: 1024+16, 4096+256, 2048+256, 2048+768, 1024+1024, 1280+3072, 384+1152, 64+1024, 16+1536. It reports the
average prompt tok/s, average generation tok/s and average time to first token (ms), and
LocalScore = (prompt_tps * gen_tps * 1000 / ttft_ms) ** (1/3) * 10.

Here each test is one streamed chat request with `ignore_eos` so the full generation length is written, a fresh
random prefix so no prompt cache helps, and the prompt sized to the target length (the chat template adds a few
tokens; the real counts are recorded). prompt tok/s = prompt tokens / TTFT; gen tok/s = (tokens - 1) / (last - first).
One warm-up run first, then --reps repetitions of the suite; prints the median suite.
"""

import argparse
import json
import random
import statistics
import time
import urllib.request

TESTS = [
    (1024, 16),
    (4096, 256),
    (2048, 256),
    (2048, 768),
    (1024, 1024),
    (1280, 3072),
    (384, 1152),
    (64, 1024),
    (16, 1536),
]
WORDS = [
    "river",
    "stone",
    "garden",
    "window",
    "paper",
    "winter",
    "market",
    "lantern",
    "harbor",
    "meadow",
    "candle",
    "silver",
    "forest",
    "bridge",
    "orchard",
]


def stream(url, model, prompt, n_gen):
    body = {
        "model": model,
        "messages": [{"role": "user", "content": prompt}],
        "max_tokens": n_gen,
        "temperature": 0,
        "ignore_eos": True,
        "stream": True,
        "stream_options": {"include_usage": True},
    }
    req = urllib.request.Request(
        url + "/v1/chat/completions", data=json.dumps(body).encode(), headers={"content-type": "application/json"}
    )
    t0 = time.perf_counter()
    first = last = None
    chunks = 0
    usage = {}
    with urllib.request.urlopen(req, timeout=900) as r:
        for raw in r:
            line = raw.decode("utf-8", "replace").strip()
            if not line.startswith("data:") or line[5:].strip() == "[DONE]":
                continue
            try:
                ev = json.loads(line[5:])
            except json.JSONDecodeError:
                continue
            usage = ev.get("usage") or usage
            for ch in ev.get("choices") or []:
                if (ch.get("delta") or {}).get("content"):
                    now = time.perf_counter()
                    first = first or now
                    last = now
                    chunks += 1
    ptoks = usage.get("prompt_tokens")
    ctoks = usage.get("completion_tokens") or chunks
    ttft = first - t0
    return {
        "prompt_tokens": ptoks,
        "gen_tokens": ctoks,
        "ttft_ms": ttft * 1000,
        "prompt_tps": ptoks / ttft,
        "gen_tps": (ctoks - 1) / (last - first) if last > first else None,
    }


def make_prompt(rng, n_words):
    return " ".join(rng.choice(WORDS) for _ in range(max(1, n_words)))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--url", required=True)
    ap.add_argument("--model", required=True)
    ap.add_argument("--engine", required=True)
    ap.add_argument("--reps", type=int, default=3)
    ap.add_argument("--raw", required=True)
    a = ap.parse_args()
    rng = random.Random(11)
    # calibrate tokens per word with one 1000-word prompt (also the warm-up)
    cal = stream(a.url, a.model, f"{rng.random()} " + make_prompt(rng, 1000), 4)
    overhead = stream(a.url, a.model, f"{rng.random()}", 2)["prompt_tokens"]
    tpw = (cal["prompt_tokens"] - overhead) / 1000
    suites = []
    for rep in range(a.reps):
        res = []
        for n_p, n_g in TESTS:
            words = int(max(1, n_p - overhead) / tpw)
            r = stream(a.url, a.model, f"{rng.random()} " + make_prompt(rng, words), n_g)
            r.update(engine=a.engine, rep=rep, target_prompt=n_p, target_gen=n_g)
            with open(a.raw, "a") as f:
                f.write(json.dumps(r) + "\n")
            res.append(r)
        p = statistics.mean(r["prompt_tps"] for r in res)
        g = statistics.mean(r["gen_tps"] for r in res)
        t = statistics.mean(r["ttft_ms"] for r in res)
        suites.append(
            {
                "prompt_tps": p,
                "gen_tps": g,
                "ttft_ms": t,
                "score": (p * g * 1000 / t) ** (1 / 3) * 10,
                "gen_tokens_ok": all(r["gen_tokens"] == r["target_gen"] for r in res),
            }
        )
    med = {k: round(statistics.median(s[k] for s in suites), 1) for k in ("prompt_tps", "gen_tps", "ttft_ms", "score")}
    print(
        json.dumps(
            dict(
                engine=a.engine, model=a.model, reps=a.reps, full_lengths=all(s["gen_tokens_ok"] for s in suites), **med
            )
        )
    )


if __name__ == "__main__":
    main()
