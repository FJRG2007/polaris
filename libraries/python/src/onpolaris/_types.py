from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

@dataclass
class Tool:
    """A function the model may call. Without ``run`` the call is returned to you."""

    name: str
    description: str = ""
    #: A JSON Schema, or a Pydantic model class.
    parameters: Any = None
    run: Callable[..., Any] | None = None

@dataclass
class ToolCall:
    id: str
    name: str
    #: As the model wrote them.
    arguments: str

@dataclass
class Usage:
    input_tokens: int
    output_tokens: int
    total_tokens: int

@dataclass
class Route:
    """Who answered, as far as the server says."""

    model: str | None = None
    provider: str | None = None
    #: Steps refused before the one that answered.
    fallbacks: int | None = None

@dataclass
class Answer:
    text: str = ""
    reasoning: str = ""
    finish_reason: str = "stop"
    #: Calls the model made that were not run here.
    tool_calls: list[ToolCall] = field(default_factory=list)
    usage: Usage | None = None
    #: The conversation including this answer, ready to continue.
    messages: list[dict[str, Any]] = field(default_factory=list)
    model: str | None = None
    provider: str | None = None
    fallbacks: int | None = None
    #: The validated value, when a schema was given.
    object: Any = None

@dataclass
class Part:
    """A piece of a streamed answer.

    ``type`` is ``text``, ``reasoning``, ``tool-call``, ``tool-result`` or ``finish``.
    """

    type: str
    text: str = ""
    call: ToolCall | None = None
    result: str = ""
    answer: Answer | None = None

@dataclass
class Model:
    id: str
    name: str
    owned_by: str

@dataclass
class Embeddings(Route):
    embeddings: list[list[float]] = field(default_factory=list)
    usage: Usage | None = None

@dataclass
class Images(Route):
    images: list[bytes] = field(default_factory=list)

@dataclass
class Speech(Route):
    audio: bytes = b""
    media_type: str = "application/octet-stream"

@dataclass
class Transcription(Route):
    text: str = ""
    language: str | None = None
    duration: float | None = None
    segments: list[dict[str, Any]] = field(default_factory=list)
