"""The shapes on the wire, as typed dataclasses. They mirror @ogai/router's EngineRequest and EngineRanOn
(docs/API.md), the same types the server routes with."""

from __future__ import annotations

import base64
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any, Literal

EngineType = Literal["chat", "embed", "rerank", "label", "ocr", "image", "video", "stt", "tts"]
EngineSort = Literal["speed", "memory", "quality"]
Message = dict[str, Any]  # {"role": "user", "content": "hi"}; content may be a list of text and image_url parts


def _drop_none(d: dict[str, Any]) -> dict[str, Any]:
    return {k: v for k, v in d.items() if v is not None}


# ─── What you send ────────────────────────────────────────────────────────────


@dataclass
class Provider:
    """OpenRouter-style routing preferences."""

    order: list[str] | None = None
    """Runtimes to try first, in this order."""
    prefer_devices: list[str] | None = None
    """Chips to try first; the rest stay as fallbacks."""
    only: list[str] | None = None
    """Only these runtimes."""
    ignore: list[str] | None = None
    """Never these runtimes."""
    allow_fallbacks: bool | None = None
    """Try the next one when one fails before any output. Default: on, unless you pin an engine or chip."""
    sort: EngineSort | None = None
    """What you care about most. Default: speed."""

    def to_dict(self) -> dict[str, Any]:
        return _drop_none(self.__dict__)


@dataclass
class RunRequest:
    """One request to POST /v1/run."""

    type: EngineType
    input: dict[str, Any]
    model: str | None = None
    """Leave out to use the model picked in the app for this type."""
    engine: str | None = None
    """Pin a runtime (llama.cpp, mlx, sd.cpp...)."""
    device: str | None = None
    """Pin a chip (cuda, metal, hexagon, cpu...)."""
    provider: Provider | dict[str, Any] | None = None
    params: dict[str, Any] | None = None
    stream: bool = False

    def to_dict(self) -> dict[str, Any]:
        provider = self.provider.to_dict() if isinstance(self.provider, Provider) else self.provider
        body = _drop_none(
            {
                "type": self.type,
                "model": self.model,
                "engine": self.engine,
                "device": self.device,
                "provider": provider,
                "input": self.input,
                "params": self.params,
            }
        )
        if self.stream:
            body["stream"] = True
        return body


# ─── Where it ran ─────────────────────────────────────────────────────────────


@dataclass
class Place:
    runtime: str
    device: str


@dataclass
class FallbackStep:
    """A place tried first, and why the work moved on."""

    runtime: str
    device: str
    reason: str


@dataclass
class RanOn:
    """Where a reply ran. ``fallback_from`` is empty when your first choice ran."""

    runtime: str
    device: str
    fallback_from: list[FallbackStep] = field(default_factory=list)
    planned: Place | None = None
    backend_reported: str | None = None
    build: str | None = None
    processor_share: float | None = None
    model: str | None = None
    """The model that answered, when the server swapped in another one."""
    ops: dict[str, int] | None = None
    raw: dict[str, Any] = field(default_factory=dict, repr=False)

    @property
    def fell_back(self) -> bool:
        return bool(self.fallback_from)

    @classmethod
    def from_dict(cls, d: dict[str, Any] | None) -> RanOn | None:
        if not d:
            return None
        planned = d.get("planned")
        return cls(
            runtime=str(d.get("runtime", "")),
            device=str(d.get("device", "")),
            fallback_from=[
                FallbackStep(str(f.get("runtime", "")), str(f.get("device", "")), str(f.get("reason", "")))
                for f in d.get("fallback_from") or []
            ],
            planned=Place(str(planned.get("runtime", "")), str(planned.get("device", ""))) if planned else None,
            backend_reported=d.get("backend_reported"),
            build=d.get("build"),
            processor_share=d.get("processor_share"),
            model=d.get("model"),
            ops=d.get("ops"),
            raw=d,
        )

    @classmethod
    def from_headers(cls, headers: Any) -> RanOn | None:
        runtime = headers.get("x-ogai-ran-runtime")
        device = headers.get("x-ogai-ran-device")
        if not runtime or not device:
            return None
        moved = headers.get("x-ogai-fallback-from")
        steps: list[FallbackStep] = []
        if moved and "/" in moved:
            r, dv = moved.split("/", 1)
            steps.append(FallbackStep(r, dv, headers.get("x-ogai-fallback-reason", "")))
        pr = headers.get("x-ogai-planned-runtime")
        pd = headers.get("x-ogai-planned-device")
        return cls(runtime=runtime, device=device, fallback_from=steps, planned=Place(pr, pd) if pr and pd else None)


# ─── What you get back ────────────────────────────────────────────────────────


@dataclass
class Reply:
    """Every reply: the server's JSON as ``raw``, and where it ran."""

    ran_on: RanOn | None
    raw: dict[str, Any] = field(repr=False)


@dataclass
class ChatReply(Reply):
    text: str = ""
    """The answer, read from the first choice."""
    reasoning: str | None = None
    finish_reason: str | None = None
    model: str | None = None
    usage: dict[str, Any] | None = None


@dataclass
class ChatChunk:
    """One frame of a streamed chat."""

    text: str
    """The words in this frame (may be empty)."""
    reasoning: str
    """The model's thinking in this frame, for a reasoning model."""
    ran_on: RanOn | None
    """Set on the last frame: where the whole reply ran."""
    finish_reason: str | None
    raw: dict[str, Any] = field(repr=False)


@dataclass
class EmbedReply(Reply):
    vectors: list[list[float]] = field(default_factory=list, repr=False)
    """One vector per text you sent, in order."""
    model: str | None = None


@dataclass
class RerankResult:
    index: int
    relevance_score: float


@dataclass
class RerankReply(Reply):
    results: list[RerankResult] = field(default_factory=list)


@dataclass
class OcrBlock:
    text: str
    confidence: float
    """How sure the reader is, 0 to 1."""
    bounds: dict[str, int]
    """`x`, `y`, `width` and `height`, in the picture's own pixels."""


@dataclass
class OcrPage:
    page: int
    text: str
    width: int | None = None
    height: int | None = None
    blocks: list[OcrBlock] = field(default_factory=list)


@dataclass
class OcrReply(Reply):
    text: str = ""
    """All the words, pages apart by an empty line."""
    pages: list[OcrPage] = field(default_factory=list)
    model: str | None = None
    """The model that read it, or the computer's own reader."""


@dataclass
class LabelItem:
    label: str | None = None
    score: float | None = None
    """How sure the model is, 0 to 1."""
    index: int | None = None
    """Where the label is in the ones you sent."""


@dataclass
class LabelReply(Reply):
    items: list[LabelItem] = field(default_factory=list)
    """What the model said, the likeliest first: `items[0]` is its pick."""
    model: str | None = None


@dataclass
class ImageReply(Reply):
    image: bytes = field(default=b"", repr=False)
    """The first picture's bytes, ready to write to a file."""
    mime_type: str | None = None
    seed: int | None = None
    revised_prompt: str | None = None


@dataclass
class VideoReply(Reply):
    id: str | None = None
    status: str | None = None


@dataclass
class SttReply(Reply):
    text: str = ""
    language: str | None = None


@dataclass
class TtsReply(Reply):
    audio: bytes = field(default=b"", repr=False)
    """The spoken words as a WAV file."""
    content_type: str = "audio/wav"


def _first(items: Any) -> dict[str, Any]:
    return (items or [{}])[0] or {}


def _b64(value: Any) -> bytes:
    return base64.b64decode(value) if isinstance(value, str) else b""


def _chat(body: dict[str, Any], ran_on: RanOn | None) -> Reply:
    choice = _first(body.get("choices"))
    message = choice.get("message") or {}
    return ChatReply(
        ran_on=ran_on,
        raw=body,
        text=message.get("content") or "",
        reasoning=message.get("reasoning_content"),
        finish_reason=choice.get("finish_reason"),
        model=body.get("model"),
        usage=body.get("usage"),
    )


def _embed(body: dict[str, Any], ran_on: RanOn | None) -> Reply:
    vectors = [d.get("embedding", []) for d in body.get("data") or []]
    return EmbedReply(ran_on=ran_on, raw=body, vectors=vectors, model=body.get("model"))


def _rerank(body: dict[str, Any], ran_on: RanOn | None) -> Reply:
    results = [RerankResult(int(r["index"]), float(r["relevance_score"])) for r in body.get("results") or []]
    return RerankReply(ran_on=ran_on, raw=body, results=results)


def _label(body: dict[str, Any], ran_on: RanOn | None) -> Reply:
    items = [LabelItem(i.get("label"), i.get("score"), i.get("index")) for i in body.get("items") or []]
    return LabelReply(ran_on=ran_on, raw=body, items=items, model=body.get("model"))


def _ocr(body: dict[str, Any], ran_on: RanOn | None) -> Reply:
    pages = [
        OcrPage(
            page=int(p["page"]),
            text=p.get("text") or "",
            width=p.get("width"),
            height=p.get("height"),
            blocks=[OcrBlock(b["text"], float(b["confidence"]), b["bounds"]) for b in p.get("blocks") or []],
        )
        for p in body.get("pages") or []
    ]
    return OcrReply(ran_on=ran_on, raw=body, text=body.get("text") or "", pages=pages, model=body.get("model"))


def _image(body: dict[str, Any], ran_on: RanOn | None) -> Reply:
    first = _first(body.get("data"))
    return ImageReply(
        ran_on=ran_on,
        raw=body,
        image=_b64(first.get("b64_json")),
        mime_type=first.get("mime_type"),
        seed=first.get("seed"),
        revised_prompt=first.get("revised_prompt") or body.get("revised_prompt"),
    )


def _video(body: dict[str, Any], ran_on: RanOn | None) -> Reply:
    return VideoReply(ran_on=ran_on, raw=body, id=body.get("id"), status=body.get("status"))


def _stt(body: dict[str, Any], ran_on: RanOn | None) -> Reply:
    return SttReply(ran_on=ran_on, raw=body, text=body.get("text") or "", language=body.get("language"))


def _tts(body: dict[str, Any], ran_on: RanOn | None) -> Reply:
    return TtsReply(ran_on=ran_on, raw=body, audio=_b64(body.get("audio")))


_PARSERS: dict[str, Callable[[dict[str, Any], RanOn | None], Reply]] = {
    "chat": _chat,
    "embed": _embed,
    "rerank": _rerank,
    "label": _label,
    "ocr": _ocr,
    "image": _image,
    "video": _video,
    "stt": _stt,
    "tts": _tts,
}


def parse_reply(type_: str, body: dict[str, Any], header_ran_on: RanOn | None) -> Reply:
    ran_on = RanOn.from_dict(body.get("ran_on")) or header_ran_on
    parse = _PARSERS.get(type_)
    return parse(body, ran_on) if parse else Reply(ran_on=ran_on, raw=body)


def parse_chunk(d: dict[str, Any]) -> ChatChunk:
    choice = (d.get("choices") or [{}])[0] if d.get("choices") else {}
    delta = choice.get("delta") or {}
    return ChatChunk(
        text=delta.get("content") or "",
        reasoning=delta.get("reasoning_content") or "",
        ran_on=RanOn.from_dict(d.get("ran_on")),
        finish_reason=choice.get("finish_reason"),
        raw=d,
    )
