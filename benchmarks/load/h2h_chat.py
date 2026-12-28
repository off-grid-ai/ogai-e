#!/usr/bin/env python3
"""Head-to-head chat timing through any OpenAI-compatible server (OGAI-E, mlx_lm.server, LM Studio, Ollama,
llama-server), measured the same way for every engine, from the client.

One warm-up request loads the model, then N timed runs. Every run starts with its own nonce line so no engine can
reuse a cached prompt prefix. The prompt is ~2k tokens of warehouse records with one question whose answer is known,
so every reply is checked, not just timed.

  time to first token (TTFT)  = request sent -> first streamed content token
  prompt-read tok/s           = prompt_tokens / TTFT   (includes the request round trip, which is <5 ms on loopback)
  write tok/s                 = (completion_tokens - 1) / (last token - first token)

Memory: pass --pid to sample the engine's physical footprint (footprint(1), which counts Metal buffers) after the
runs; several pids are summed.

Writes one JSON line per run to stdout and a summary line at the end. Stdlib only.
"""

import argparse
import json
import random
import re
import statistics
import subprocess
import sys
import time
import urllib.request

COLORS = ["red", "blue", "green", "amber", "violet", "black", "white", "teal", "orange", "silver"]
CITIES = ["Lisbon", "Osaka", "Denver", "Nairobi", "Oslo", "Lima", "Pune", "Hanoi", "Cork", "Tbilisi"]
TARGET = 137


def records(n: int) -> tuple[str, str]:
    rng = random.Random(42)
    lines, answer = [], ""
    for i in range(1, n + 1):
        color, city = rng.choice(COLORS), rng.choice(CITIES)
        qty, shelf = rng.randint(3, 990), rng.randint(1, 60)
        if i == TARGET:
            color, city = "magenta", "Reykjavik"
            answer = color
        lines.append(f"Item {i}: a {color} crate of {qty} units, stored on shelf {shelf} in the {city} warehouse.")
    return "\n".join(lines), answer


def build_prompt(nonce: str, n_records: int) -> tuple[str, str]:
    body, answer = records(n_records)
    prompt = (
        f"Session {nonce}.\n"
        "Here is a warehouse inventory.\n\n"
        f"{body}\n\n"
        f"Question: what color is the crate for Item {TARGET}, and which warehouse is it in?\n"
        "First answer in one line that starts with 'ANSWER:'. Then write a 200-word summary of the inventory: "
        "which colors and warehouses come up most, and anything unusual."
    )
    return prompt, answer


def footprint_mb(pids: list[int]) -> float | None:
    total = 0.0
    for pid in pids:
        try:
            out = subprocess.run(
                ["footprint", "-p", str(pid)], capture_output=True, text=True, timeout=60, check=True
            ).stdout
        except (OSError, subprocess.SubprocessError):
            return None  # memory unknown, never a guessed number
        m = re.search(r"Footprint:\s*([\d.]+)\s*(KB|MB|GB)", out)
        if not m:
            return None
        v = float(m.group(1)) * {"KB": 1 / 1024, "MB": 1, "GB": 1024}[m.group(2)]
        total += v
    return round(total, 1)


def run_once(url: str, model: str, prompt: str, max_tokens: int, key: str, extra: dict) -> dict:
    body = {
        "model": model,
        "messages": [{"role": "user", "content": prompt}],
        "max_tokens": max_tokens,
        "temperature": 0,
        "stream": True,
        "stream_options": {"include_usage": True},
        **extra,
    }
    req = urllib.request.Request(
        url.rstrip("/") + "/chat/completions",
        data=json.dumps(body).encode(),
        headers={"Content-Type": "application/json", "Authorization": f"Bearer {key}"},
    )
    t0 = time.perf_counter()
    first = last = None
    text, usage, chunks, ran_on, timings = [], None, 0, None, None
    with urllib.request.urlopen(req, timeout=900) as resp:
        for raw in resp:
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
            if ev.get("ran_on"):
                ran_on = ev["ran_on"]
            if ev.get("timings"):
                timings = ev["timings"]
            for ch in ev.get("choices") or []:
                piece = (ch.get("delta") or {}).get("content") or ""
                if piece:
                    now = time.perf_counter()
                    if first is None:
                        first = now
                    last = now
                    chunks += 1
                    text.append(piece)
    t_end = time.perf_counter()
    out = "".join(text)
    pt = (usage or {}).get("prompt_tokens")
    ct = (usage or {}).get("completion_tokens") or chunks
    ttft = (first - t0) if first else None
    gen_s = (last - first) if first and last and last > first else None
    return {
        "ttft_s": round(ttft, 4) if ttft else None,
        "prompt_tokens": pt,
        "completion_tokens": ct,
        "prompt_tps": round(pt / ttft, 1) if pt and ttft else None,
        "write_tps": round((ct - 1) / gen_s, 1) if gen_s and ct and ct > 1 else None,
        "total_s": round(t_end - t0, 3),
        "chunks": chunks,
        "engine_timings": timings,
        "ran_on": ran_on,
        "text": out,
    }


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--url", required=True, help="OpenAI base URL, e.g. http://127.0.0.1:17878/v1")
    ap.add_argument("--model", required=True)
    ap.add_argument("--label", required=True)
    ap.add_argument("--runs", type=int, default=3)
    ap.add_argument("--records", type=int, default=100, help="100 records is ~2.3k tokens (Llama 3 tokenizer)")
    ap.add_argument("--max-tokens", type=int, default=256)
    ap.add_argument("--key", default="local")
    ap.add_argument("--pid", type=int, action="append", default=[])
    ap.add_argument(
        "--pid-pattern",
        action="append",
        default=[],
        help="pgrep -f pattern resolved after the runs (engines that start their process on load)",
    )
    ap.add_argument("--extra", default="{}", help="extra JSON merged into the request body")
    a = ap.parse_args()
    extra = json.loads(a.extra)

    warm, answer = build_prompt("warmup-" + str(time.time()), a.records)
    w = run_once(a.url, a.model, warm, 16, a.key, extra)
    print(
        json.dumps({"label": a.label, "warmup": True, "ttft_s": w["ttft_s"], "prompt_tokens": w["prompt_tokens"]}),
        flush=True,
    )

    rows = []
    for i in range(a.runs):
        prompt, answer = build_prompt(f"run-{i + 1}-{random.randint(0, 1 << 30)}", a.records)
        r = run_once(a.url, a.model, prompt, a.max_tokens, a.key, extra)
        r["right"] = answer in r["text"][:300].lower() and "reykjavik" in r["text"][:300].lower()
        r.update({"label": a.label, "run": i + 1})
        rows.append(r)
        print(json.dumps(r), flush=True)

    pids = list(a.pid)
    for pat in a.pid_pattern:
        found = subprocess.run(["pgrep", "-f", pat], capture_output=True, text=True, check=False)
        if found.returncode != 0:
            raise SystemExit(
                f"--pid-pattern {pat!r} matched no process: no memory reading for an engine that isn't running"
            )
        pids += [int(x) for x in found.stdout.split()]
    mem = footprint_mb(pids) if pids else None

    def eng(k):
        vals = [r["engine_timings"][k] for r in rows if r.get("engine_timings") and r["engine_timings"].get(k)]
        return round(statistics.median(vals), 1) if vals else None

    med = lambda k: statistics.median([r[k] for r in rows if r[k] is not None]) if any(r[k] for r in rows) else None
    print(
        json.dumps(
            {
                "label": a.label,
                "summary": True,
                "runs": len(rows),
                "prompt_tokens": med("prompt_tokens"),
                "ttft_s": med("ttft_s"),
                "prompt_tps": med("prompt_tps"),
                "write_tps": med("write_tps"),
                "completion_tokens": med("completion_tokens"),
                "right": sum(r["right"] for r in rows),
                "footprint_mb": mem,
                "mem_pids": pids,
                "ran_on": rows[-1]["ran_on"] if rows else None,
                # the engine's own count (llama.cpp's timings), the same measure llama-bench reports
                "engine_prompt_tps": eng("prompt_per_second"),
                "engine_write_tps": eng("predicted_per_second"),
            }
        ),
        flush=True,
    )


if __name__ == "__main__":
    sys.exit(main())
