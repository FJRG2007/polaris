# @onpolaris/react

A chat for your app, answered by Polar, the AI gateway of your own Polaris. The key stays on your server. React 18 or 19, Node 20 or newer.

```sh
npm install @onpolaris/react
```

Server (a Next.js route, `app/api/polar/route.ts`):

```ts
import { createPolarHandler } from "@onpolaris/react/server";

export const POST = createPolarHandler({
    authorize: async (request) => await currentUser(request) // null refuses
});
```

Page:

```tsx
import { PolarChat } from "@onpolaris/react";
import "@onpolaris/react/styles.css";

export default function Page() {
    return <PolarChat />;
}
```

Set `POLARIS_URL` and `POLAR_API_KEY` on the server.

## Handler

```ts
createPolarHandler({
    authorize,
    limit: (user) => withinQuota(user.id), // false answers 429
    system: "Answer about our product only.",
    model: "support",
    tagsFor: (user) => ({ customer: user.id }),
    tools: [],
    maxTokens: 800,
    maxMessages: 50,
    maxChars: 200_000,
    maxBytes: 10 * 1024 * 1024
});
```

The browser chooses neither the model nor the instructions, and attachments travel as data, never as addresses to fetch. `authorize` is required: for a public chat, return a value for everyone and set `limit`.

Hono: `app.post("/api/polar", (c) => handler(c.req.raw))`. Express: `app.post("/api/polar", toNodeHandler(handler))`.

## Your own interface

```tsx
const { messages, streaming, error, send, stop, retry, clear } = usePolarChat({ endpoint: "/api/polar" });
```

## Appearance and language

```tsx
<PolarChat theme="dark" attachments={false} labels={{ placeholder: "Escribe un mensaje", send: "Enviar" }} />
```

Colors are CSS variables on `.polar-chat`: `--polar-bg`, `--polar-text`, `--polar-accent`, `--polar-surface`, `--polar-border`, `--polar-radius`. Answers are drawn as Markdown; HTML in them stays text.

## License

AGPL-3.0-only.
