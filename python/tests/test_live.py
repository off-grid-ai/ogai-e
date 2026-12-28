"""Live tests: a real OGAI-E server, no mocks. Point them at one with OGAI_BASE_URL (default: found
by itself on 17878, then 7878) and OGAI_API_KEY when it needs a key. Models come from the server's own list."""

import os

import pytest
from ogai import (
    AsyncOgai,
    AuthenticationError,
    ChatReply,
    ConnectionError,
    EmbedReply,
    ImageReply,
    Ogai,
    OgaiError,
    RanOn,
)

ogai = Ogai()
try:
    MODELS = ogai.models()
except ConnectionError:
    pytest.skip("no OGAI-E server is running; start `npx ogai-e` or Off Grid AI", allow_module_level=True)


def first(kind):
    return next(
        (m["id"] for m in MODELS if kind in (m.get("kind"), m.get("type")) and m.get("downloaded") is not False), None
    )


CHAT = first("chat")
EMBED = first("embedding") or first("embed")
IMAGE = os.environ.get("OGAI_TEST_IMAGE_MODEL") or first("image")


def assert_ran_on(ran):
    assert isinstance(ran, RanOn), "every reply says where it ran"
    assert ran.runtime and ran.device
    assert isinstance(ran.fallback_from, list)


def test_health_needs_no_key():
    health = Ogai(api_key="").health()
    assert health.get("openai_compatible") is True or health.get("status") == "ok"


def test_chat():
    reply = ogai.chat("Reply with the single word: pong", model=CHAT, params={"max_tokens": 400})
    assert isinstance(reply, ChatReply)
    assert reply.text or reply.reasoning
    assert_ran_on(reply.ran_on)


def test_chat_stream():
    stream = ogai.stream("Count from 1 to 5.", model=CHAT, params={"max_tokens": 400})
    pieces = sum(1 for chunk in stream if chunk.text or chunk.reasoning)
    assert pieces > 1, f"streamed in pieces ({pieces})"
    assert stream.text or stream.reasoning
    assert_ran_on(stream.ran_on)


def test_embed():
    reply = ogai.embed(["a red apple", "a green pear"], model=EMBED)
    assert isinstance(reply, EmbedReply)
    assert len(reply.vectors) == 2 and len(reply.vectors[0]) > 16
    assert isinstance(reply.vectors[0][0], float)
    assert_ran_on(reply.ran_on)


@pytest.mark.skipif(bool(os.environ.get("OGAI_TEST_SKIP_IMAGE")), reason="image tests are off for this server")
def test_image():
    steps = int(os.environ.get("OGAI_TEST_IMAGE_STEPS", "4"))
    reply = ogai.image("a lighthouse at dusk, oil painting", model=IMAGE, size="512x512", steps=steps)
    assert isinstance(reply, ImageReply)
    assert len(reply.image) > 1000
    assert reply.image[:4] == b"\x89PNG" or reply.image[:2] == b"\xff\xd8"
    assert_ran_on(reply.ran_on)


@pytest.mark.xfail(
    not os.environ.get("OGAI_TEST_FALLBACK_STRICT"),
    reason="ogai-e server: a moved preference is not listed in fallback_from yet",
    strict=False,
)
def test_fallback_says_why():
    device = os.environ.get("OGAI_TEST_MISSING_DEVICE", "npu")
    reply = ogai.chat("Say hi.", model=CHAT, provider={"prefer_devices": [device]}, params={"max_tokens": 16})
    assert_ran_on(reply.ran_on)
    assert reply.ran_on.fell_back, "the move is written down"
    assert reply.ran_on.fallback_from[0].reason


def test_impossible_pin_is_refused():
    device = os.environ.get("OGAI_TEST_IMPOSSIBLE_DEVICE", "ane")
    with pytest.raises(OgaiError) as info:
        ogai.chat("Say hi.", model=CHAT, device=device, params={"max_tokens": 8})
    assert 400 <= info.value.status < 500 and info.value.message


@pytest.mark.skipif(not os.environ.get("OGAI_API_KEY"), reason="server needs no key")
def test_wrong_key():
    with pytest.raises(AuthenticationError):
        Ogai(api_key="wrong-key").models()


def test_no_server():
    with pytest.raises(ConnectionError, match="npx ogai-e"):
        Ogai(base_url="http://127.0.0.1:9").chat("hi")


async def test_async_chat_and_stream():
    async with AsyncOgai() as client:
        reply = await client.chat("Reply with the single word: pong", model=CHAT, params={"max_tokens": 400})
        assert reply.text or reply.reasoning
        assert_ran_on(reply.ran_on)
        stream = await client.stream("Count from 1 to 5.", model=CHAT, params={"max_tokens": 400})
        pieces = [c async for c in stream if c.text or c.reasoning]
        assert len(pieces) > 1
        assert_ran_on(stream.ran_on)


async def test_async_embed():
    async with AsyncOgai() as client:
        reply = await client.embed("hello", model=EMBED)
        assert len(reply.vectors) == 1
        assert_ran_on(reply.ran_on)
