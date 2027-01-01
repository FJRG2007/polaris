import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { json, sse, stub } from "../../polar/test/stub.mjs";
import { Polaris, PolarisLimitError, ROUTES, exchangeCiToken } from "../dist/index.js";

const KEY = "plk_test_placeholder";

async function withStub(handler, run) {
    const server = await stub(handler);
    try {
        await run(new Polaris({ baseUrl: `${server.url}/api/v1`, apiKey: KEY }), server);
    } finally {
        await server.close();
    }
}

test("a call names its route, its parameters and the key", async () => {
    await withStub(
        (call, response) => json(response, 200, { log: "ok" }),
        async (polaris, server) => {
            await polaris.deploy.services.logs("shop/web", { tail: 10 });
            assert.equal(server.calls[0].path, "/api/v1/deploy/services/shop%2Fweb/logs?tail=10");
            assert.equal(server.calls[0].headers.authorization, `Bearer ${KEY}`);
        }
    );
});

test("a refusal with a plain message is typed", async () => {
    await withStub(
        (call, response) => json(response, 429, { error: "Too many calls" }, { "retry-after": "3600" }),
        async (polaris) => {
            await assert.rejects(polaris.account.me(), (error) => {
                assert.ok(error instanceof PolarisLimitError);
                assert.equal(error.message, "Too many calls");
                return true;
            });
        }
    );
});

test("a file is written as its bytes", async () => {
    await withStub(
        (call, response) => json(response, 200, { path: "/a", size: 2 }),
        async (polaris, server) => {
            await polaris.code.sessions.files.write("s1", "a.txt", "hi");
            assert.equal(server.calls[0].method, "PUT");
            assert.equal(server.calls[0].raw.toString(), "hi");
        }
    );
});

test("session events resume from the last one and stop at the end", async () => {
    await withStub(
        async (call, response, count) => {
            const frame = count === 1 ? "id: 1\nevent: event\ndata: {}\n\n" : 'id: 2\nevent: end\ndata: {"state":"stopped"}\n\n';
            await sse(response, frame);
        },
        async (polaris, server) => {
            const types = [];
            for await (const entry of polaris.code.sessions.events("s1")) types.push(entry.type);
            assert.deepEqual(types, ["event", "end"]);
            assert.equal(server.calls[1].headers["last-event-id"], "1");
        }
    );
});

test("an app is held to what it may use, and a waiting session is answered", async () => {
    await withStub(
        (call, response) => json(response, 200, {}),
        async (polaris, server) => {
            const rules = { access: "chosen", connections: [{ provider: "deepseek" }] };
            await polaris.apps.create({ name: "Reports", rules });
            await polaris.apps.update("a1", { monthlyUsd: 5 });
            await polaris.code.sessions.answer("s1", { requestId: "r1", choice: "allow" });
            await polaris.code.sessions.copy("s1", "Try another way", 2);
            assert.deepEqual(
                server.calls.map((call) => `${call.method} ${call.path}`),
                [
                    "POST /api/v1/apps",
                    "PUT /api/v1/apps/a1",
                    "POST /api/v1/sessions/s1/permission",
                    "POST /api/v1/sessions/s1/copy"
                ]
            );
            assert.deepEqual(JSON.parse(server.calls[0].raw.toString()), { name: "Reports", rules });
            assert.deepEqual(JSON.parse(server.calls[3].raw.toString()), { prompt: "Try another way", count: 2 });
        }
    );
});

test("a CI identity is exchanged without a key", async () => {
    const server = await stub((call, response) => json(response, 201, { token: "t", expiresAt: "x", projectId: "p" }));
    try {
        await exchangeCiToken("identity", { baseUrl: server.url });
        assert.equal(server.calls[0].headers.authorization, undefined);
    } finally {
        await server.close();
    }
});

const reference = new URL("../../../dashboard/apps/web/src/lib/api-docs/routes.ts", import.meta.url);

test("every route of the API reference is covered", { skip: !existsSync(reference) }, () => {
    const source = readFileSync(reference, "utf8");
    const covered = new Set(Object.values(ROUTES).map(([, path]) => path));
    // The AI wires are @onpolaris/polar's; the rest are not for a program holding an API key.
    const elsewhere =
        /^\/api\/(v1\/(t\/|chat\/|completions|messages|responses|models|embeddings|images\/|audio\/|usage)|v1beta|ollama|mcp|alerts|cli\/|openapi)/;
    // A `${...}` is built, and the two prefixes handed to the variables builder are not routes.
    const prefixes = /^\/api\/v1\/deploy\/(services|environments)\/\{id\}$|\$\{/;
    const listed = [...source.matchAll(/["`](\/api\/[^"`\s]*)["`]/g)].map((match) => match[1]);
    const missing = [...new Set(listed)].filter(
        (path) => !covered.has(path) && !elsewhere.test(path) && !prefixes.test(path) && path !== "/api/v1/deploy/services/{id}"
    );
    assert.ok(listed.length > 40, "the reference was not read");
    assert.deepEqual(missing, []);
});
