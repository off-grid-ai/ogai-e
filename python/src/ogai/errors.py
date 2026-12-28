"""Typed errors for every refusal docs/API.md names. Catch the class you care about; everything else is an
``OgaiError`` with the server's status, code and message."""

from __future__ import annotations

from typing import Any


class OgaiError(Exception):
    def __init__(self, message: str, status: int = 0, code: str = "error", body: dict[str, Any] | None = None):
        super().__init__(message)
        self.message = message
        self.status = status
        """HTTP status, or 0 when the server could not be reached."""
        self.code = code
        """model_not_installed, model_load_error, engine_pin_not_met..."""
        self.body = body


class ConnectionError(OgaiError):
    """No server answered. Off Grid AI is closed, or ``npx ogai-e`` is not running."""


class AuthenticationError(OgaiError):
    """401: the server wants an API key, or the one sent is wrong."""


class ModelNotInstalledError(OgaiError):
    """409 model_not_installed: no model of that type is here yet. ``suggested_model`` names one to get."""

    @property
    def suggested_model(self) -> str | None:
        b = self.body or {}
        return (b.get("error") or {}).get("suggested_model") or b.get("suggested_model")


class EnginePinNotMetError(OgaiError):
    """409 engine_pin_not_met: you pinned an engine or chip and it can't run there. Nothing ran elsewhere."""


class ModelLoadError(OgaiError):
    """500 model_load_error: the engine could not load the model on that chip."""


class ProRequiredError(OgaiError):
    """402 pro_required: this needs Off Grid AI Pro (video today)."""


class NoEngineError(OgaiError):
    """422: nothing on this machine can run the request as asked."""


class BadRequestError(OgaiError):
    """400: the request itself is wrong. The message says which field."""


def error_from(status: int, body: Any, text: str = "") -> OgaiError:
    b = body if isinstance(body, dict) else None
    e = (b or {}).get("error") or {}
    if not isinstance(e, dict):
        e = {"message": str(e)}

    def named(v: Any) -> str | None:
        return v if isinstance(v, str) and v else None

    code = named(e.get("code")) or named(e.get("type")) or ("authentication_error" if status == 401 else "error")
    message = e.get("message") or text or f"The server answered {status}."
    cls: type[OgaiError] = OgaiError
    if code == "model_not_installed":
        cls = ModelNotInstalledError
    elif code == "engine_pin_not_met":
        cls = EnginePinNotMetError
    elif code == "model_load_error":
        cls = ModelLoadError
    elif code == "pro_required" or status == 402:
        cls = ProRequiredError
    elif status == 401 or code == "authentication_error":
        cls = AuthenticationError
    elif status == 422:
        cls = NoEngineError
    elif status == 400:
        cls = BadRequestError
    return cls(message, status, code, b)
