# @onpolaris/ai-sdk

AI SDK provider for Polar, the AI gateway of your own Polaris. AI SDK 7, Node 22 or newer.

```sh
npm install @onpolaris/ai-sdk ai
```

```js
import { polar } from "@onpolaris/ai-sdk";
import { generateText } from "ai";

const { text } = await generateText({ model: polar(), prompt: "Say hello." }); // POLARIS_URL and POLAR_API_KEY
```

`polar()` lets Polar choose the model; `polar("fast")` names a model id or a name your app defines.

## Options

```js
import { createPolar } from "@onpolaris/ai-sdk";

const polar = createPolar({ baseUrl: "https://api.example.com", apiKey: process.env.MY_KEY });
```

Keep the key on a server.

## Other models

```js
polar.embeddingModel("text-embedding-3-small");
polar.imageModel();
polar.speechModel();
polar.transcriptionModel();
```

Vectors from different models cannot be compared: name the embedding model for anything you store.

## Usage tags

```js
await generateText({ model: polar(), prompt: "Hi", providerOptions: { polar: { metadata: { feature: "reports" } } } });
```

## License

AGPL-3.0-only.
