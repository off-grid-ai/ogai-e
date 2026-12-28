#!/usr/bin/env python3
"""Kokoro 82M through the adopt path: the kokoro-onnx package (Kokoro v1.0 ONNX) on onnxruntime-gpu, CUDA provider.

Same text, voice and measure as kokoro_ab.py uses for OGAI-E: the 12-sentence paragraph, af_heart, one warm-up then
--runs timed calls; times faster than real time = audio seconds / wall seconds. Prints the providers the session
really runs on, one JSON line, and saves the last WAV for a Whisper check.

  kokoro_onnx_bench.py --model kokoro-v1.0.onnx --voices voices-v1.0.bin --save out.wav --raw r.jsonl
"""

import argparse
import json
import statistics
import time

import onnxruntime as ort
import soundfile as sf
from kokoro_onnx import Kokoro

P = "The quick brown fox jumps over the lazy dog near the quiet river bank while the sun sets slowly behind the hills. "


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", required=True)
    ap.add_argument("--voices", required=True)
    ap.add_argument("--provider", default="CUDAExecutionProvider")
    ap.add_argument("--runs", type=int, default=3)
    ap.add_argument("--sentences", type=int, default=12)
    ap.add_argument("--save")
    ap.add_argument("--raw", required=True)
    a = ap.parse_args()

    sess = ort.InferenceSession(a.model, providers=[a.provider, "CPUExecutionProvider"])
    kokoro = Kokoro.from_session(sess, a.voices)
    text = P * a.sentences
    kokoro.create(text, voice="af_heart", speed=1.0, lang="en-us")  # warm-up
    walls = []
    for _i in range(a.runs):
        t = time.perf_counter()
        samples, sr = kokoro.create(text, voice="af_heart", speed=1.0, lang="en-us")
        walls.append(time.perf_counter() - t)
    audio_s = len(samples) / sr
    if a.save:
        sf.write(a.save, samples, sr)
    rec = {
        "engine": f"kokoro-onnx (onnxruntime-gpu {ort.__version__})",
        "providers": sess.get_providers(),
        "audio_s": round(audio_s, 2),
        "wall_s": round(statistics.median(walls), 3),
        "runs": [round(w, 3) for w in walls],
        "x_realtime": round(audio_s / statistics.median(walls), 1),
    }
    with open(a.raw, "a") as f:
        f.write(json.dumps(rec) + "\n")
    print(json.dumps(rec))


if __name__ == "__main__":
    main()
