#!/usr/bin/env python3
"""Head-to-head bench for embed, vision, speech-to-text and text-to-speech over OpenAI-style routes.

  embed   POST /v1/embeddings          docs/s over 512 docs in batches of 32; right = the query's top hit is
                                        the one lighthouse doc among them
  vision  POST /v1/chat/completions    one picture question; time to answer and write tok/s; right = names the
                                        number and the colour drawn in the picture
  stt     POST /v1/audio/transcriptions times faster than real time on a 72 s clip; right = the key line is heard
                                        in all six copies
  tts     POST /v1/audio/speech         times faster than real time on a ~60-word paragraph; right = a WAV of a
                                        plausible length comes back

One warm-up call first, then --runs timed runs; prints a summary JSON line with medians and appends every run to
--raw. Python standard library plus Pillow (vision only).
"""

import argparse
import base64
import io
import json
import math
import random
import re
import statistics
import struct
import time
import urllib.request
import uuid
import wave


def post_json(url, body, timeout=900):
    req = urllib.request.Request(url, data=json.dumps(body).encode(), headers={"content-type": "application/json"})
    t0 = time.perf_counter()
    with urllib.request.urlopen(req, timeout=timeout) as r:
        data = r.read()
        headers = dict(r.headers)
    return time.perf_counter() - t0, data, headers


def post_multipart(url, fields, file_field, filename, payload, timeout=900):
    boundary = uuid.uuid4().hex
    parts = []
    for k, v in fields.items():
        parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode())
    parts.append(
        f'--{boundary}\r\nContent-Disposition: form-data; name="{file_field}"; filename="{filename}"\r\n'
        f"Content-Type: audio/wav\r\n\r\n".encode()
        + payload
        + b"\r\n"
    )
    parts.append(f"--{boundary}--\r\n".encode())
    req = urllib.request.Request(
        url, data=b"".join(parts), headers={"content-type": f"multipart/form-data; boundary={boundary}"}
    )
    t0 = time.perf_counter()
    with urllib.request.urlopen(req, timeout=timeout) as r:
        data = r.read()
        headers = dict(r.headers)
    return time.perf_counter() - t0, data, headers


# ---------- embed ----------
TOPICS = ["farming", "railways", "banking", "football", "cooking", "weather", "chess", "printing", "pottery", "tax"]


def embed_docs(n, seed):
    rng = random.Random(seed)
    docs = []
    for i in range(n):
        t = rng.choice(TOPICS)
        words = " ".join(
            rng.choice(["the", "a", "of", "and", "in", t, t + "s", "work", "people", "year"]) for _ in range(90)
        )
        docs.append(f"search_document: Notes {i} on {t}. {words}.")
    target = rng.randrange(n)
    docs[target] = (
        "search_document: The lighthouse keeper climbed the spiral stairs each night to light the lamp, "
        "so ships could see the rocks along the coast and reach the harbour safely."
    )
    return docs, target


def cos(a, b):
    return sum(x * y for x, y in zip(a, b, strict=True)) / (
        math.sqrt(sum(x * x for x in a)) * math.sqrt(sum(y * y for y in b))
    )


def run_embed(a, log):
    url = a.url.rstrip("/") + "/v1/embeddings"
    docs, target = embed_docs(512, 1)
    post_json(url, {"model": a.model, "input": docs[:8]})  # warm-up
    res = []
    for i in range(a.runs):
        vecs = []
        t0 = time.perf_counter()
        for s in range(0, len(docs), 32):
            _, data, _ = post_json(url, {"model": a.model, "input": docs[s : s + 32]})
            vecs += [d["embedding"] for d in sorted(json.loads(data)["data"], key=lambda d: d["index"])]
        dt = time.perf_counter() - t0
        _, qd, _ = post_json(
            url, {"model": a.model, "input": ["search_query: who lights the lamp for ships at night?"]}
        )
        q = json.loads(qd)["data"][0]["embedding"]
        top = max(range(len(vecs)), key=lambda j: cos(q, vecs[j]))
        r = {"docs": len(docs), "s": dt, "docs_per_s": len(docs) / dt, "dim": len(vecs[0]), "right": top == target}
        res.append(log(i, r))
    return {
        "docs_per_s": statistics.median(r["docs_per_s"] for r in res),
        "dim": res[0]["dim"],
        "right": f"{sum(r['right'] for r in res)}/{len(res)}",
    }


# ---------- vision ----------
def make_picture():
    from PIL import Image, ImageDraw, ImageFont

    img = Image.new("RGB", (640, 480), "white")
    d = ImageDraw.Draw(img)
    d.ellipse((60, 120, 300, 360), fill=(220, 30, 30))
    try:
        font = ImageFont.truetype("DejaVuSans-Bold.ttf", 140)
    except OSError:
        font = ImageFont.load_default(size=140)
    d.text((360, 160), "73", fill="black", font=font)
    buf = io.BytesIO()
    img.save(buf, "PNG")
    return base64.b64encode(buf.getvalue()).decode()


def run_vision(a, log):
    url = a.url.rstrip("/") + "/v1/chat/completions"
    pic = make_picture()
    body = {
        "model": a.model,
        "temperature": 0,
        "max_tokens": 128,
        "messages": [
            {
                "role": "user",
                "content": [
                    {"type": "image_url", "image_url": {"url": "data:image/png;base64," + pic}},
                    {
                        "type": "text",
                        "text": "What number is written in this picture, and what colour is the circle? "
                        "Answer in one sentence, then describe the picture in three more sentences.",
                    },
                ],
            }
        ],
    }
    body.update(json.loads(a.extra))
    post_json(url, body)  # warm-up
    res = []
    for i in range(a.runs):
        dt, data, _ = post_json(url, body)
        j = json.loads(data)
        text = j["choices"][0]["message"].get("content") or ""
        ctoks = (j.get("usage") or {}).get("completion_tokens")
        r = {
            "s": dt,
            "completion_tokens": ctoks,
            "tok_per_s_overall": (ctoks / dt) if ctoks else None,
            "right": "73" in text and "red" in text.lower(),
            "text": text[:300],
        }
        res.append(log(i, r))
    return {
        "answer_s": statistics.median(r["s"] for r in res),
        "completion_tokens": statistics.median(r["completion_tokens"] or 0 for r in res),
        "right": f"{sum(r['right'] for r in res)}/{len(res)}",
        "sample": res[-1]["text"][:160],
    }


# ---------- stt ----------
def wav_seconds(b):
    with wave.open(io.BytesIO(b)) as w:
        return w.getnframes() / w.getframerate()


def run_stt(a, log):
    url = a.url.rstrip("/") + "/v1/audio/transcriptions"
    audio = open(a.audio, "rb").read()
    secs = wav_seconds(audio)
    fields = {"model": a.model, "response_format": "json", "language": "en"}
    post_multipart(url, fields, "file", "clip.wav", audio)  # warm-up
    res = []
    for i in range(a.runs):
        dt, data, _ = post_multipart(url, fields, "file", "clip.wav", audio)
        try:
            text = json.loads(data).get("text", "")
        except json.JSONDecodeError:
            text = data.decode("utf-8", "replace")
        hits = len(re.findall(r"ask not what your country can do for you", text.lower()))
        r = {
            "audio_s": secs,
            "s": dt,
            "x_realtime": secs / dt,
            "rtf": dt / secs,
            "hits": hits,
            "right": hits >= 6,
            "text": text[:200],
        }
        res.append(log(i, r))
    return {
        "audio_s": secs,
        "x_realtime": statistics.median(r["x_realtime"] for r in res),
        "rtf": statistics.median(r["rtf"] for r in res),
        "right": f"{sum(r['right'] for r in res)}/{len(res)}",
        "sample": res[-1]["text"][:160],
    }


# ---------- tts ----------
TTS_TEXT = (
    "The harbour was quiet that winter. Snow settled on the ropes and the old boats, and the lighthouse keeper "
    "walked the pier each evening with a lantern. When the spring came, the fishing fleet returned, the market "
    "filled with voices, and the town remembered why it had been built beside the sea."
)


def audio_seconds(b, headers):
    if b[:4] == b"RIFF":
        try:
            return wav_seconds(b)
        except (wave.Error, EOFError):
            # some servers stream WAV with a 0 or max length header: read the fmt chunk and count data bytes
            ch, rate, bits = (
                struct.unpack("<HI", b[22:28])[0],
                struct.unpack("<I", b[24:28])[0],
                struct.unpack("<H", b[34:36])[0],
            )
            idx = b.find(b"data")
            return (len(b) - idx - 8) / (rate * ch * bits / 8)
    return None


def run_tts(a, log):
    url = a.url.rstrip("/") + "/v1/audio/speech"
    body = {"model": a.model, "input": TTS_TEXT, "voice": a.voice, "response_format": "wav"}
    body.update(json.loads(a.extra))
    post_json(url, body)  # warm-up
    res = []
    for i in range(a.runs):
        dt, data, headers = post_json(url, body)
        secs = audio_seconds(data, headers)
        if a.save and i == 0:
            open(a.save, "wb").write(data)
        r = {
            "s": dt,
            "audio_s": secs,
            "x_realtime": (secs / dt) if secs else None,
            "bytes": len(data),
            "right": bool(secs and 10 < secs < 40),
        }
        res.append(log(i, r))
    return {
        "audio_s": statistics.median(r["audio_s"] or 0 for r in res),
        "x_realtime": statistics.median(r["x_realtime"] or 0 for r in res),
        "first_s": statistics.median(r["s"] for r in res),
        "right": f"{sum(r['right'] for r in res)}/{len(res)}",
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("kind", choices=["embed", "vision", "stt", "tts"])
    ap.add_argument("--url", required=True)
    ap.add_argument("--model", required=True)
    ap.add_argument("--engine", required=True)
    ap.add_argument("--runs", type=int, default=3)
    ap.add_argument("--audio")
    ap.add_argument("--voice", default="af_heart")
    ap.add_argument("--save")
    ap.add_argument("--extra", default="{}")
    ap.add_argument("--raw", required=True)
    a = ap.parse_args()

    def log(i, r):
        rec = dict(engine=a.engine, kind=a.kind, model=a.model, run=i, **r)
        with open(a.raw, "a") as f:
            f.write(json.dumps(rec) + "\n")
        return rec

    fn = {"embed": run_embed, "vision": run_vision, "stt": run_stt, "tts": run_tts}[a.kind]
    out = fn(a, log)
    print(json.dumps(dict(engine=a.engine, kind=a.kind, model=a.model, **out)))


if __name__ == "__main__":
    main()
