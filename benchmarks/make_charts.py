#!/usr/bin/env python3
"""Draw the static charts in charts/ from the CSVs in data/. Standard library only.

    python3 make_charts.py            # writes charts/*.svg
    python3 make_charts.py --tables   # also prints the coverage-score table as markdown

Scoring matches index.html: Yes = 1, Partial or starting = 0.5, No or unclear = 0,
summed over 7 AI types, 5 platforms (Browser not counted), 6 GPUs and 6 AI chips (NPUs).
"""

import csv
import sys
from html import escape
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve().parent
DATA, OUT = HERE / "data", HERE / "charts"
VAL = {"Y": 1, "P": 0.5, "S": 0.5}
GROUPS = [("Type", "AI types"), ("Platform", "Platforms"), ("GPU", "GPUs"), ("NPU", "AI chips (NPUs)")]
US = "OGAI-E"

FONT = "font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif"
INK, MUTED, GRID, BG = "#16201c", "#5b6863", "#d6ddda", "#ffffff"
OK, WARN, NONE, UNCLEAR, ACCENT = "#1f9d6b", "#e0a100", "#ffffff", "#c9d0cd", "#0f8a5f"
CHIP_COLORS = ["#0f8a5f", "#3b6fd8", "#d9822b", "#8b5cf6", "#c2417a", "#4b9fb5"]
WRONG = "#d64545"


def rows(name):
    with open(DATA / name, newline="") as f:
        return list(csv.DictReader(f))


def scores(cov):
    by: dict[str, dict[str, Any]] = {}
    for r in cov:
        e = by.setdefault(r["engine"], {"engine": r["engine"], "Type": 0, "Platform": 0, "GPU": 0, "NPU": 0})
        if r["group"] == "Platform" and r["item"] == "Browser":
            continue
        e[r["group"]] += VAL.get(r["value"], 0)
    out = list(by.values())
    for e in out:
        e["total"] = e["Type"] + e["Platform"] + e["GPU"] + e["NPU"]
    out.sort(key=lambda e: (e["engine"] != US, -e["total"], e["engine"].lower()))
    return out


def svg(w, h, body):
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}" style="{FONT}">'
        f'<rect width="{w}" height="{h}" fill="{BG}"/>{body}</svg>\n'
    )


def text(x, y, s, size=12, fill=MUTED, anchor="start", weight="normal", extra=""):
    return (
        f'<text x="{x:.1f}" y="{y:.1f}" font-size="{size}" fill="{fill}" text-anchor="{anchor}" '
        f'font-weight="{weight}" {extra}>{escape(str(s))}</text>'
    )


def fmt(v):
    return f"{v:g}"


def matrix(cov, sc):
    items = []
    for gp, _ in GROUPS:
        items += [(gp, r["item"]) for r in cov if r["engine"] == US and r["group"] == gp]
    cell = {(r["engine"], r["item"]): r["value"] for r in cov}
    cw, ch, lw, top, gap = 26, 22, 170, 172, 10
    xs, x = [], lw
    for i, (gp, _) in enumerate(items):
        if i and items[i - 1][0] != gp:
            x += gap
        xs.append(x)
        x += cw
    tx = x + 14
    w, h = tx + 230, top + len(sc) * ch + 70
    b = [
        text(12, 24, "Coverage: 23 on-device AI engines", 17, INK, weight="600"),
        text(12, 44, "Rows sorted by total score (Yes = 1, partial = 0.5; Browser not scored). OGAI-E first.", 12),
    ]
    for gp, name in GROUPS:
        idx = [i for i, it in enumerate(items) if it[0] == gp]
        b.append(
            f'<line x1="{xs[idx[0]]}" x2="{xs[idx[-1]] + cw - 2}" y1="{top - 92}" y2="{top - 92}" stroke="{GRID}"/>'
        )
        b.append(text(xs[idx[0]], top - 98, name, 11, INK, weight="600"))
    for i, (_, it) in enumerate(items):
        b.append(text(0, 0, it, 11, extra=f'transform="translate({xs[i] + cw / 2 + 4},{top - 8}) rotate(-60)"'))
    heads = ["Types", "Platf.", "GPUs", "NPUs", "Total"]
    for k, hname in enumerate(heads):
        b.append(text(tx + 18 + k * 44, top - 8, hname, 11, INK, "middle", "600"))
    for j, e in enumerate(sc):
        y = top + j * ch
        us = e["engine"] == US
        if us:
            b.append(
                f'<rect x="4" y="{y}" width="{w - 8}" height="{ch}" rx="4" fill="#e6f5ee" stroke="{ACCENT}" stroke-width="1.6"/>'
            )
        b.append(text(lw - 8, y + ch / 2 + 4, e["engine"], 12, INK if us else MUTED, "end", "700" if us else "normal"))
        for i, (_, it) in enumerate(items):
            v = cell.get((e["engine"], it), "?")
            fill = {"Y": OK, "P": WARN, "S": WARN, "?": UNCLEAR}.get(v, NONE)
            op = 0.55 if v == "P" else 1
            dash = ' stroke-dasharray="3 2"' if v == "O" else ""
            b.append(
                f'<rect x="{xs[i]}" y="{y + 2}" width="{cw - 3}" height="{ch - 4}" rx="2" fill="{fill}" '
                f'fill-opacity="{op}" stroke="#c4ccc8"{dash}><title>{escape(e["engine"] + " / " + it + ": " + v)}</title></rect>'
            )
        for k, key in enumerate(["Type", "Platform", "GPU", "NPU", "total"]):
            b.append(
                text(
                    tx + 18 + k * 44,
                    y + ch / 2 + 4,
                    fmt(e[key]),
                    12,
                    INK if us else MUTED,
                    "middle",
                    "700" if us or key == "total" else "normal",
                )
            )
    ky = top + len(sc) * ch + 30
    kx = 12
    for col, op, lab, dash in [
        (OK, 1, "Yes", ""),
        (WARN, 0.55, "Partial / preview", ""),
        (NONE, 1, "No", ""),
        (NONE, 1, "Out of scope", ' stroke-dasharray="3 2"'),
        (UNCLEAR, 1, "Unclear in docs", ""),
    ]:
        b.append(
            f'<rect x="{kx}" y="{ky - 11}" width="14" height="14" rx="2" fill="{col}" fill-opacity="{op}" stroke="#c4ccc8"{dash}/>'
        )
        b.append(text(kx + 20, ky, lab, 12))
        kx += 30 + len(lab) * 7
    b.append(
        text(
            12,
            ky + 24,
            "Competitor cells from each engine's docs, re-checked 26 Dec 2026. OGAI-E cells from our own test runs. Data: data/coverage.csv",
            11,
        )
    )
    return svg(w, h, "".join(b))


def scatter(sc):
    w, h, m = 880, 500, {"t": 56, "r": 170, "b": 50, "l": 56}
    pw, ph = w - m["l"] - m["r"], h - m["t"] - m["b"]
    X = lambda v: m["l"] + v / 5.5 * pw
    Y = lambda v: m["t"] + ph - v / 7.5 * ph
    R = lambda n: 4 + (n / 6) ** 0.5 * 13
    b = [
        text(12, 24, "Breadth: AI types vs platforms", 17, INK, weight="600"),
        text(12, 42, "One dot per engine. Bigger dot = more AI chips (NPUs). Partial support counts half.", 12),
    ]
    for v in range(6):
        b.append(f'<line x1="{X(v)}" x2="{X(v)}" y1="{m["t"]}" y2="{m["t"] + ph}" stroke="{GRID}" stroke-width=".6"/>')
        b.append(text(X(v), m["t"] + ph + 18, v, 11, anchor="middle"))
    for v in range(8):
        b.append(f'<line x1="{m["l"]}" x2="{m["l"] + pw}" y1="{Y(v)}" y2="{Y(v)}" stroke="{GRID}" stroke-width=".6"/>')
        b.append(text(m["l"] - 8, Y(v) + 4, v, 11, anchor="end"))
    b.append(text(m["l"] + pw, h - 12, "Platforms covered (of 5) →", 12, anchor="end"))
    b.append(
        text(
            14,
            m["t"] + ph / 2,
            "AI types covered (of 7) →",
            12,
            anchor="middle",
            extra=f'transform="rotate(-90 14 {m["t"] + ph / 2})"',
        )
    )
    groups: dict[tuple[Any, Any], list[Any]] = {}
    for e in sc:
        groups.setdefault((e["Platform"], e["Type"]), []).append(e)
    dots, labels, pending, obstacles = [], [], [], []
    for (p, t), es in groups.items():
        es.sort(key=lambda e: (e["engine"] != US, -e["NPU"]))
        for n, e in enumerate(es):
            cx, cy = X(p) - (len(es) - 1) * 5 + n * 10, Y(t)
            us = e["engine"] == US
            obstacles.append((cx - R(e["NPU"]), cx + R(e["NPU"]), cy + 4))
            dots.append(
                (
                    us,
                    f'<circle cx="{cx:.1f}" cy="{cy:.1f}" r="{R(e["NPU"]):.1f}" fill="{ACCENT if us else "#8d9894"}" '
                    f'fill-opacity="{1 if us else 0.45}" stroke="#fff"><title>{escape(e["engine"])}: {fmt(e["Type"])} types, '
                    f"{fmt(e['Platform'])} platforms, {fmt(e['NPU'])} AI chips</title></circle>",
                )
            )
        names = [e["engine"] for e in es]
        lx = X(p) + (len(es) - 1) * 5 + 16
        if names[0] == US:
            labels.append(text(lx, Y(t) + 4, US, 13, INK, weight="700"))
            names = names[1:]
            if not names:
                continue
        pending.append((lx, Y(t) + (18 if es[0]["engine"] == US else 4), ", ".join(names)))
    placed = list(obstacles)
    for lx, ly0, lab in sorted(pending, key=lambda q: (q[1], q[0])):
        x1 = lx + len(lab) * 5.6
        ly = ly0
        while any(not (x1 < a or lx > b2) and abs(ly - yy) < 11 for a, b2, yy in placed):
            ly += 12
        placed.append((lx, x1, ly))
        labels.append(text(lx, ly, lab, 10))
    b += [d for us, d in sorted(dots, key=lambda d: d[0])] + labels
    return svg(w, h, "".join(b))


def bars(data, title, sub, fname):
    rs = [dict(r, read=float(r["read_tok_s"]), write=float(r["write_tok_s"])) for r in data]
    models = list(dict.fromkeys(r["model"] for r in rs))
    chips = list(dict.fromkeys(r["chip"] for r in rs))
    lw, half, bh = 230, 300, 20
    w = lw + 2 * half + 120
    h = 74 + sum(len([r for r in rs if r["model"] == mo]) * bh + 30 for mo in models) + 30
    mr, mw = max(r["read"] for r in rs), max(r["write"] for r in rs)
    x0r, x0w = lw, lw + half + 60
    b = [
        text(12, 24, title, 17, INK, weight="600"),
        text(12, 42, sub, 12),
        text(x0r, 66, "Reading the prompt (tok/s)", 12, INK, weight="600"),
        text(x0w, 66, "Writing the answer (tok/s)", 12, INK, weight="600"),
    ]
    y0 = 84
    for mo in models:
        b.append(text(12, y0 + 6, mo, 12, INK, weight="700"))
        for k, r in enumerate([r for r in rs if r["model"] == mo]):
            y = y0 + 12 + k * bh
            wrong = r["answer_correct"] not in ("yes", "drift")
            mark = "  wrong answers" if wrong else "  drifts on 2nd prompt" if r["answer_correct"] == "drift" else ""
            col = WRONG if wrong else CHIP_COLORS[chips.index(r["chip"]) % len(CHIP_COLORS)]
            b.append(text(lw - 8, y + bh / 2 + 4, r["chip"], 11, anchor="end"))
            for x0, v, mx, span in ((x0r, r["read"], mr, half - 40), (x0w, r["write"], mw, half - 40)):
                bw = max(2, v / mx * span)
                b.append(
                    f'<rect x="{x0}" y="{y + 3}" width="{bw:.1f}" height="{bh - 6}" rx="2" fill="{col}" fill-opacity="{0.5 if wrong else 1}"/>'
                )
                b.append(text(x0 + bw + 5, y + bh / 2 + 4, f"{v:,.0f}{mark}", 11, WRONG if wrong else MUTED))
        y0 += len([r for r in rs if r["model"] == mo]) * bh + 30
    (OUT / fname).write_text(svg(w, h, "".join(b)))


def head_to_head(data, fname):
    """Same-box chat rows from head-to-head-linux.csv: one user and 64 users, ours first."""
    panels = [
        ("chat-1-user", "write speed", "One user: writing speed (tok/s)"),
        ("chat-64-users", "total write speed", "64 users at once: total writing speed (tok/s)"),
    ]
    lw, span, bh = 330, 330, 22
    w = lw + span + 90
    groups = [[r for r in data if r["group"] == g and r["metric"] == m and r["value"]] for g, m, _ in panels]
    h = 60 + sum(len(g) * bh + 44 for g in groups) + 20
    b = [
        text(12, 24, "Chat on one RTX PRO 6000 Blackwell Max-Q: OGAI-E vs vLLM vs llama.cpp", 17, INK, weight="600"),
        text(12, 42, "Qwen3-4B class models, all measured on this box on 28 Dec 2026. Quant in brackets.", 12),
    ]
    y0 = 66
    for (_g, _m, title), rs in zip(panels, groups, strict=True):
        b.append(text(12, y0 + 6, title, 12, INK, weight="700"))
        mx = max(float(r["value"]) for r in rs)
        for k, r in enumerate(sorted(rs, key=lambda r: -float(r["value"]))):
            y = y0 + 14 + k * bh
            ours = r["side"].startswith("ours")
            col = CHIP_COLORS[0] if ours else MUTED
            lab = f"{r['engine'].split(' (')[0].replace(' = vLLM', '')} ({r['quant'].split(' ')[0]})"
            b.append(
                text(
                    lw - 8,
                    y + bh / 2 + 4,
                    lab,
                    11,
                    INK if ours else MUTED,
                    anchor="end",
                    weight="600" if ours else "normal",
                )
            )
            bw = max(2, float(r["value"]) / mx * span)
            b.append(f'<rect x="{lw}" y="{y + 3}" width="{bw:.1f}" height="{bh - 6}" rx="2" fill="{col}"/>')
            b.append(text(lw + bw + 5, y + bh / 2 + 4, f"{float(r['value']):,.0f}", 11))
        y0 += len(rs) * bh + 44
    (OUT / fname).write_text(svg(w, h, "".join(b)))


def head_to_head_more(data, fname):
    """Pictures, voice and the llama.cpp scoreboard from head-to-head-linux.csv: ours against published rivals."""

    def short_gpu(g):
        g = g.replace("RTX PRO 6000 Blackwell ", "PRO 6000 ").replace(" (300 W)", "").replace(" (600 W)", " 600 W")
        return g.replace("Workstation", "").strip()

    def tg(r):  # writing speed: the rivals' tg128 rows, and the second half of our "pp512 / tg128" row
        if r["metric"] == "tg128":
            return float(r["value"])
        if r["metric"] == "pp512 / tg128" and r["value"]:
            return float(r["value"].split("/")[1])
        return None

    def num(r):
        try:
            return float(r["value"])
        except ValueError:
            return None

    panels = [
        (
            "Picture, FLUX.2 Klein 4B, 1024 px (seconds, lower is better)",
            True,
            [
                (r, num(r))
                for r in data
                if r["group"] == "picture" and r["metric"] == "time" and not r["quant"].startswith("Q8_0")
            ],
        ),
        (
            "Voice, Kokoro 82M (times faster than real time, higher is better)",
            False,
            [(r, num(r)) for r in data if r["group"] == "tts"],
        ),
        (
            "Writing, Llama 2 7B Q4_0, llama-bench tg128 (tok/s, higher is better)",
            False,
            [(r, tg(r)) for r in data if r["group"] == "scoreboard"],
        ),
    ]
    panels = [(t, low, [(r, v) for r, v in rs if v is not None]) for t, low, rs in panels]
    lw, span, bh = 380, 300, 22
    w = lw + span + 80
    h = 60 + sum(len(rs) * bh + 44 for _, _, rs in panels) + 20
    b = [
        text(12, 24, "Pictures, voice and llama.cpp on one RTX PRO 6000 Blackwell Max-Q", 17, INK, weight="600"),
        text(12, 42, "OGAI-E measured on this box, 28 Dec 2026; rivals as published, on the GPU named.", 12),
    ]
    y0 = 66
    for title, low, rs in panels:
        b.append(text(12, y0 + 6, title, 12, INK, weight="700"))
        mx = max(v for _, v in rs)
        for k, (r, v) in enumerate(sorted(rs, key=lambda rv: rv[1] if low else -rv[1])):
            y = y0 + 14 + k * bh
            ours = r["side"].startswith("ours")
            col = CHIP_COLORS[0] if ours else MUTED
            eng = r["engine"].replace("OGAI-E (", "OGAI-E, ").replace(")", "") if ours else r["engine"].split(" (")[0]
            lab = f"{eng} · {short_gpu(r['gpu'])}"
            b.append(
                text(
                    lw - 8,
                    y + bh / 2 + 4,
                    lab,
                    11,
                    INK if ours else MUTED,
                    anchor="end",
                    weight="600" if ours else "normal",
                )
            )
            bw = max(2, v / mx * span)
            b.append(f'<rect x="{lw}" y="{y + 3}" width="{bw:.1f}" height="{bh - 6}" rx="2" fill="{col}"/>')
            b.append(text(lw + bw + 5, y + bh / 2 + 4, f"{v:,.2f}" if v < 10 else f"{v:,.1f}", 11))
        y0 += len(rs) * bh + 44
    (OUT / fname).write_text(svg(w, h, "".join(b)))


def lines(data, title, sub, fname):
    """Two panels against requests at once: total tokens a second (higher is better), first-token p95 (lower)."""
    series = list(dict.fromkeys(r["label"] for r in data))
    levels = sorted({int(r["concurrency"]) for r in data})
    pw, ph, gap, left, top = 420, 260, 90, 70, 96
    w, h = left + 2 * pw + gap + 30, top + ph + 70 + 22 * len(series)
    b = [text(12, 24, title, 17, INK, weight="600"), text(12, 42, sub, 12)]
    panels = (
        ("total_tok_s", "Total tokens a second (higher is better)", 1),
        ("ttft_p95_ms", "First token, p95 (ms, lower is better)", 1000),
    )
    for pi, (key, label, _scale) in enumerate(panels):
        x0 = left + pi * (pw + gap)
        top_v = max(float(r[key]) for r in data) * 1.08
        b.append(text(x0, top - 18, label, 12, INK, weight="600"))
        for t in range(5):
            v = top_v * t / 4
            y = top + ph - ph * t / 4
            b.append(f'<line x1="{x0}" y1="{y:.1f}" x2="{x0 + pw}" y2="{y:.1f}" stroke="{GRID}" stroke-width="1"/>')
            b.append(text(x0 - 6, y + 4, f"{v:,.0f}", 10, anchor="end"))
        xs = {c: x0 + pw * i / max(1, len(levels) - 1) for i, c in enumerate(levels)}
        for c, x in xs.items():
            b.append(text(x, top + ph + 16, str(c), 10, anchor="middle"))
        b.append(text(x0 + pw / 2, top + ph + 32, "requests at once", 11, anchor="middle"))
        for si, name in enumerate(series):
            pts = sorted((int(r["concurrency"]), float(r[key])) for r in data if r["label"] == name)
            col = CHIP_COLORS[si % len(CHIP_COLORS)]
            path = " ".join(f"{xs[c]:.1f},{top + ph - ph * v / top_v:.1f}" for c, v in pts)
            b.append(f'<polyline points="{path}" fill="none" stroke="{col}" stroke-width="2.5"/>')
            for c, v in pts:
                b.append(f'<circle cx="{xs[c]:.1f}" cy="{top + ph - ph * v / top_v:.1f}" r="3.5" fill="{col}"/>')
            last = pts[-1]
            if key == "total_tok_s":
                b.append(
                    text(xs[last[0]] + 6, top + ph - ph * last[1] / top_v + 4, f"{last[1]:,.0f}", 10, col, weight="600")
                )
    ly = top + ph + 54
    for si, name in enumerate(series):
        r0 = next(r for r in data if r["label"] == name)
        col = CHIP_COLORS[si % len(CHIP_COLORS)]
        y = ly + si * 22
        b.append(f'<rect x="{left}" y="{y - 9}" width="14" height="4" fill="{col}"/>')
        b.append(text(left + 22, y - 4, f"{name}: {r0['weights']}, {r0['config']}", 11, INK))
    (OUT / fname).write_text(svg(w, h, "".join(b)))


def main():
    OUT.mkdir(exist_ok=True)
    head_to_head(rows("head-to-head-linux.csv"), "head-to-head-linux.svg")
    head_to_head_more(rows("head-to-head-linux.csv"), "head-to-head-linux-media.svg")
    cov = rows("coverage.csv")
    sc = scores(cov)
    (OUT / "coverage-matrix.svg").write_text(matrix(cov, sc))
    (OUT / "breadth-scatter.svg").write_text(scatter(sc))
    bars(
        rows("snapdragon.csv"),
        "Newer Snapdragons: Hexagon NPU vs Adreno GPU vs Qualcomm Genie vs CPU",
        "Our llama.cpp fork, llama-bench, 128 tokens read / 32 written, 4 CPU threads, Firebase Test Lab phones, 25 Dec 2026.",
        "snapdragon-speed.svg",
    )
    bars(
        rows("hexagon-nord5.csv"),
        "OnePlus Nord 5 (SM8635, Hexagon v73): no NPU gain",
        "Same Q4_0 file on each chip, llama-bench, 256 tokens read / 32 written, 4 CPU threads. Red = wrong answers.",
        "nord5-hexagon-speed.svg",
    )
    if (DATA / "parallel-serving.csv").exists():
        lines(
            [r for r in rows("parallel-serving.csv") if not r["label"].endswith("-np1")],
            "Many requests at once: vLLM vs llama.cpp on one RTX PRO 6000",
            "Qwen3-4B, each request its own prompt, 256 tokens written, streamed. llama.cpp with 64 parallel slots.",
            "parallel-serving.svg",
        )
    if "--tables" in sys.argv:
        print("| Engine | AI types (of 7) | Platforms (of 5) | GPUs (of 6) | AI chips (of 6) | Total (of 24) |")
        print("|---|---:|---:|---:|---:|---:|")
        for e in sc:
            n = f"**{e['engine']}**" if e["engine"] == US else e["engine"]
            vals = [fmt(e[k]) for k in ("Type", "Platform", "GPU", "NPU", "total")]
            if e["engine"] == US:
                vals = [f"**{v}**" for v in vals]
            print(f"| {n} | " + " | ".join(vals) + " |")
    print("wrote", ", ".join(sorted(p.name for p in OUT.glob("*.svg"))), file=sys.stderr)


if __name__ == "__main__":
    main()
