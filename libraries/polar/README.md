# @onpolaris/polar

Client for Polar, the AI gateway of your own Polaris. Node 20 or newer.

```sh
npm install @onpolaris/polar
```

```js
import { Polar } from "@onpolaris/polar";

const polar = new Polar(); // POLARIS_URL and POLAR_API_KEY
console.log(await polar.text("Say hello in one line."));
```

Create the key in Polaris under Account > API keys.

## Address and key

| Option | Environment | Value |
| --- | --- | --- |
| `baseUrl` | `POLARIS_URL` | `https://api.example.com` or `https://example.com` |
| `apiKey` | `POLAR_API_KEY`, `POLARIS_API_KEY` | `plk_...` |

An older Polaris that only answers under `/api/v1` is found automatically.

Keep the key on a server. In a browser the client refuses a key unless you pass `dangerouslyAllowBrowser: true`.

## Chat

```js
const answer = await polar.chat({ system: "Be brief.", messages: [{ role: "user", content: "Why is the sky blue?" }] });
console.log(answer.text, answer.model, answer.provider, answer.usage, answer.fallbacks);
```

`answer.messages` holds the conversation, ready for the next turn.

## Models

```js
await polar.chat({ prompt: "Hi" }); // "auto": Polar chooses
await polar.chat({ prompt: "Hi", model: "fast" }); // a model id, or a name your app defines
await polar.chat({ prompt: "Hi", model: ["fast", "report"] }); // the first that can answer
console.log(await polar.models());
```

## Streaming

```js
const stream = polar.stream({ prompt: "Tell a short story." });
for await (const part of stream) if (part.type === "text") process.stdout.write(part.text);
console.log((await stream.final()).usage);
```

Leaving the loop early cancels the request.

## Structured output

```js
const { object } = await polar.object({
    prompt: "A city and its country.",
    schema: { type: "object", properties: { city: { type: "string" }, country: { type: "string" } }, required: ["city", "country"] }
});
```

`schema` is a JSON Schema or a Standard Schema such as a Zod schema. A Standard Schema that cannot describe itself as JSON Schema can be paired with `jsonSchema`. An answer that does not fit is asked once more, then throws `PolarSchemaError`. A streamed answer is not asked again.

## Tools

```js
const answer = await polar.chat({
    prompt: "What time is it in Madrid?",
    tools: [
        {
            name: "time",
            parameters: { type: "object", properties: { zone: { type: "string" } }, required: ["zone"] },
            run: ({ zone }) => new Date().toLocaleString("en-US", { timeZone: zone })
        }
    ],
    maxSteps: 4
});
```

A tool without `run` is returned in `answer.toolCalls`.

## Embeddings, images and audio

```js
const { embeddings } = await polar.embed(["first", "second"], { model: "text-embedding-3-small" });
const { images } = await polar.image("A lighthouse at night");
const { audio, mediaType } = await polar.speech("Welcome.");
const { text } = await polar.transcribe(audio, { filename: "welcome.mp3" });
```

Vectors from different models cannot be compared: name the model for anything you store.

## Tags

```js
const polar = new Polar({ tags: { app: "reports" } });
await polar.chat({ prompt: "Hi", tags: { customer: "c-1" } });
```

Tags travel as `metadata` on the request.

## Errors

```js
import { PolarLimitError } from "@onpolaris/polar";

try {
    await polar.text("Hi");
} catch (error) {
    if (error instanceof PolarLimitError) console.log(error.retryAfter);
}
```

`PolarAuthenticationError`, `PolarPermissionError`, `PolarNotFoundError`, `PolarInvalidRequestError`, `PolarLimitError`, `PolarUnavailableError`, `PolarTimeoutError` and `PolarSchemaError` all extend `PolarError`.

Options: `timeoutMs` (default 120000), `maxRetries` (default 2), `signal` on any call. A `POST` is retried only after a refusal that ran nothing (429, 503, 529).

## License

AGPL-3.0-only.
