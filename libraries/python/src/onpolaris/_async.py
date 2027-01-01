"""The same client for asyncio: each call runs on a worker thread."""

from __future__ import annotations

import asyncio
import inspect
from collections.abc import AsyncIterator, Callable
from typing import Any

from ._client import Polar, Stream
from ._types import Answer, Embeddings, Images, Model, Part, Speech, Transcription

def _on_loop(loop: asyncio.AbstractEventLoop) -> Callable[[Any], Any]:
    """Finish an async tool on the caller's own loop."""

    def resolve(result: Any) -> Any:
        if inspect.iscoroutine(result):
            return asyncio.run_coroutine_threadsafe(result, loop).result()
        return result

    return resolve

class AsyncStream:
    """An answer as it is written: ``async for`` once, then ``await final()``."""

    def __init__(self, stream: Stream) -> None:
        self._stream = stream
        self._parts: AsyncIterator[Part] | None = None

    def __aiter__(self) -> AsyncIterator[Part]:
        self._parts = self._read()
        return self._parts

    async def _read(self) -> AsyncIterator[Part]:
        parts = iter(self._stream)
        while True:
            part = await asyncio.to_thread(lambda: next(parts, None))
            if part is None:
                return
            yield part

    async def final(self) -> Answer:
        if self._parts is None:
            async for _ in self:
                pass
        return self._stream.final()

class AsyncPolar:
    """``Polar`` for asyncio. Takes the same arguments."""

    def __init__(self, *args: Any, **options: Any) -> None:
        self._polar = Polar(*args, **options)

    @property
    def base_url(self) -> str:
        return self._polar.base_url

    async def text(self, prompt: str, **options: Any) -> str:
        return (await self.chat(prompt=prompt, **options)).text

    async def chat(self, **params: Any) -> Answer:
        resolve = _on_loop(asyncio.get_running_loop())
        return await asyncio.to_thread(self._polar.chat, resolve=resolve, **params)

    async def object(self, schema: Any, **params: Any) -> Answer:
        return await self.chat(schema=schema, **params)

    def stream(self, **params: Any) -> AsyncStream:
        resolve = _on_loop(asyncio.get_running_loop())
        return AsyncStream(self._polar.stream(resolve=resolve, **params))

    async def models(self) -> list[Model]:
        return await asyncio.to_thread(self._polar.models)

    async def embed(self, input: str | list[str], **options: Any) -> Embeddings:
        return await asyncio.to_thread(self._polar.embed, input, **options)

    async def image(self, prompt: str, **options: Any) -> Images:
        return await asyncio.to_thread(self._polar.image, prompt, **options)

    async def speech(self, input: str, **options: Any) -> Speech:
        return await asyncio.to_thread(self._polar.speech, input, **options)

    async def transcribe(self, audio: bytes, **options: Any) -> Transcription:
        return await asyncio.to_thread(self._polar.transcribe, audio, **options)
