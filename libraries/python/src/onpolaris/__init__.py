"""Client for Polar, the AI gateway of your own Polaris."""

from ._async import AsyncPolar, AsyncStream
from ._client import AUTO, Polar, Stream
from ._errors import (
    AuthenticationError,
    InvalidRequestError,
    LimitError,
    NotFoundError,
    PermissionDeniedError,
    PolarError,
    PolarTimeoutError,
    SchemaError,
    UnavailableError,
)
from ._types import (
    Answer,
    Embeddings,
    Images,
    Model,
    Part,
    Route,
    Speech,
    Tool,
    ToolCall,
    Transcription,
    Usage,
)

__all__ = [
    "AUTO",
    "Answer",
    "AsyncPolar",
    "AsyncStream",
    "AuthenticationError",
    "Embeddings",
    "Images",
    "InvalidRequestError",
    "LimitError",
    "Model",
    "NotFoundError",
    "Part",
    "PermissionDeniedError",
    "Polar",
    "PolarError",
    "PolarTimeoutError",
    "Route",
    "SchemaError",
    "Speech",
    "Stream",
    "Tool",
    "ToolCall",
    "Transcription",
    "UnavailableError",
    "Usage",
]
