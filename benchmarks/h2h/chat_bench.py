#!/usr/bin/env python3
"""Head-to-head chat bench against any OpenAI-compatible server.

Measures, for one model behind one URL:
  - time to first token (TTFT) on a ~2k-token prompt
  - prompt-read tok/s  = prompt_tokens / TTFT
  - write tok/s        = (completion_tokens - 1) / (t_last - t_first)
  - 4 users at once: total write tok/s across the 4 streams, and their median TTFT

Each run gets a fresh prompt (a new needle code at the very start), so no engine can answer from a
prompt cache. The answer must contain the needle code to count as right.

Writes one JSON line per run to --raw and prints a summary JSON line (medians of --runs runs).
Standard library only.
"""

import argparse
import concurrent.futures as cf
import json
import random
import statistics
import string
import time
import urllib.request

FILLER = (
    "The harbour town kept careful records of every ship that came and went. "
    "Clerks wrote down the cargo, the crew, the weather and the price of salt. "
    "In winter the ledgers grew thin, and in summer they filled a shelf a month. "
)


def make_prompt(code: str, target_words: int) -> str:
    body = []
    words = 0
    i = 0
    while words < target_words:
        line = f"Entry {i}: " + FILLER
        body.append(line)
        words += len(line.split())
        i += 1
    mid = len(body) // 2
    body.insert(mid, f"Note for the reader: the harbour master's secret code is {code}. ")
    return (
        f"Run {code}. Read the town records below.\n\n"
        + "".join(body)
        + "\n\nFirst, on its own line, write the harbour master's secret code exactly. "
        "Then write a long story of at least 400 words about the harbour in winter."
    )


def new_code(rng: random.Random) -> str:
    return "".join(rng.choice(string.ascii_uppercase) for _ in range(3)) + "-" + str(rng.randint(1000, 9999))


def stream_chat(url, model, prompt, max_tokens, extra, timeout=600):
    body = {
        "model": model,
        "messages": [{"role": "user", "content": prompt}],
        "max_tokens": max_tokens,
        "temperature": 0,
        "stream": True,
        "stream_options": {"include_usage": True},
    }
    body.update(extra)
    req = urllib.request.Request(
        url.rstrip("/") + "/v1/chat/completions",
        data=json.dumps(body).encode(),
        headers={"content-type": "application/json"},
    )
    t0 = time.perf_counter()
    t_first = None
    t_last = None
    text = []
    chunks = 0
    usage = None
    timings = None
    ran_on = None
    with urllib.request.urlopen(req, timeout=timeout) as r:
        for raw in r:
            line = raw.decode("utf-8", "replace").strip()
            if not line.startswith("data:"):
                continue
            data = line[5:].strip()
            if data == "[DONE]":
                break
            try:
                ev = json.loads(data)
            except json.JSONDecodeError:
                continue
            if ev.get("usage"):
                usage = ev["usage"]
            if ev.get("timings"):
                timings = ev["timings"]
            if ev.get("ran_on"):
                ran_on = ev["ran_on"]
            for ch in ev.get("choices") or []:
                delta = (ch.get("delta") or {}).get("content") or ""
                if delta:
                    now = time.perf_counter()
                    if t_first is None:
                        t_first = now
                    t_last = now
                    chunks += 1
                    text.append(delta)
    t_end = time.perf_counter()
    out = "".join(text)
    ptoks = (usage or {}).get("prompt_tokens")
    ctoks = (usage or {}).get("completion_tokens") or chunks
    ttft = (t_first - t0) if t_first else None
    gen_s = (t_last - t_first) if (t_first and t_last and t_last > t_first) else None
    return {
        "ttft_s": ttft,
        "prompt_tokens": ptoks,
        "completion_tokens": ctoks,
        "chunks": chunks,
        "gen_s": gen_s,
        "total_s": t_end - t0,
        "read_tps": (ptoks / ttft) if (ptoks and ttft) else None,
        "write_tps": ((ctoks - 1) / gen_s) if (gen_s and ctoks and ctoks > 1) else None,
        "server_timings": timings,
        "ran_on": ran_on,
        "text": out,
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--url", required=True)
    ap.add_argument("--model", required=True)
    ap.add_argument("--engine", required=True)
    ap.add_argument("--runs", type=int, default=3)
    ap.add_argument("--words", type=int, default=1500, help="filler words, about 2k tokens")
    ap.add_argument("--max-tokens", type=int, default=256)
    ap.add_argument("--users", type=int, default=4)
    ap.add_argument("--extra", default="{}", help="extra JSON merged into each request body")
    ap.add_argument("--raw", required=True)
    ap.add_argument("--seed", type=int, default=7)
    a = ap.parse_args()
    rng = random.Random(a.seed)
    extra = json.loads(a.extra)

    def log(kind, i, code, res):
        rec = dict(engine=a.engine, kind=kind, run=i, code=code, right=code in res["text"], **res)
        with open(a.raw, "a") as f:
            f.write(json.dumps(rec) + "\n")
        return rec

    # warm-up: loads the model, not counted
    stream_chat(a.url, a.model, make_prompt(new_code(rng), 200), 16, extra)

    singles = []
    for i in range(a.runs):
        code = new_code(rng)
        singles.append(
            log("single", i, code, stream_chat(a.url, a.model, make_prompt(code, a.words), a.max_tokens, extra))
        )

    multis = []
    for i in range(a.runs):
        codes = [new_code(rng) for _ in range(a.users)]
        t0 = time.perf_counter()
        with cf.ThreadPoolExecutor(a.users) as ex:
            futs = [ex.submit(stream_chat, a.url, a.model, make_prompt(c, a.words), a.max_tokens, extra) for c in codes]
            res = [f.result() for f in futs]
        wall = time.perf_counter() - t0
        recs = [log(f"users{a.users}", i, c, r) for c, r in zip(codes, res, strict=True)]
        multis.append(
            {
                "agg_write_tps": sum(r["completion_tokens"] for r in res) / wall,
                "median_ttft_s": statistics.median(r["ttft_s"] for r in res),
                "right": all(r["right"] for r in recs),
                "wall_s": wall,
            }
        )

    med = lambda xs: statistics.median([x for x in xs if x is not None]) if any(x is not None for x in xs) else None
    summary = {
        "engine": a.engine,
        "model": a.model,
        "prompt_tokens": med([s["prompt_tokens"] for s in singles]),
        "ttft_s": med([s["ttft_s"] for s in singles]),
        "read_tps": med([s["read_tps"] for s in singles]),
        "write_tps": med([s["write_tps"] for s in singles]),
        "completion_tokens": med([s["completion_tokens"] for s in singles]),
        "single_right": f"{sum(s['right'] for s in singles)}/{len(singles)}",
        f"users{a.users}_agg_write_tps": med([m["agg_write_tps"] for m in multis]),
        f"users{a.users}_median_ttft_s": med([m["median_ttft_s"] for m in multis]),
        f"users{a.users}_right": f"{sum(m['right'] for m in multis)}/{len(multis)}",
        "ran_on": singles[-1].get("ran_on"),
        "sample": singles[-1]["text"][:160],
    }
    print(json.dumps(summary))


if __name__ == "__main__":
    main()
