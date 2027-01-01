# onpolaris

Client for Polar, the AI gateway of your own Polaris. Python 3.10 or newer, no dependencies.

```sh
pip install onpolaris
```

```python
from onpolaris import Polar

polar = Polar()  # POLARIS_URL and POLAR_API_KEY
print(polar.text("Say hello in one line."))
```

Create the key in Polaris under Account > API keys, and keep it on a server.

`Polar(base_url, api_key)` takes `https://api.example.com` or `https://example.com`. An older Polaris that only answers under `/api/v1` is found automatically.

## Chat

```python
answer = polar.chat(system="Be brief.", prompt="Why is the sky blue?")
print(answer.text, answer.model, answer.provider, answer.usage, answer.fallbacks)
```

## Models

```python
polar.text("Hi")                          # "auto": Polar chooses
polar.text("Hi", model="fast")            # a model id, or a name your app defines
polar.text("Hi", model=["fast", "report"])  # the first that can answer
polar.models()
```

## Streaming

```python
stream = polar.stream(prompt="Tell a short story.")
for part in stream:
    if part.type == "text":
        print(part.text, end="")
print(stream.final().usage)
```

## Structured output

```python
schema = {"type": "object", "properties": {"city": {"type": "string"}}, "required": ["city"]}
print(polar.object(schema, prompt="A city.").object)
```

A Pydantic model class works too. An answer that does not fit is asked once more, then raises `SchemaError`. A streamed answer is not asked again.

## Tools

```python
from onpolaris import Tool

add = Tool(
    "add",
    parameters={"type": "object", "properties": {"a": {"type": "number"}, "b": {"type": "number"}}, "required": ["a", "b"]},
    run=lambda a, b: a + b,
)
print(polar.chat(prompt="What is 2 + 3?", tools=[add], max_steps=4).text)
```

## Embeddings, images and audio

```python
polar.embed(["first", "second"], model="text-embedding-3-small").embeddings
polar.image("A lighthouse at night").images[0]  # bytes
speech = polar.speech("Welcome.")
polar.transcribe(speech.audio, filename="welcome.mp3").text
```

Vectors from different models cannot be compared: name the model for anything you store.

## Async

```python
from onpolaris import AsyncPolar

polar = AsyncPolar()
await polar.text("Hi")
async for part in polar.stream(prompt="Hi"):
    ...
```

Calls run on worker threads. A tool's `run` may be an async function.

## Errors

`AuthenticationError`, `PermissionDeniedError`, `NotFoundError`, `InvalidRequestError`, `LimitError` (with `retry_after`), `UnavailableError`, `PolarTimeoutError` and `SchemaError` all extend `PolarError`.

## License

AGPL-3.0-only.
