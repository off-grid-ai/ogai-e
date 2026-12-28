"""Parallel serving bench: the same model on vLLM and llama.cpp at 1, 8, 32 and 64 requests at once.

Each request has its own prompt (so no prefix cache helps either engine) and writes exactly --tokens tokens
(ignore_eos), streamed, so time to first token and total tokens a second are measured the same way on both.
Usage: python bench.py --url http://127.0.0.1:8000 --model Qwen/Qwen3-4B --label vllm-bf16 --out run.csv
"""

import argparse
import asyncio
import csv
import json
import random
import statistics
import time

import aiohttp

WORDS = [
    "river",
    "mountain",
    "signal",
    "engine",
    "harbor",
    "lantern",
    "quiet",
    "orbit",
    "meadow",
    "copper",
    "voyage",
    "pattern",
    "ember",
    "canyon",
    "glacier",
    "velvet",
    "compass",
    "thunder",
    "willow",
    "marble",
    "falcon",
    "prism",
    "tundra",
    "cobalt",
    "summit",
    "beacon",
]


def prompt(i: int, words: int) -> str:
    rnd = random.Random(i)
    body = " ".join(rnd.choice(WORDS) for _ in range(words))
    return f"Request {i}. Write a long story that uses these words: {body}\nStory:"


def pct(values, p):
    if not values:
        return float("nan")
    s = sorted(values)
    k = (len(s) - 1) * p
    f, c = int(k), min(int(k) + 1, len(s) - 1)
    return s[f] + (s[c] - s[f]) * (k - f)


async def one(session, url, model, i, args):
    body = {
        "model": model,
        "prompt": prompt(i, args.prompt_words),
        "max_tokens": args.tokens,
        "temperature": 0.7,
        "stream": True,
        "ignore_eos": True,
        "stream_options": {"include_usage": True},
    }
    start = time.perf_counter()
    first = None
    chunks = 0
    usage = None
    async with session.post(f"{url}/v1/completions", json=body) as res:
        if res.status != 200:
            raise RuntimeError(f"HTTP {res.status}: {(await res.text())[:300]}")
        async for raw in res.content:
            line = raw.decode().strip()
            if not line.startswith("data:"):
                continue
            data = line[5:].strip()
            if data == "[DONE]":
                break
            event = json.loads(data)
            if event.get("usage"):
                usage = event["usage"]
            for choice in event.get("choices") or []:
                if choice.get("text"):
                    chunks += 1
                    if first is None:
                        first = time.perf_counter()
    end = time.perf_counter()
    tokens = (usage or {}).get("completion_tokens") or chunks
    return {"ttft": (first or end) - start, "latency": end - start, "tokens": tokens}


async def level(url, model, concurrency, args):
    total = max(args.min_requests, concurrency * args.rounds)
    queue = list(range(total))
    results = []
    timeout = aiohttp.ClientTimeout(total=None, sock_read=600)
    async with aiohttp.ClientSession(timeout=timeout, connector=aiohttp.TCPConnector(limit=0)) as session:

        async def worker():
            while queue:
                i = queue.pop()
                results.append(await one(session, url, model, i + concurrency * 100000, args))

        # warm-up: one request, not counted
        await one(session, url, model, -1 - concurrency, args)
        start = time.perf_counter()
        await asyncio.gather(*(worker() for _ in range(concurrency)))
        wall = time.perf_counter() - start
    tokens = sum(r["tokens"] for r in results)
    ttft = [r["ttft"] for r in results]
    lat = [r["latency"] for r in results]
    per_user = [r["tokens"] / max(r["latency"] - r["ttft"], 1e-9) for r in results]
    return {
        "concurrency": concurrency,
        "requests": len(results),
        "output_tokens": tokens,
        "wall_s": round(wall, 3),
        "total_tok_s": round(tokens / wall, 1),
        "ttft_p50_ms": round(pct(ttft, 0.5) * 1000, 1),
        "ttft_p95_ms": round(pct(ttft, 0.95) * 1000, 1),
        "latency_p50_s": round(pct(lat, 0.5), 3),
        "latency_p95_s": round(pct(lat, 0.95), 3),
        "per_request_tok_s": round(statistics.mean(per_user), 1),
    }


async def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--url", required=True)
    ap.add_argument("--model", required=True)
    ap.add_argument("--label", required=True)
    ap.add_argument("--engine", required=True)
    ap.add_argument("--weights", required=True)
    ap.add_argument("--config", default="")
    ap.add_argument("--levels", default="1,8,32,64")
    ap.add_argument("--tokens", type=int, default=256)
    ap.add_argument("--prompt-words", type=int, default=120)
    ap.add_argument("--rounds", type=int, default=3)
    ap.add_argument("--min-requests", type=int, default=8)
    ap.add_argument("--out", required=True)
    args = ap.parse_args()
    fields = [
        "label",
        "engine",
        "weights",
        "config",
        "gpu",
        "concurrency",
        "requests",
        "output_tokens",
        "wall_s",
        "total_tok_s",
        "ttft_p50_ms",
        "ttft_p95_ms",
        "latency_p50_s",
        "latency_p95_s",
        "per_request_tok_s",
    ]
    new = not __import__("os").path.exists(args.out)
    with open(args.out, "a", newline="") as f:
        w = csv.DictWriter(f, fieldnames=fields)
        if new:
            w.writeheader()
        for c in [int(x) for x in args.levels.split(",")]:
            row = await level(args.url, args.model, c, args)
            row.update(
                label=args.label,
                engine=args.engine,
                weights=args.weights,
                config=args.config,
                gpu="RTX PRO 6000 Blackwell Max-Q 96 GB",
            )
            w.writerow(row)
            f.flush()
            print(
                f"{args.label:>22} x{c:<3} {row['total_tok_s']:>8} tok/s  TTFT p50 {row['ttft_p50_ms']:>7} ms "
                f"p95 {row['ttft_p95_ms']:>7} ms  latency p95 {row['latency_p95_s']:>6} s",
                flush=True,
            )


if __name__ == "__main__":
    asyncio.run(main())
