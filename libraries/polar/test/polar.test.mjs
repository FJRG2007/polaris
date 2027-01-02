import { test } from "node:test";
import { inspect } from "node:util";
import assert from "node:assert/strict";
import {
    Polar,
    PolarAuthenticationError,
    PolarLimitError,
    PolarNotFoundError,
    PolarSchemaError,
    PolarTimeoutError,
    PolarUnavailableError,
    resolveAddress
} from "../dist/index.js";
import { chunk, completion, frames, json, refusal, sse, stub } from "./stub.mjs";

const KEY = "plk_test_placeholder";

async function withStub(handler, run, options = {}) {
    const server = await stub(handler);
    try {
        await run(new Polar({ baseUrl: server.url, apiKey: KEY, ...options }), server);
    } finally {
        await server.close();
    }
}

test("every form of the address resolves", () => {
    const base = (input) => resolveAddress(input).base;
    assert.equal(base("https://api.example.com"), "https://api.example.com/polar/v1");
    assert.equal(base("https://example.com/"), "https://example.com/api/polar/v1");
    assert.equal(base("https://example.com/api"), "https://example.com/api/polar/v1");
    assert.equal(base("https://api.example.com/polar"), "https://api.example.com/polar/v1");
    assert.equal(base("https://example.com/api/v1"), "https://example.com/api/v1");
    assert.equal(resolveAddress("https://example.com/api/polar/v1").legacy, "https://example.com/api/v1");
    assert.equal(resolveAddress("https://api.example.com/polar/v1").legacy, "https://api.example.com/api/v1");
    assert.equal(resolveAddress("https://example.com/api/v1").legacy, null);
    assert.throws(() => resolveAddress("example.com"), TypeError);
});

test("a question is answered, with who answered and what it cost", async () => {
    await withStub(
        (call, response) =>
            json(response, 200, completion({ content: "hello" }), {
                "x-polar-model": "m-1",
                "x-polar-provider": "p-1",
                "x-polar-fallbacks": "1"
            }),
        async (polar, server) => {
            const answer = await polar.chat({ prompt: "hi", tags: { feature: "reports" } });
            assert.equal(answer.text, "hello");
            assert.deepEqual([answer.model, answer.provider, answer.fallbacks], ["m-1", "p-1", 1]);
            assert.equal(answer.usage.totalTokens, 5);
            const [call] = server.calls;
            assert.equal(call.path, "/api/polar/v1/chat/completions");
            assert.equal(call.headers.authorization, `Bearer ${KEY}`);
            assert.equal(call.body.model, "auto");
            assert.deepEqual(call.body.metadata, { feature: "reports" });
        }
    );
});

test("an older server without the new address is reached and remembered", async () => {
    await withStub(
        (call, response) => {
            if (!call.path.startsWith("/api/v1/")) {
                response.writeHead(404, { "content-type": "text/html" });
                return response.end("<h1>not found</h1>");
            }
            json(response, 200, completion({ content: "old" }), { "x-routed-via": "p/m" });
        },
        async (polar, server) => {
            assert.equal(await polar.text("hi"), "old");
            const second = await polar.chat({ prompt: "again" });
            assert.deepEqual([second.provider, second.model], ["p", "m"]);
            assert.deepEqual(
                server.calls.map((call) => call.path),
                ["/api/polar/v1/chat/completions", "/api/v1/chat/completions", "/api/v1/chat/completions"]
            );
        }
    );
});

test("a model the server does not know is not mistaken for an old server", async () => {
    await withStub(
        (call, response) => json(response, 404, refusal("not_found_error", "no such model")),
        async (polar, server) => {
            await assert.rejects(polar.chat({ model: "nope", prompt: "hi" }), PolarNotFoundError);
            assert.equal(server.calls.length, 1);
        }
    );
});

test("a list of models is tried in order", async () => {
    await withStub(
        (call, response) => {
            if (call.body.model === "a") return json(response, 404, refusal("not_found_error", "no"));
            json(response, 200, completion({ content: call.body.model }));
        },
        async (polar) => {
            const answer = await polar.chat({ model: ["a", "b"], prompt: "hi" });
            assert.equal(answer.text, "b");
            assert.equal(answer.fallbacks, 1);
        }
    );
});

test("a busy server is retried, a long limit is not, and no key is in the error", async () => {
    await withStub(
        (call, response, count) => {
            if (count === 1) return json(response, 429, refusal("rate_limit_error", "slow"), { "retry-after": "0" });
            if (count === 2) return json(response, 200, completion({ content: "ok" }));
            json(response, 429, refusal("rate_limit_error", `limit for ${KEY}`), { "retry-after": "3600" });
        },
        async (polar, server) => {
            assert.equal(await polar.text("hi"), "ok");
            await assert.rejects(polar.text("hi"), (error) => {
                assert.ok(error instanceof PolarLimitError);
                assert.equal(error.retryAfter, 3600);
                assert.ok(!inspect(error).includes(KEY));
                return true;
            });
            assert.equal(server.calls.length, 3);
            assert.ok(!inspect(polar, { depth: 5 }).includes(KEY));
            assert.ok(!JSON.stringify(polar).includes(KEY));
        }
    );
});

test("a server error on a post is not sent twice", async () => {
    await withStub(
        (call, response) => json(response, 500, refusal("api_error", "broke")),
        async (polar, server) => {
            await assert.rejects(polar.text("hi"), PolarUnavailableError);
            assert.equal(server.calls.length, 1);
        }
    );
});

test("a refused key says so", async () => {
    await withStub(
        (call, response) => json(response, 401, refusal("authentication_error", "bad key")),
        async (polar) => {
            await assert.rejects(polar.models(), PolarAuthenticationError);
        }
    );
});

test("a stream split anywhere arrives whole", async () => {
    await withStub(
        async (call, response) => {
            await sse(
                response,
                frames([
                    chunk({ role: "assistant", content: "" }),
                    chunk({ reasoning_content: "think" }),
                    chunk({ content: "héllo " }),
                    chunk({ content: "wörld" }),
                    chunk({}, "stop"),
                    { choices: [], usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 } }
                ]),
                { size: 3 }
            );
        },
        async (polar, server) => {
            const stream = polar.stream({ prompt: "hi" });
            let text = "";
            for await (const part of stream) if (part.type === "text") text += part.text;
            const answer = await stream.final();
            assert.equal(text, "héllo wörld");
            assert.equal(answer.text, text);
            assert.equal(answer.reasoning, "think");
            assert.equal(answer.usage.totalTokens, 3);
            assert.equal(server.calls[0].body.stream, true);
        }
    );
});

test("an error in the middle of a stream is thrown, and so is a cut one", async () => {
    await withStub(
        async (call, response, count) => {
            const parts = [chunk({ content: "a" })];
            if (count === 1) parts.push(refusal("overloaded_error", "busy"));
            await sse(response, frames(parts, count === 1));
        },
        async (polar) => {
            await assert.rejects(polar.stream({ prompt: "hi" }).final(), PolarUnavailableError);
            await assert.rejects(polar.stream({ prompt: "hi" }).final(), /stopped before/);
        }
    );
});

test("abort and timeout stop the call", async () => {
    await withStub(
        () => {},
        async (polar) => {
            const abort = new AbortController();
            const pending = polar.text("hi", { signal: abort.signal });
            abort.abort();
            await assert.rejects(pending, { name: "AbortError" });
            await assert.rejects(polar.text("hi", { timeoutMs: 50 }), PolarTimeoutError);
        }
    );
});

test("tools run in a loop that is bounded", async () => {
    const call = { id: "c1", type: "function", function: { name: "add", arguments: '{"a":1,"b":2}' } };
    await withStub(
        (request, response) => {
            const done = request.body.messages.some((message) => message.role === "tool");
            json(response, 200, completion(done ? { content: "3" } : { content: null, tool_calls: [call] }));
        },
        async (polar, server) => {
            const add = {
                name: "add",
                parameters: { type: "object", properties: { a: { type: "number" }, b: { type: "number" } }, required: ["a", "b"] },
                run: ({ a, b }) => a + b
            };
            const answer = await polar.chat({ prompt: "1+2", tools: [add] });
            assert.equal(answer.text, "3");
            assert.equal(server.calls[1].body.messages.at(-1).content, "3");
            assert.equal(answer.usage.totalTokens, 10);
        }
    );
    await withStub(
        (request, response) => json(response, 200, completion({ content: null, tool_calls: [call] })),
        async (polar, server) => {
            const answer = await polar.chat({ prompt: "x", maxSteps: 3, tools: [{ name: "add", run: () => 1 }] });
            assert.equal(answer.finishReason, "tool_calls");
            assert.equal(server.calls.length, 3);
        }
    );
});

test("a structured answer is checked, asked once more, then refused", async () => {
    const schema = { type: "object", properties: { n: { type: "integer" } }, required: ["n"], additionalProperties: false };
    await withStub(
        (call, response, count) => json(response, 200, completion({ content: count === 1 ? "no" : '```json\n{"n":4}\n```' })),
        async (polar, server) => {
            const answer = await polar.object({ prompt: "n?", schema });
            assert.deepEqual(answer.object, { n: 4 });
            assert.equal(server.calls[0].body.response_format.type, "json_schema");
            assert.equal(server.calls.length, 2);
        }
    );
    await withStub(
        (call, response) => json(response, 200, completion({ content: '{"n":"four"}' })),
        async (polar, server) => {
            await assert.rejects(polar.object({ prompt: "n?", schema }), PolarSchemaError);
            assert.equal(server.calls.length, 2);
        }
    );
});

test("a Standard Schema validates without being a dependency", async () => {
    const schema = {
        "~standard": {
            validate: (value) => (typeof value === "number" ? { value: value * 2 } : { issues: [{ message: "not a number" }] })
        }
    };
    await withStub(
        (call, response) => json(response, 200, completion({ content: "21" })),
        async (polar) => assert.equal((await polar.object({ prompt: "n", schema })).object, 42)
    );
});

test("a key is refused in a browser unless said so", () => {
    globalThis.window = {};
    globalThis.document = {};
    try {
        assert.throws(() => new Polar({ baseUrl: "https://example.com", apiKey: KEY }), /browser/);
        new Polar({ baseUrl: "https://example.com", apiKey: KEY, dangerouslyAllowBrowser: true });
    } finally {
        delete globalThis.window;
        delete globalThis.document;
    }
});
