"""The wire, without a server: real SSE bytes and real error bodies through the SDK's own reader."""

import json

import httpx
from ogai import AuthenticationError, ChatStream, EnginePinNotMetError, ModelNotInstalledError
from ogai.errors import error_from

RAN = {
    "runtime": "llama.cpp",
    "device": "cuda",
    "planned": {"runtime": "llama.cpp", "device": "cuda"},
    "fallback_from": [],
}


def sse(frames):
    return "".join(f"data: {json.dumps(f)}\r\n\r\n" for f in frames) + "data: [DONE]\n\n"


def test_stream_reads_whole_and_keeps_ran_on():
    frames = [
        {
            "object": "chat.completion.chunk",
            "choices": [{"index": 0, "delta": {"content": "Hel"}, "finish_reason": None}],
        },
        {
            "object": "chat.completion.chunk",
            "choices": [{"index": 0, "delta": {"content": "lo é"}, "finish_reason": "stop"}],
        },
        {"object": "chat.completion.chunk", "choices": [], "ran_on": RAN},
    ]
    response = httpx.Response(200, headers={"content-type": "text/event-stream"}, content=sse(frames).encode())
    stream = ChatStream(response)
    assert list(stream.text_stream()) == ["Hel", "lo é"]
    assert stream.text == "Hello é"
    assert stream.ran_on.runtime == "llama.cpp" and stream.ran_on.fallback_from == []


def test_headers_give_ran_on_for_audio():
    response = httpx.Response(
        200,
        headers={
            "x-ogai-ran-runtime": "onnxruntime",
            "x-ogai-ran-device": "cpu",
            "x-ogai-fallback-from": "onnxruntime/cuda",
            "x-ogai-fallback-reason": "No CUDA pack.",
        },
    )
    ran = ChatStream(response).ran_on
    assert ran.device == "cpu" and ran.fell_back and ran.fallback_from[0].reason == "No CUDA pack."


def test_errors_by_class():
    nm = error_from(
        409, {"error": {"message": "no image model", "code": "model_not_installed", "suggested_model": "sd-turbo"}}
    )
    assert isinstance(nm, ModelNotInstalledError) and nm.suggested_model == "sd-turbo"
    assert isinstance(error_from(409, {"error": {"message": "p", "type": "engine_pin_not_met"}}), EnginePinNotMetError)
    assert isinstance(error_from(401, {"error": {"message": "k"}}), AuthenticationError)
    assert (
        error_from(404, {"error": {"message": "File Not Found", "type": "not_found_error", "code": 404}}).code
        == "not_found_error"
    )
