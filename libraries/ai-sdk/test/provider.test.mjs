import { test } from "node:test";
import assert from "node:assert/strict";
import { createPolar } from "../dist/index.js";
import { embed, generateImage, generateText, streamText } from "ai";
import { chunk, completion, frames, json, refusal, sse, stub } from "../../polar/test/stub.mjs";

const KEY = "plk_test_placeholder";

async function withStub(handler, run) {
    const server = await stub(handler);
    try {
        await run(createPolar({ baseUrl: server.url, apiKey: KEY }), server);
    } finally {
        await server.close();
    }
}

test("no model id is auto, on the gateway's address with the key", async () => {
    await withStub(
        (call, response) => json(response, 200, completion({ content: "hello" })),
        async (polar, server) => {
            assert.equal((await generateText({ model: polar(), prompt: "hi" })).text, "hello");
            const [call] = server.calls;
            assert.equal(call.path, "/api/polar/v1/chat/completions");
            assert.equal(call.body.model, "auto");
            assert.equal(call.headers.authorization, `Bearer ${KEY}`);
        }
    );
});

test("an older server is found", async () => {
    await withStub(
        (call, response) => {
            if (!call.path.startsWith("/api/v1/")) {
                response.writeHead(404);
                return response.end("not found");
            }
            json(response, 200, completion({ content: "old" }));
        },
        async (polar, server) => {
            assert.equal((await generateText({ model: polar("m"), prompt: "hi" })).text, "old");
            assert.equal(server.calls.length, 2);
        }
    );
});

test("streaming works", async () => {
    await withStub(
        async (call, response) => sse(response, frames([chunk({ content: "a" }), chunk({ content: "b" }), chunk({}, "stop")])),
        async (polar) => {
            let text = "";
            for await (const part of streamText({ model: polar(), prompt: "hi" }).textStream) text += part;
            assert.equal(text, "ab");
        }
    );
});

test("embeddings fall back to a named model, and images leave auto to the gateway", async () => {
    await withStub(
        (call, response) => {
            if (call.path.endsWith("images/generations")) {
                return json(response, 200, { created: 0, data: [{ b64_json: "iVBORw0KGgo=" }] });
            }
            if (call.body.model === "auto") return json(response, 404, refusal("not_found_error", "no"));
            json(response, 200, { object: "list", data: [{ index: 0, embedding: [1, 2] }], model: call.body.model });
        },
        async (polar, server) => {
            assert.deepEqual((await embed({ model: polar.embeddingModel(), value: "x" })).embedding, [1, 2]);
            await generateImage({ model: polar.imageModel(), prompt: "x" });
            assert.equal(server.calls.at(-1).body.model, undefined);
        }
    );
});
