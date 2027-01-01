from __future__ import annotations

import base64
import http.client
import json
import uuid
from collections.abc import Callable, Generator, Iterator, Sequence
from email.message import Message
from typing import Any

from ._errors import (
    InvalidRequestError,
    LimitError,
    NotFoundError,
    PermissionDeniedError,
    PolarError,
    PolarTimeoutError,
    SchemaError,
    UnavailableError,
    error_for,
)
from ._schema import check, json_schema_of, parse_json
from ._transport import Transport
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

AUTO = "auto"
Messages = list[dict[str, Any]]
Models = str | Sequence[str] | None

def route_of(headers: Message, echoed: str | None = None) -> Route:
    """The gateway's headers, else the older routing ones, else the id echoed back."""
    via = headers.get("x-routed-via") or ""
    provider, slash, model = via.partition("/")
    count = headers.get("x-polar-fallbacks") or headers.get("x-fallback-attempts") or ""
    return Route(
        model=headers.get("x-polar-model")
        or (model if slash else None)
        or (echoed if echoed != AUTO else None),
        provider=headers.get("x-polar-provider") or (provider if slash else None),
        fallbacks=int(count) if count.isdigit() else None,
    )

def _usage(raw: Any) -> Usage | None:
    if not isinstance(raw, dict):
        return None
    given = int(raw.get("prompt_tokens") or 0)
    made = int(raw.get("completion_tokens") or 0)
    return Usage(given, made, int(raw.get("total_tokens") or given + made))

def _add(total: Usage | None, more: Usage | None) -> Usage | None:
    if total is None or more is None:
        return more or total
    return Usage(
        total.input_tokens + more.input_tokens,
        total.output_tokens + more.output_tokens,
        total.total_tokens + more.total_tokens,
    )

def _worth_next(error: PolarError) -> bool:
    """Whether another model of the list might answer what this one did not."""
    if isinstance(
        error,
        (UnavailableError, LimitError, NotFoundError, PermissionDeniedError, PolarTimeoutError),
    ):
        return True
    return isinstance(error, InvalidRequestError) and error.code in (
        "context_length_exceeded",
        "no_tool_model",
        "no_vision_model",
    )

def _wire_call(call: ToolCall) -> dict[str, Any]:
    function = {"name": call.name, "arguments": call.arguments}
    return {"id": call.id, "type": "function", "function": function}

def _calls(raw: Any) -> list[ToolCall]:
    out = []
    for entry in raw or []:
        function = entry.get("function") or {}
        out.append(
            ToolCall(entry.get("id") or "", function.get("name") or "", function.get("arguments") or "")
        )
    return out

class Stream:
    """An answer as it is written: iterate it once, then read ``final()``."""

    def __init__(self, parts: Generator[Part, None, Answer]) -> None:
        self._parts = parts
        self._answer: Answer | None = None
        self._taken = False

    def __iter__(self) -> Iterator[Part]:
        if self._taken:
            raise RuntimeError("This stream is already being read.")
        self._taken = True
        return self._read()

    def _read(self) -> Iterator[Part]:
        try:
            for part in self._parts:
                if part.type == "finish":
                    self._answer = part.answer
                yield part
        finally:
            # Leaving the loop early also closes the request.
            self._parts.close()

    def final(self) -> Answer:
        """The whole answer, reading the stream first if nobody has."""
        if not self._taken:
            for _ in self:
                pass
        if self._answer is None:
            raise UnavailableError("The stream was stopped before it finished.")
        return self._answer

    def close(self) -> None:
        self._parts.close()

class Polar:
    """A client for Polar, the AI gateway of your own Polaris."""

    def __init__(
        self,
        base_url: str | None = None,
        api_key: str | None = None,
        *,
        model: Models = None,
        tags: dict[str, str] | None = None,
        timeout: float = 120.0,
        max_retries: int = 2,
        headers: dict[str, str] | None = None,
    ) -> None:
        self._transport = Transport(
            base_url, api_key, timeout=timeout, max_retries=max_retries, headers=headers
        )
        self._model = model
        self._tags = dict(tags or {})

    @property
    def base_url(self) -> str:
        return self._transport.base_url

    def text(self, prompt: str, **options: Any) -> str:
        """One question, the answer's text."""
        return self.chat(prompt=prompt, **options).text

    def chat(self, **params: Any) -> Answer:
        """One answer, with tools run and a schema checked when given."""
        steps = self._run(streaming=False, **params)
        while True:
            try:
                next(steps)
            except StopIteration as done:
                answer: Answer = done.value
                return answer

    def object(self, schema: Any, **params: Any) -> Answer:
        """A value that fits ``schema``, in ``.object``."""
        return self.chat(schema=schema, **params)

    def stream(self, **params: Any) -> Stream:
        return Stream(self._run(streaming=True, **params))

    def _run(
        self,
        *,
        streaming: bool,
        prompt: str | None = None,
        messages: Messages | None = None,
        system: str | None = None,
        model: Models = None,
        tools: Sequence[Tool] = (),
        tool_choice: Any = None,
        max_steps: int = 8,
        schema: Any = None,
        max_tokens: int | None = None,
        temperature: float | None = None,
        top_p: float | None = None,
        stop: str | list[str] | None = None,
        reasoning_effort: str | None = None,
        tags: dict[str, str] | None = None,
        timeout: float | None = None,
        resolve: Callable[[Any], Any] | None = None,
    ) -> Generator[Part, None, Answer]:
        talk: Messages = [{"role": "system", "content": system}] if system else []
        talk += messages or []
        if prompt is not None:
            talk.append({"role": "user", "content": prompt})
        if not any(entry.get("role") != "system" for entry in talk):
            raise InvalidRequestError("Give a prompt or messages.")

        extra: dict[str, Any] = {}
        instruction: Messages = []
        if schema is not None:
            described = json_schema_of(schema)
            extra["response_format"] = {
                "type": "json_schema",
                "json_schema": {"name": "answer", "schema": described},
            }
            # Also said in words: a server or model without JSON schema support ignores it.
            instruction = [
                {
                    "role": "system",
                    "content": "Answer with a single JSON value and nothing else. "
                    f"It must fit this JSON Schema: {json.dumps(described)}",
                }
            ]
        if tools:
            extra["tools"] = [
                {
                    "type": "function",
                    "function": {
                        "name": tool.name,
                        "description": tool.description,
                        "parameters": json_schema_of(tool.parameters)
                        if tool.parameters is not None
                        else {"type": "object", "properties": {}},
                    },
                }
                for tool in tools
            ]
        if tool_choice is not None:
            extra["tool_choice"] = tool_choice
        options = {
            "max_tokens": max_tokens,
            "temperature": temperature,
            "top_p": top_p,
            "stop": stop,
            "reasoning_effort": reasoning_effort,
        }
        extra.update({name: value for name, value in options.items() if value is not None})
        extra.update(self._tagged(tags))

        usage: Usage | None = None
        repaired = False
        step = 0
        while True:
            step += 1
            turn = yield from self._turn(
                model, [*instruction, *talk], extra, streaming, timeout
            )
            usage = _add(usage, turn.usage)
            message: dict[str, Any] = {
                "role": "assistant",
                "content": turn.text or (None if turn.tool_calls else ""),
            }
            if turn.tool_calls:
                message["tool_calls"] = [_wire_call(call) for call in turn.tool_calls]
            talk.append(message)
            turn.usage = usage
            turn.messages = talk

            if turn.tool_calls:
                found = {tool.name: tool for tool in tools}
                runnable = all(
                    call.name not in found or found[call.name].run is not None
                    for call in turn.tool_calls
                )
                # A call with no handler, or one round too many, is the caller's to deal with.
                if step < max_steps and runnable:
                    for call in turn.tool_calls:
                        result = _run_tool(found.get(call.name), call, resolve)
                        talk.append({"role": "tool", "tool_call_id": call.id, "content": result})
                        yield Part("tool-result", call=call, result=result)
                    continue
            elif schema is not None:
                value, issues = parse_json(turn.text)
                if not issues:
                    value, issues = check(schema, value)
                if issues:
                    # A stream has already shown the text, so it is not asked again.
                    if repaired or streaming:
                        raise SchemaError("The answer does not fit the schema.", turn.text, issues)
                    repaired = True
                    talk.append(
                        {
                            "role": "user",
                            "content": f"That does not fit: {'; '.join(issues)}. "
                            "Answer again with only the corrected JSON.",
                        }
                    )
                    continue
                turn.object = value
            yield Part("finish", answer=turn)
            return turn

    def _turn(
        self,
        model: Models,
        messages: Messages,
        extra: dict[str, Any],
        streaming: bool,
        timeout: float | None,
    ) -> Generator[Part, None, Answer]:
        """One round with the model, trying each listed model in order."""
        asked = model or self._model or AUTO
        models = [asked] if isinstance(asked, str) else list(asked)
        for index, name in enumerate(models):
            body = {"model": name, "messages": messages, **extra}
            started = False
            try:
                if streaming:
                    parts = self._streamed(body, timeout)
                    try:
                        while True:
                            try:
                                part = next(parts)
                            except StopIteration as done:
                                answer: Answer = done.value
                                break
                            started = True
                            yield part
                    finally:
                        parts.close()
                else:
                    answer = self._whole(body, timeout)
                if index:
                    answer.fallbacks = index + (answer.fallbacks or 0)
                return answer
            except PolarError as error:
                if started or index + 1 >= len(models) or not _worth_next(error):
                    raise
        raise InvalidRequestError("Name at least one model.")

    def _whole(self, body: dict[str, Any], timeout: float | None) -> Answer:
        data, headers = self._transport.json("chat/completions", body=body, timeout=timeout)
        choices = data.get("choices") or []
        if not choices or not choices[0].get("message"):
            raise UnavailableError("Polaris answered without a message.")
        message = choices[0]["message"]
        route = route_of(headers, data.get("model"))
        return Answer(
            text=message.get("content") or "",
            reasoning=message.get("reasoning_content") or "",
            finish_reason=choices[0].get("finish_reason") or "stop",
            tool_calls=_calls(message.get("tool_calls")),
            usage=_usage(data.get("usage")),
            model=route.model,
            provider=route.provider,
            fallbacks=route.fallbacks,
        )

    def _streamed(
        self, body: dict[str, Any], timeout: float | None
    ) -> Generator[Part, None, Answer]:
        body = {**body, "stream": True, "stream_options": {"include_usage": True}}
        response = self._transport.open("chat/completions", body=body, timeout=timeout)
        answer = Answer(finish_reason="")
        calls: dict[int, ToolCall] = {}
        echoed: str | None = None
        ended = False
        try:
            with response:
                for data in _events(response):
                    if data == "[DONE]":
                        ended = True
                        break
                    try:
                        chunk = json.loads(data)
                    except ValueError:
                        continue
                    if chunk.get("error"):
                        failed = chunk["error"]
                        raise error_for(
                            failed.get("message") or "The model could not answer.",
                            type=failed.get("type") or "api_error",
                            code=failed.get("code"),
                        )
                    echoed = echoed or chunk.get("model")
                    answer.usage = _usage(chunk.get("usage")) or answer.usage
                    if not chunk.get("choices"):
                        continue
                    choice = chunk["choices"][0]
                    delta = choice.get("delta") or {}
                    if delta.get("reasoning_content"):
                        answer.reasoning += delta["reasoning_content"]
                        yield Part("reasoning", text=delta["reasoning_content"])
                    if delta.get("content"):
                        answer.text += delta["content"]
                        yield Part("text", text=delta["content"])
                    for entry in delta.get("tool_calls") or []:
                        call = calls.setdefault(entry.get("index") or 0, ToolCall("", "", ""))
                        function = entry.get("function") or {}
                        call.id = call.id or entry.get("id") or ""
                        call.name = call.name or function.get("name") or ""
                        call.arguments += function.get("arguments") or ""
                    answer.finish_reason = choice.get("finish_reason") or answer.finish_reason
        except (OSError, http.client.HTTPException) as caught:
            raise self._transport.failure(caught) from None
        if not ended and not answer.finish_reason:
            raise UnavailableError("The answer stopped before it was complete.")
        answer.finish_reason = answer.finish_reason or "stop"
        answer.tool_calls = [calls[index] for index in sorted(calls)]
        route = route_of(response.headers, echoed)
        answer.model, answer.provider = route.model, route.provider
        answer.fallbacks = route.fallbacks
        for call in answer.tool_calls:
            yield Part("tool-call", call=call)
        return answer

    def _tagged(self, tags: dict[str, str] | None) -> dict[str, Any]:
        merged = {**self._tags, **(tags or {})}
        return {"metadata": merged} if merged else {}

    def models(self) -> list[Model]:
        data, _ = self._transport.json("models", method="GET")
        return [
            Model(entry["id"], entry.get("display_name") or entry["id"], entry.get("owned_by") or "")
            for entry in data.get("data") or []
        ]

    def embed(
        self,
        input: str | list[str],
        *,
        model: str | None = None,
        dimensions: int | None = None,
        tags: dict[str, str] | None = None,
    ) -> Embeddings:
        """One vector per input. Vectors of different models cannot be compared."""
        body: dict[str, Any] = {"model": model or AUTO, "input": input, **self._tagged(tags)}
        if dimensions is not None:
            body["dimensions"] = dimensions
        try:
            data, headers = self._transport.json("embeddings", body=body)
        except NotFoundError:
            if model is not None:
                raise
            # A server that cannot choose one is asked for a common model.
            body["model"] = "text-embedding-3-small"
            data, headers = self._transport.json("embeddings", body=body)
        route = route_of(headers, data.get("model"))
        ordered = sorted(data["data"], key=lambda entry: entry["index"])
        return Embeddings(
            model=headers.get("x-polar-embedding-family") or route.model,
            provider=route.provider,
            fallbacks=route.fallbacks,
            embeddings=[entry["embedding"] for entry in ordered],
            usage=_usage(data.get("usage")),
        )

    def image(
        self,
        prompt: str,
        *,
        model: str | None = None,
        count: int | None = None,
        size: str | None = None,
        tags: dict[str, str] | None = None,
    ) -> Images:
        body: dict[str, Any] = {"prompt": prompt, "response_format": "b64_json", **self._tagged(tags)}
        if model and model != AUTO:
            body["model"] = model
        if count is not None:
            body["n"] = count
        if size is not None:
            body["size"] = size
        data, headers = self._transport.json("images/generations", body=body)
        route = route_of(headers, model)
        return Images(
            model=route.model,
            provider=route.provider,
            images=[base64.b64decode(entry["b64_json"]) for entry in data["data"]],
        )

    def speech(
        self,
        input: str,
        *,
        model: str | None = None,
        voice: str | None = None,
        format: str | None = None,
        speed: float | None = None,
    ) -> Speech:
        body: dict[str, Any] = {"input": input}
        if model and model != AUTO:
            body["model"] = model
        options = {"voice": voice, "response_format": format, "speed": speed}
        body.update({name: value for name, value in options.items() if value is not None})
        audio, headers = self._transport.read("audio/speech", body=body)
        route = route_of(headers, model)
        return Speech(
            model=route.model,
            provider=route.provider,
            audio=audio,
            media_type=headers.get("content-type") or "application/octet-stream",
        )

    def transcribe(
        self, audio: bytes, *, model: str | None = None, filename: str = "audio.mp3"
    ) -> Transcription:
        boundary = uuid.uuid4().hex
        fields = {"response_format": "verbose_json"}
        if model and model != AUTO:
            fields["model"] = model
        # A quote or a line break in a name would end the header early.
        safe = "".join("_" if char in '"\r\n' else char for char in filename)
        parts = [
            f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"\r\n\r\n{value}\r\n'.encode()
            for name, value in fields.items()
        ]
        parts.append(
            f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="{safe}"\r\n'
            "Content-Type: application/octet-stream\r\n\r\n".encode()
        )
        parts += [audio, f"\r\n--{boundary}--\r\n".encode()]
        data, headers = self._transport.json(
            "audio/transcriptions",
            data=b"".join(parts),
            headers={"content-type": f"multipart/form-data; boundary={boundary}"},
        )
        route = route_of(headers, model)
        return Transcription(
            model=route.model,
            provider=route.provider,
            text=data["text"],
            language=data.get("language"),
            duration=data.get("duration"),
            segments=data.get("segments") or [],
        )

def _events(response: http.client.HTTPResponse) -> Iterator[str]:
    """The data of each server-sent event, as the lines arrive."""
    data: list[str] = []
    while True:
        raw = response.readline()
        if not raw:
            return
        line = raw.decode("utf-8", "replace").rstrip("\r\n")
        if not line:
            if data:
                yield "\n".join(data)
                data = []
        elif line.startswith("data:"):
            data.append(line[5:].removeprefix(" "))

def _run_tool(tool: Tool | None, call: ToolCall, resolve: Callable[[Any], Any] | None) -> str:
    """A tool's answer as the model reads it; what went wrong is told to the model too."""
    if tool is None or tool.run is None:
        return f"Error: there is no tool named {call.name}."
    args, issues = parse_json(call.arguments or "{}")
    if issues or (tool.parameters is None and not isinstance(args, dict)):
        return "Error: the arguments are not a JSON object."
    if tool.parameters is not None:
        args, issues = check(tool.parameters, args)
        if issues:
            return f"Error: invalid arguments: {'; '.join(issues)}"
    try:
        # A dict is the function's keyword arguments; a model instance is its one argument.
        result = tool.run(**args) if isinstance(args, dict) else tool.run(args)
        if resolve is not None:
            result = resolve(result)
        return result if isinstance(result, str) else json.dumps(result)
    except PolarError:
        raise
    except Exception as error:  # the model is told, and may try something else
        return f"Error: {error}"
