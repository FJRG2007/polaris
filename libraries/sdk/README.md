# @onpolaris/sdk

Typed client for the Polaris API. Node 20 or newer.

```sh
npm install @onpolaris/sdk
```

```js
import { Polaris } from "@onpolaris/sdk";

const polaris = new Polaris(); // POLARIS_URL and POLARIS_API_KEY
const { user } = await polaris.account.me();
```

Create the key in Polaris under Account > API keys, with the permissions the calls need. Keep it on a server.

## Deploy

```js
await polaris.deploy.services.deploy("shop/production/web");
const { log } = await polaris.deploy.services.logs("shop/web", { tail: 100 });
await polaris.deploy.services.variables.set("shop/web", "FEATURE", "on", { redeploy: true });
await polaris.deploy.domains.add("shop/web", { hostname: "shop.example.com" });
```

## App storage

Uses an environment's own key.

```js
await polaris.deploy.store.values({ op: "set", key: "visits", value: 1, ttlSeconds: 3600 });
await polaris.deploy.store.files.write("reports/may.pdf", bytes, { contentType: "application/pdf" });
```

## Email

```js
await polaris.email.send({ to: "ana@example.com", subject: "Hello", text: "Hi Ana." });
const { emails } = await polaris.email.received.list({ limit: 20 });
```

## Code sessions

```js
const { session } = await polaris.code.sessions.create({ prompt: "Fix the failing test", repo: "owner/repo" });
for await (const frame of polaris.code.sessions.events(session.id)) {
    if (frame.type === "message") console.log(frame.data.body);
}
const result = await polaris.code.sessions.exec.finish(session.id, { command: "git status" });
```

With `finish: "pull"` the session works on its own until the pull request is open. `"branch"` and `"merge"` end at a pushed branch or a merged change.

```js
const { request } = await polaris.code.sessions.permission(session.id);
if (request) await polaris.code.sessions.answer(session.id, { requestId: request.id, choice: "allow" });
```

## AI gateway apps

```js
const { connections } = await polaris.apps.connections();
const chosen = connections
    .filter((entry) => entry.provider === "deepseek")
    .map(({ provider, keyId }) => ({ provider, keyId }));
const { app } = await polaris.apps.create({
    name: "Reports",
    monthlyUsd: 20,
    rules: { access: "chosen", connections: chosen, strategy: "cheap" }
});
```

A change replaces `rules` whole, and a rule left out returns to its default. Send the current rules with the change applied:

```js
await polaris.apps.update(app.id, { rules: { ...app.rules, dayUsd: 5 } });
```

## Analytics, VPN, Polar

```js
await polaris.analytics.stats({ scopeType: "polaris", range: "7d" });
const { nodes } = await polaris.vpn.nodes();
await polaris.polar.text("Summarize this week."); // see @onpolaris/polar
```

## CI without a stored key

```js
import { Polaris, exchangeCiToken } from "@onpolaris/sdk";

const { token } = await exchangeCiToken(jobIdentityToken);
const polaris = new Polaris({ apiKey: token });
```

## Errors

Every refusal is a `PolarisError` with `status` and `retryAfter`; subclasses name the kind, such as `PolarisPermissionError` and `PolarisLimitError`.

## License

AGPL-3.0-only.
