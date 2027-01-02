"""The OGAI-E client, sync (``Ogai``) and async (``AsyncOgai``).

from ogai import Ogai
ogai = Ogai()
print(ogai.chat("Write a haiku about rain").text)
"""

from __future__ import annotations

import base64
import json
import os
from collections.abc import AsyncIterator, Iterator, Sequence
from typing import Any, TypeVar

import httpx

from .errors import ConnectionError, OgaiError, error_from
from .types import (
    ChatChunk,
    ChatReply,
    EmbedReply,
    ImageReply,
    LabelReply,
    Message,
    OcrReply,
    Provider,
    RanOn,
    Reply,
    RerankReply,
    RunRequest,
    SttReply,
    TtsReply,
    VideoReply,
    parse_chunk,
    parse_reply,
)

GATEWAY_DEFAULT_PORT = 17878
"""@ogai/router's GATEWAY_DEFAULT_PORT."""

DEFAULT_BASE_URL = f"http://127.0.0.1:{GATEWAY_DEFAULT_PORT}"
"""Where ``npx ogai-e`` listens."""

APP_BASE_URL = "http://127.0.0.1:7878"
"""Where the Off Grid AI app's local API listens. Tried next when nothing answers on the first."""

DEFAULT_TIMEOUT = 600.0
# A download takes as long as it takes, once the server is there.
WHILE_IT_DOWNLOADS = httpx.Timeout(None, connect=10.0)
"""Ten minutes: a first picture or a cold model can take a while."""

Prompt = str | Sequence[Message]


def _messages(prompt: Prompt) -> list[Message]:
    return [{"role": "user", "content": prompt}] if isinstance(prompt, str) else list(prompt)


def _clean(url: str) -> str:
    base = url.rstrip("/")
    return base[:-3] if base.endswith("/v1") else base


def _candidates(url: str | None) -> list[str]:
    chosen = url or os.environ.get("OGAI_BASE_URL")
    return [_clean(chosen)] if chosen else [DEFAULT_BASE_URL, APP_BASE_URL]


def _headers(api_key: str | None, extra: dict[str, str] | None) -> dict[str, str]:
    key = api_key if api_key is not None else os.environ.get("OGAI_API_KEY")
    headers = {"accept": "application/json, text/event-stream, */*", **(extra or {})}
    if key:
        headers["authorization"] = f"Bearer {key}"
    return headers


def _page_input(image: bytes | None, pdf: bytes | None, pages: Sequence[int], detail: str) -> dict[str, Any]:
    sent = {"image": image, "pdf": pdf}
    files = {name: base64.b64encode(data).decode() for name, data in sent.items() if data is not None}
    return {**files, "detail": detail, **({"pages": list(pages)} if pages else {})}


def _request(
    type_: str,
    input_: dict[str, Any],
    *,
    model: str | None,
    engine: str | None,
    device: str | None,
    provider: Provider | dict[str, Any] | None,
    params: dict[str, Any] | None,
    stream: bool = False,
) -> RunRequest:
    return RunRequest(
        type=type_,  # type: ignore[arg-type]
        input=input_,
        model=model,
        engine=engine,
        device=device,
        provider=provider,
        params=params,
        stream=stream,
    )


def _raise_for(response: httpx.Response) -> None:
    if response.is_success:
        return
    text = response.text
    try:
        body = json.loads(text)
    except ValueError:
        body = None
    raise error_from(response.status_code, body, text)


def _read(type_: str, response: httpx.Response) -> Reply:
    header_ran_on = RanOn.from_headers(response.headers)
    content_type = response.headers.get("content-type", "")
    if "json" not in content_type:
        return TtsReply(ran_on=header_ran_on, raw={}, audio=response.content, content_type=content_type)
    return parse_reply(type_, response.json(), header_ran_on)


def _sse_payloads(lines: Iterator[str]) -> Iterator[str]:
    data: list[str] = []
    for line in lines:
        if line.startswith("data:"):
            data.append(line[6:] if line.startswith("data: ") else line[5:])
        elif line.strip() == "" and data:
            payload = "\n".join(data)
            data = []
            if payload == "[DONE]":
                return
            yield payload
    if data and "\n".join(data) != "[DONE]":
        yield "\n".join(data)


def _chunk(payload: str) -> ChatChunk | None:
    try:
        d = json.loads(payload)
    except ValueError:
        return None
    if d.get("error"):
        raise error_from(500, d)
    return parse_chunk(d)


_R = TypeVar("_R")


def _as(kind: type[_R], reply: object) -> _R:
    """The reply as the type its helper promises, or a clear error when the server sent something else."""
    if not isinstance(reply, kind):
        raise OgaiError(f"Expected a {kind.__name__} from the server, got {type(reply).__name__}.", 500, "bad_reply")
    return reply


def _connection_error(base: str, cause: Exception) -> ConnectionError:
    if isinstance(cause, httpx.TimeoutException):
        return ConnectionError(f"No answer from {base} in time.")
    return ConnectionError(f"Nothing is answering at {base}. Run `npx ogai-e`, or open Off Grid AI, then try again.")


class ChatStream:
    """A streamed chat. Iterate it for each ``ChatChunk``, or ``text_stream()`` for just the words. Once it
    ends, ``ran_on`` says where the whole reply ran and ``text`` holds everything it said."""

    def __init__(self, response: httpx.Response):
        self._response = response
        self.ran_on: RanOn | None = RanOn.from_headers(response.headers)
        self.text = ""
        self.reasoning = ""

    def __iter__(self) -> Iterator[ChatChunk]:
        try:
            for payload in _sse_payloads(self._response.iter_lines()):
                chunk = _chunk(payload)
                if chunk is None:
                    continue
                if chunk.ran_on:
                    self.ran_on = chunk.ran_on
                self.text += chunk.text
                self.reasoning += chunk.reasoning
                yield chunk
        finally:
            self._response.close()

    def text_stream(self) -> Iterator[str]:
        for chunk in self:
            if chunk.text:
                yield chunk.text

    def final(self) -> str:
        for _ in self:
            pass
        return self.text

    def close(self) -> None:
        self._response.close()

    def __enter__(self) -> ChatStream:
        return self

    def __exit__(self, *_: Any) -> None:
        self.close()


class AsyncChatStream:
    """The async twin of ``ChatStream``: ``async for chunk in stream``."""

    def __init__(self, response: httpx.Response):
        self._response = response
        self.ran_on: RanOn | None = RanOn.from_headers(response.headers)
        self.text = ""
        self.reasoning = ""

    async def __aiter__(self) -> AsyncIterator[ChatChunk]:
        try:
            data: list[str] = []
            async for line in self._response.aiter_lines():
                if line.startswith("data:"):
                    data.append(line[6:] if line.startswith("data: ") else line[5:])
                    continue
                if line.strip() or not data:
                    continue
                payload, data = "\n".join(data), []
                if payload == "[DONE]":
                    break
                chunk = _chunk(payload)
                if chunk is None:
                    continue
                if chunk.ran_on:
                    self.ran_on = chunk.ran_on
                self.text += chunk.text
                self.reasoning += chunk.reasoning
                yield chunk
        finally:
            await self._response.aclose()

    async def text_stream(self) -> AsyncIterator[str]:
        async for chunk in self:
            if chunk.text:
                yield chunk.text

    async def final(self) -> str:
        async for _ in self:
            pass
        return self.text

    async def aclose(self) -> None:
        await self._response.aclose()

    async def __aenter__(self) -> AsyncChatStream:
        return self

    async def __aexit__(self, *_: Any) -> None:
        await self.aclose()


class _Base:
    def __init__(
        self,
        base_url: str | None = None,
        api_key: str | None = None,
        timeout: float = DEFAULT_TIMEOUT,
        headers: dict[str, str] | None = None,
    ):
        self._candidates = _candidates(base_url)
        self.base_url = self._candidates[0]
        """The address in use. Without a set address it moves to the app's port once 17878 doesn't answer."""
        self._headers = _headers(api_key, headers)
        self._timeout = timeout


class Ogai(_Base):
    """The sync client. One ``run()`` for every kind of AI, plus a short helper for each.

    ``base_url`` defaults to OGAI_BASE_URL; without it, ``npx ogai-e`` on http://127.0.0.1:17878, then the
    Off Grid AI app on http://127.0.0.1:7878, whichever answers first. ``api_key`` defaults to OGAI_API_KEY.
    """

    def __init__(
        self,
        base_url: str | None = None,
        api_key: str | None = None,
        timeout: float = DEFAULT_TIMEOUT,
        headers: dict[str, str] | None = None,
        http_client: httpx.Client | None = None,
    ):
        super().__init__(base_url, api_key, timeout, headers)
        self._http = http_client or httpx.Client(timeout=timeout)

    def close(self) -> None:
        self._http.close()

    def __enter__(self) -> Ogai:
        return self

    def __exit__(self, *_: Any) -> None:
        self.close()

    def _send(
        self,
        method: str,
        path: str,
        body: Any = None,
        stream: bool = False,
        timeout: httpx.Timeout | None = None,
    ) -> httpx.Response:
        while True:
            request = self._http.build_request(
                method, self.base_url + path, json=body, headers=self._headers, timeout=timeout or self._timeout
            )
            try:
                response = self._http.send(request, stream=stream)
                break
            except httpx.TransportError as cause:
                if isinstance(cause, httpx.ConnectError) and len(self._candidates) > 1:
                    self._candidates.pop(0)
                    self.base_url = self._candidates[0]
                    continue
                raise _connection_error(self.base_url, cause) from cause
        if stream and not response.is_success:
            response.read()
        _raise_for(response)
        return response

    # The one call

    def run(self, request: RunRequest | dict[str, Any]) -> Any:
        """Run any kind of AI through POST /v1/run. Returns the reply for its type, or a ``ChatStream``."""
        body = request.to_dict() if isinstance(request, RunRequest) else dict(request)
        type_ = str(body.get("type"))
        if body.get("stream"):
            if type_ != "chat":
                raise OgaiError("Streaming is for chat.", 400, "bad_request")
            return ChatStream(self._send("POST", "/v1/run", body, stream=True))
        return _read(type_, self._send("POST", "/v1/run", body))

    # Helpers, one per kind

    def chat(
        self,
        prompt: Prompt,
        *,
        model: str | None = None,
        engine: str | None = None,
        device: str | None = None,
        provider: Provider | dict[str, Any] | None = None,
        params: dict[str, Any] | None = None,
    ) -> ChatReply:
        """Ask a chat or vision model. A string is one user message."""
        return _as(
            ChatReply,
            self.run(
                _request(
                    "chat",
                    {"messages": _messages(prompt)},
                    model=model,
                    engine=engine,
                    device=device,
                    provider=provider,
                    params=params,
                )
            ),
        )

    def stream(
        self,
        prompt: Prompt,
        *,
        model: str | None = None,
        engine: str | None = None,
        device: str | None = None,
        provider: Provider | dict[str, Any] | None = None,
        params: dict[str, Any] | None = None,
    ) -> ChatStream:
        """A chat that streams: ``for words in ogai.stream("hi").text_stream(): ...``"""
        return _as(
            ChatStream,
            self.run(
                _request(
                    "chat",
                    {"messages": _messages(prompt)},
                    model=model,
                    engine=engine,
                    device=device,
                    provider=provider,
                    params=params,
                    stream=True,
                )
            ),
        )

    def embed(
        self,
        input: str | Sequence[str],
        *,
        model: str | None = None,
        engine: str | None = None,
        device: str | None = None,
        provider: Provider | dict[str, Any] | None = None,
        params: dict[str, Any] | None = None,
    ) -> EmbedReply:
        """Turn text into vectors. ``vectors[i]`` belongs to the i-th text."""
        value = input if isinstance(input, str) else list(input)
        return _as(
            EmbedReply,
            self.run(
                _request(
                    "embed",
                    {"input": value},
                    model=model,
                    engine=engine,
                    device=device,
                    provider=provider,
                    params=params,
                )
            ),
        )

    def rerank(
        self,
        query: str,
        documents: Sequence[str],
        *,
        top_n: int | None = None,
        model: str | None = None,
        engine: str | None = None,
        device: str | None = None,
        provider: Provider | dict[str, Any] | None = None,
        params: dict[str, Any] | None = None,
    ) -> RerankReply:
        """Order documents by how well they answer a question."""
        input_: dict[str, Any] = {"query": query, "documents": list(documents)}
        if top_n:
            input_["top_n"] = top_n
        return _as(
            RerankReply,
            self.run(
                _request("rerank", input_, model=model, engine=engine, device=device, provider=provider, params=params)
            ),
        )

    def label(
        self,
        question: str,
        labels: Sequence[str],
        *,
        text: str | None = None,
        model: str | None = None,
        engine: str | None = None,
        device: str | None = None,
        provider: Provider | dict[str, Any] | None = None,
        params: dict[str, Any] | None = None,
    ) -> LabelReply:
        """Let a small model decide: it picks one of `labels`, and scores each. `items[0]` is its pick."""
        input_: dict[str, Any] = {"question": question, "labels": list(labels)}
        if text:
            input_["text"] = text
        return _as(
            LabelReply,
            self.run(
                _request("label", input_, model=model, engine=engine, device=device, provider=provider, params=params)
            ),
        )

    def ocr(
        self,
        image: bytes | None = None,
        *,
        pdf: bytes | None = None,
        pages: Sequence[int] = (),
        detail: str = "lines",
        model: str | None = None,
        engine: str | None = None,
        device: str | None = None,
        provider: Provider | dict[str, Any] | None = None,
        params: dict[str, Any] | None = None,
    ) -> OcrReply:
        """Read the words in a picture or a PDF, with where each stands. Without a model the best reader here is used."""
        input_ = _page_input(image, pdf, pages, detail)
        return _as(
            OcrReply,
            self.run(
                _request("ocr", input_, model=model, engine=engine, device=device, provider=provider, params=params)
            ),
        )

    def image(
        self,
        prompt: str,
        *,
        model: str | None = None,
        engine: str | None = None,
        device: str | None = None,
        provider: Provider | dict[str, Any] | None = None,
        params: dict[str, Any] | None = None,
        **settings: Any,
    ) -> ImageReply:
        """Make a picture. ``image`` holds its bytes. Settings: size="1024x1024", steps, seed, negative_prompt."""
        return _as(
            ImageReply,
            self.run(
                _request(
                    "image",
                    {"prompt": prompt, **settings},
                    model=model,
                    engine=engine,
                    device=device,
                    provider=provider,
                    params=params,
                )
            ),
        )

    def video(
        self,
        prompt: str,
        *,
        model: str | None = None,
        engine: str | None = None,
        device: str | None = None,
        provider: Provider | dict[str, Any] | None = None,
        params: dict[str, Any] | None = None,
        **settings: Any,
    ) -> VideoReply:
        """Make a short clip from words (Off Grid AI Pro)."""
        return _as(
            VideoReply,
            self.run(
                _request(
                    "video",
                    {"prompt": prompt, **settings},
                    model=model,
                    engine=engine,
                    device=device,
                    provider=provider,
                    params=params,
                )
            ),
        )

    def transcribe(
        self,
        audio: bytes,
        *,
        filename: str = "audio.wav",
        language: str | None = None,
        model: str | None = None,
        engine: str | None = None,
        device: str | None = None,
        provider: Provider | dict[str, Any] | None = None,
        params: dict[str, Any] | None = None,
    ) -> SttReply:
        """Turn a recording into text. Pass the file's bytes and its name, so the format is known."""
        input_: dict[str, Any] = {"audio": base64.b64encode(audio).decode(), "filename": filename}
        if language:
            input_["language"] = language
        return _as(
            SttReply,
            self.run(
                _request("stt", input_, model=model, engine=engine, device=device, provider=provider, params=params)
            ),
        )

    def speak(
        self,
        text: str,
        *,
        voice: str | None = None,
        model: str | None = None,
        engine: str | None = None,
        device: str | None = None,
        provider: Provider | dict[str, Any] | None = None,
        params: dict[str, Any] | None = None,
    ) -> TtsReply:
        """Speak words aloud. ``audio`` is a WAV file."""
        input_: dict[str, Any] = {"input": text}
        if voice:
            input_["voice"] = voice
        return _as(
            TtsReply,
            self.run(
                _request("tts", input_, model=model, engine=engine, device=device, provider=provider, params=params)
            ),
        )

    def models(self) -> list[dict[str, Any]]:
        """Every model the server can run, with its type."""
        data: list[dict[str, Any]] = self._send("GET", "/v1/models").json().get("data", [])
        return data

    def pull(self, model: str, *, checkpoint: str | None = None, recipe: str | None = None) -> None:
        """Get a model ready ahead of time. A catalog name downloads it. ``checkpoint`` and ``recipe`` add your own:
        ``org/repo:file.gguf`` on Hugging Face, or the path of a file already on the server's disk."""
        source = {"checkpoint": checkpoint, "recipe": recipe}
        body = {"model": model, **{k: v for k, v in source.items() if v}}
        self._send("POST", "/v1/models/pull", body, timeout=WHILE_IT_DOWNLOADS)

    def load(self, model: str, **settings: Any) -> None:
        """Load a model now, set up your way: ``context=16384, kv_cache="q8_0"``. docs/API.md lists the settings, and
        they stay with the model, so it comes back the same after a restart."""
        self._send("POST", "/v1/models/load", {"model": model, **settings})

    def unload(self, model: str | None = None) -> None:
        """Give a model's memory back, or every model's when you name none. It loads again on its next request."""
        self._send("POST", "/v1/models/unload", {"model": model} if model else {})

    def health(self) -> dict[str, Any]:
        """Is the server up, and what can it do? Needs no key."""
        health: dict[str, Any] = self._send("GET", "/health").json()
        return health


class AsyncOgai(_Base):
    """The async client: the same calls as ``Ogai``, awaited."""

    def __init__(
        self,
        base_url: str | None = None,
        api_key: str | None = None,
        timeout: float = DEFAULT_TIMEOUT,
        headers: dict[str, str] | None = None,
        http_client: httpx.AsyncClient | None = None,
    ):
        super().__init__(base_url, api_key, timeout, headers)
        self._http = http_client or httpx.AsyncClient(timeout=timeout)

    async def aclose(self) -> None:
        await self._http.aclose()

    async def __aenter__(self) -> AsyncOgai:
        return self

    async def __aexit__(self, *_: Any) -> None:
        await self.aclose()

    async def _send(
        self,
        method: str,
        path: str,
        body: Any = None,
        stream: bool = False,
        timeout: httpx.Timeout | None = None,
    ) -> httpx.Response:
        while True:
            request = self._http.build_request(
                method, self.base_url + path, json=body, headers=self._headers, timeout=timeout or self._timeout
            )
            try:
                response = await self._http.send(request, stream=stream)
                break
            except httpx.TransportError as cause:
                if isinstance(cause, httpx.ConnectError) and len(self._candidates) > 1:
                    self._candidates.pop(0)
                    self.base_url = self._candidates[0]
                    continue
                raise _connection_error(self.base_url, cause) from cause
        if stream and not response.is_success:
            await response.aread()
        _raise_for(response)
        return response

    async def run(self, request: RunRequest | dict[str, Any]) -> Any:
        body = request.to_dict() if isinstance(request, RunRequest) else dict(request)
        type_ = str(body.get("type"))
        if body.get("stream"):
            if type_ != "chat":
                raise OgaiError("Streaming is for chat.", 400, "bad_request")
            return AsyncChatStream(await self._send("POST", "/v1/run", body, stream=True))
        return _read(type_, await self._send("POST", "/v1/run", body))

    async def chat(
        self,
        prompt: Prompt,
        *,
        model: str | None = None,
        engine: str | None = None,
        device: str | None = None,
        provider: Provider | dict[str, Any] | None = None,
        params: dict[str, Any] | None = None,
    ) -> ChatReply:
        return _as(
            ChatReply,
            await self.run(
                _request(
                    "chat",
                    {"messages": _messages(prompt)},
                    model=model,
                    engine=engine,
                    device=device,
                    provider=provider,
                    params=params,
                )
            ),
        )

    async def stream(
        self,
        prompt: Prompt,
        *,
        model: str | None = None,
        engine: str | None = None,
        device: str | None = None,
        provider: Provider | dict[str, Any] | None = None,
        params: dict[str, Any] | None = None,
    ) -> AsyncChatStream:
        return _as(
            AsyncChatStream,
            await self.run(
                _request(
                    "chat",
                    {"messages": _messages(prompt)},
                    model=model,
                    engine=engine,
                    device=device,
                    provider=provider,
                    params=params,
                    stream=True,
                )
            ),
        )

    async def embed(
        self,
        input: str | Sequence[str],
        *,
        model: str | None = None,
        engine: str | None = None,
        device: str | None = None,
        provider: Provider | dict[str, Any] | None = None,
        params: dict[str, Any] | None = None,
    ) -> EmbedReply:
        value = input if isinstance(input, str) else list(input)
        return _as(
            EmbedReply,
            await self.run(
                _request(
                    "embed",
                    {"input": value},
                    model=model,
                    engine=engine,
                    device=device,
                    provider=provider,
                    params=params,
                )
            ),
        )

    async def rerank(
        self,
        query: str,
        documents: Sequence[str],
        *,
        top_n: int | None = None,
        model: str | None = None,
        engine: str | None = None,
        device: str | None = None,
        provider: Provider | dict[str, Any] | None = None,
        params: dict[str, Any] | None = None,
    ) -> RerankReply:
        input_: dict[str, Any] = {"query": query, "documents": list(documents)}
        if top_n:
            input_["top_n"] = top_n
        return _as(
            RerankReply,
            await self.run(
                _request("rerank", input_, model=model, engine=engine, device=device, provider=provider, params=params)
            ),
        )

    async def label(
        self,
        question: str,
        labels: Sequence[str],
        *,
        text: str | None = None,
        model: str | None = None,
        engine: str | None = None,
        device: str | None = None,
        provider: Provider | dict[str, Any] | None = None,
        params: dict[str, Any] | None = None,
    ) -> LabelReply:
        input_: dict[str, Any] = {"question": question, "labels": list(labels)}
        if text:
            input_["text"] = text
        return _as(
            LabelReply,
            await self.run(
                _request("label", input_, model=model, engine=engine, device=device, provider=provider, params=params)
            ),
        )

    async def ocr(
        self,
        image: bytes | None = None,
        *,
        pdf: bytes | None = None,
        pages: Sequence[int] = (),
        detail: str = "lines",
        model: str | None = None,
        engine: str | None = None,
        device: str | None = None,
        provider: Provider | dict[str, Any] | None = None,
        params: dict[str, Any] | None = None,
    ) -> OcrReply:
        """Read the words in a picture or a PDF, with where each stands. Without a model the best reader here is used."""
        input_ = _page_input(image, pdf, pages, detail)
        return _as(
            OcrReply,
            await self.run(
                _request("ocr", input_, model=model, engine=engine, device=device, provider=provider, params=params)
            ),
        )

    async def image(
        self,
        prompt: str,
        *,
        model: str | None = None,
        engine: str | None = None,
        device: str | None = None,
        provider: Provider | dict[str, Any] | None = None,
        params: dict[str, Any] | None = None,
        **settings: Any,
    ) -> ImageReply:
        return _as(
            ImageReply,
            await self.run(
                _request(
                    "image",
                    {"prompt": prompt, **settings},
                    model=model,
                    engine=engine,
                    device=device,
                    provider=provider,
                    params=params,
                )
            ),
        )

    async def video(
        self,
        prompt: str,
        *,
        model: str | None = None,
        engine: str | None = None,
        device: str | None = None,
        provider: Provider | dict[str, Any] | None = None,
        params: dict[str, Any] | None = None,
        **settings: Any,
    ) -> VideoReply:
        return _as(
            VideoReply,
            await self.run(
                _request(
                    "video",
                    {"prompt": prompt, **settings},
                    model=model,
                    engine=engine,
                    device=device,
                    provider=provider,
                    params=params,
                )
            ),
        )

    async def transcribe(
        self,
        audio: bytes,
        *,
        filename: str = "audio.wav",
        language: str | None = None,
        model: str | None = None,
        engine: str | None = None,
        device: str | None = None,
        provider: Provider | dict[str, Any] | None = None,
        params: dict[str, Any] | None = None,
    ) -> SttReply:
        input_: dict[str, Any] = {"audio": base64.b64encode(audio).decode(), "filename": filename}
        if language:
            input_["language"] = language
        return _as(
            SttReply,
            await self.run(
                _request("stt", input_, model=model, engine=engine, device=device, provider=provider, params=params)
            ),
        )

    async def speak(
        self,
        text: str,
        *,
        voice: str | None = None,
        model: str | None = None,
        engine: str | None = None,
        device: str | None = None,
        provider: Provider | dict[str, Any] | None = None,
        params: dict[str, Any] | None = None,
    ) -> TtsReply:
        input_: dict[str, Any] = {"input": text}
        if voice:
            input_["voice"] = voice
        return _as(
            TtsReply,
            await self.run(
                _request("tts", input_, model=model, engine=engine, device=device, provider=provider, params=params)
            ),
        )

    async def models(self) -> list[dict[str, Any]]:
        data: list[dict[str, Any]] = (await self._send("GET", "/v1/models")).json().get("data", [])
        return data

    async def pull(self, model: str, *, checkpoint: str | None = None, recipe: str | None = None) -> None:
        """Get a model ready ahead of time. A catalog name downloads it. ``checkpoint`` and ``recipe`` add your own:
        ``org/repo:file.gguf`` on Hugging Face, or the path of a file already on the server's disk."""
        source = {"checkpoint": checkpoint, "recipe": recipe}
        body = {"model": model, **{k: v for k, v in source.items() if v}}
        await self._send("POST", "/v1/models/pull", body, timeout=WHILE_IT_DOWNLOADS)

    async def load(self, model: str, **settings: Any) -> None:
        """Load a model now, set up your way: ``context=16384, kv_cache="q8_0"``. docs/API.md lists the settings, and
        they stay with the model, so it comes back the same after a restart."""
        await self._send("POST", "/v1/models/load", {"model": model, **settings})

    async def unload(self, model: str | None = None) -> None:
        """Give a model's memory back, or every model's when you name none. It loads again on its next request."""
        await self._send("POST", "/v1/models/unload", {"model": model} if model else {})

    async def health(self) -> dict[str, Any]:
        health: dict[str, Any] = (await self._send("GET", "/health")).json()
        return health
