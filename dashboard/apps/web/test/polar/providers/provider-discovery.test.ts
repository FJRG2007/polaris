/**
 * Finding out what an endpoint speaks from its address: one fixture per wire
 * format, the auth challenges each answers with, a server that never answers,
 * and addresses the look must never reach.
 */

import { describe, expect, it, vi } from "vitest";
import {
    candidateBases,
    discoverProvider,
    isAnthropicList,
    listedIds,
    PROBE_BUDGET,
    rootOf,
    type ProbeRequest
} from "@/lib/integrations/provider-discovery";

type Route = { status: number; body?: unknown; headers?: Record<string, string> };

/** A fake server: each address answers its route, anything else a 404. */
function server(routes: Record<string, Route | ((headers: Record<string, string>) => Route)>) {
    const asked: Array<{ url: string; headers: Record<string, string> }> = [];
    const request: ProbeRequest = async (url, init) => {
        asked.push({ url, headers: init.headers });
        const found = routes[url];
        const route =
            typeof found === "function"
                ? found(init.headers)
                : (found ?? { status: 404, body: { error: "not found" } });
        return new Response(route.body === undefined ? null : JSON.stringify(route.body), {
            status: route.status,
            headers: { "content-type": "application/json", ...route.headers }
        });
    };
    return { request, asked };
}

describe("provider discovery helpers", () => {
    it("tries /v1 under a bare address, and the address itself when it names a version", () => {
        expect(candidateBases("https://api.acme.test")).toEqual([
            "https://api.acme.test/v1",
            "https://api.acme.test"
        ]);
        expect(candidateBases("https://api.acme.test/api/v3")).toEqual([
            "https://api.acme.test/api/v3"
        ]);
        expect(candidateBases("https://api.acme.test/openai")).toEqual([
            "https://api.acme.test/openai"
        ]);
        expect(rootOf("https://api.acme.test/v1")).toBe("https://api.acme.test");
    });

    it("reads ids from a list, each once, and tells the Anthropic list apart", () => {
        expect(listedIds({ data: [{ id: "a" }, { id: "a" }, { id: "b c" }, { id: "c" }] })).toEqual(
            ["a", "c"]
        );
        expect(
            isAnthropicList({
                data: [{ id: "m", display_name: "M", type: "model" }],
                has_more: false
            })
        ).toBe(true);
        expect(isAnthropicList({ object: "list", data: [{ id: "m" }] })).toBe(false);
    });
});

describe("discoverProvider", () => {
    it("finds an open OpenAI-compatible endpoint under /v1, with its models and no key", async () => {
        const { request } = server({
            "https://api.acme.test/v1/models": {
                status: 200,
                body: { object: "list", data: [{ id: "acme-large" }, { id: "acme-small" }] }
            }
        });
        const found = await discoverProvider("https://api.acme.test", undefined, request);
        expect(found).toMatchObject({
            state: "found",
            format: "openai",
            wire: "openai",
            baseUrl: "https://api.acme.test/v1",
            auth: "none",
            modelCount: 2,
            models: ["acme-large", "acme-small"],
            modelsUrl: null
        });
    });

    it("reports a Bearer key when the list refuses without one, and the list as the key check", async () => {
        const { request } = server({
            "https://api.acme.test/v1/models": {
                status: 401,
                body: { error: { message: "Missing key", type: "invalid_request_error" } },
                headers: { "www-authenticate": "Bearer" }
            }
        });
        const found = await discoverProvider("https://api.acme.test/v1", undefined, request);
        expect(found).toMatchObject({
            state: "found",
            format: "openai",
            auth: "bearer",
            modelsUrl: "https://api.acme.test/v1/models"
        });
    });

    it("sends a typed key as a Bearer token and says it was accepted", async () => {
        const { request, asked } = server({
            "https://api.acme.test/v1/models": (headers) =>
                headers.authorization === "Bearer sk-test"
                    ? { status: 200, body: { object: "list", data: [{ id: "m1" }] } }
                    : { status: 401, body: { error: { message: "no" } } }
        });
        const found = await discoverProvider("https://api.acme.test/v1", "sk-test", request);
        expect(found).toMatchObject({
            state: "found",
            auth: "bearer",
            keyAccepted: true,
            modelCount: 1
        });
        // The key only ever goes to the address typed.
        for (const call of asked) expect(new URL(call.url).host).toBe("api.acme.test");
    });

    it("recognizes the Anthropic API by its refusal and asks again with its own headers", async () => {
        const { request, asked } = server({
            "https://api.claude.test/v1/models": (headers) =>
                headers["x-api-key"] === "sk-ant" && headers["anthropic-version"]
                    ? {
                          status: 200,
                          body: {
                              data: [{ type: "model", id: "big-model", display_name: "Big" }],
                              has_more: false
                          }
                      }
                    : {
                          status: 401,
                          body: {
                              type: "error",
                              error: {
                                  type: "authentication_error",
                                  message: "x-api-key header is required"
                              }
                          }
                      }
        });
        const found = await discoverProvider("https://api.claude.test", "sk-ant", request);
        expect(found).toMatchObject({
            state: "found",
            format: "anthropic",
            wire: "anthropic",
            baseUrl: "https://api.claude.test/v1",
            auth: "x-api-key",
            keyAccepted: true,
            models: ["big-model"]
        });
        expect(asked.some((call) => call.headers["x-api-key"] === "sk-ant")).toBe(true);
    });

    it("finds an Ollama server by /api/tags and stores it on its OpenAI-compatible base", async () => {
        const { request } = server({
            "https://ollama.acme.test/api/tags": {
                status: 200,
                body: { models: [{ name: "llama3:8b" }, { name: "qwen2:7b" }] }
            }
        });
        const found = await discoverProvider("https://ollama.acme.test", undefined, request);
        expect(found).toMatchObject({
            state: "found",
            format: "ollama",
            wire: "openai",
            baseUrl: "https://ollama.acme.test/v1",
            auth: "none",
            models: ["llama3:8b", "qwen2:7b"]
        });
    });

    it("finds the Gemini API by its own list, with the key in a header and never in the address", async () => {
        const { request, asked } = server({
            "https://gen.acme.test/v1beta/models": (headers) =>
                headers["x-goog-api-key"] === "g-key"
                    ? { status: 200, body: { models: [{ name: "models/gem-pro" }] } }
                    : {
                          status: 403,
                          body: { error: { code: 403, status: "PERMISSION_DENIED", message: "no" } }
                      }
        });
        const found = await discoverProvider("https://gen.acme.test", "g-key", request);
        expect(found).toMatchObject({
            state: "found",
            format: "gemini",
            wire: "openai",
            baseUrl: "https://gen.acme.test/v1beta/openai",
            auth: "query-key",
            models: ["gem-pro"]
        });
        for (const call of asked) expect(call.url).not.toContain("g-key");
    });

    it("follows an RFC 9728 challenge to the authorization server's metadata", async () => {
        const { request } = server({
            "https://mcp.acme.test/v1/models": {
                status: 401,
                body: { error: "unauthorized" },
                headers: {
                    "www-authenticate":
                        'Bearer resource_metadata="https://mcp.acme.test/.well-known/oauth-protected-resource"'
                }
            },
            "https://mcp.acme.test/.well-known/oauth-protected-resource": {
                status: 200,
                body: {
                    resource: "https://mcp.acme.test",
                    authorization_servers: ["https://auth.acme.test"],
                    scopes_supported: ["models"]
                }
            },
            "https://auth.acme.test/.well-known/oauth-authorization-server": {
                status: 200,
                body: {
                    issuer: "https://auth.acme.test",
                    authorization_endpoint: "https://auth.acme.test/authorize",
                    token_endpoint: "https://auth.acme.test/token"
                }
            }
        });
        const found = await discoverProvider("https://mcp.acme.test", undefined, request);
        expect(found).toMatchObject({
            state: "found",
            auth: "oauth",
            oauth: {
                issuer: "https://auth.acme.test",
                tokenEndpoint: "https://auth.acme.test/token",
                scopes: ["models"]
            }
        });
    });

    it("never follows a challenge to a private address", async () => {
        const { request, asked } = server({
            "https://evil.acme.test/v1/models": {
                status: 401,
                body: {},
                headers: {
                    "www-authenticate":
                        'Bearer resource_metadata="https://169.254.169.254/latest/meta-data"'
                }
            }
        });
        const found = await discoverProvider("https://evil.acme.test", undefined, request);
        expect(found.state === "found" ? found.oauth : null).toBeNull();
        expect(asked.map((call) => call.url).some((url) => url.includes("169.254"))).toBe(false);
    });

    it("refuses plain http on the internet and link-local addresses without asking anything", async () => {
        const request = vi.fn<ProbeRequest>();
        for (const address of [
            "http://169.254.169.254/latest",
            "http://metadata.google.internal",
            "http://api.acme.test",
            "https://[::1]"
        ]) {
            expect(await discoverProvider(address, undefined, request)).toEqual({
                state: "refused"
            });
        }
        expect(request).not.toHaveBeenCalled();
    });

    it("gives up on a server that never answers, within the probe budget", async () => {
        const request: ProbeRequest = (_url, init) =>
            new Promise((_, reject) =>
                init.signal.addEventListener("abort", () => reject(init.signal.reason))
            );
        const started = Date.now();
        const found = await discoverProvider("https://slow.acme.test", undefined, request, {
            probeMs: 40,
            totalMs: 150
        });
        expect(found).toMatchObject({ state: "unreachable" });
        expect(found.state === "unreachable" ? found.probes : 99).toBeLessThanOrEqual(PROBE_BUDGET);
        expect(Date.now() - started).toBeLessThan(2000);
    });

    it("asks at most the probe budget, and says unknown when nothing it knows answered", async () => {
        const { request, asked } = server({});
        const found = await discoverProvider("https://quiet.acme.test", undefined, request);
        expect(found).toMatchObject({ state: "unknown", auth: "unknown" });
        expect(asked.length).toBeLessThanOrEqual(PROBE_BUDGET);
    });

    it("finds a real model server on this machine through its own request", async () => {
        const { createServer } = await import("node:http");
        const asked: string[] = [];
        const web = createServer((req, res) => {
            asked.push(req.url ?? "");
            res.setHeader("content-type", "application/json");
            if (req.url !== "/v1/models") {
                res.statusCode = 404;
                return res.end("{}");
            }
            res.end(JSON.stringify({ object: "list", data: [{ id: "house-model" }] }));
        });
        await new Promise<void>((done) => web.listen(0, "127.0.0.1", done));
        try {
            const port = (web.address() as { port: number }).port;
            const found = await discoverProvider(`http://127.0.0.1:${port}`);
            expect(found).toMatchObject({
                state: "found",
                baseUrl: `http://127.0.0.1:${port}/v1`,
                models: ["house-model"]
            });
            expect(asked).toContain("/v1/models");
        } finally {
            web.close();
        }
    });

    it("never follows an answer to another address on the local network", async () => {
        const urls: string[] = [];
        const request: ProbeRequest = async (url) => {
            urls.push(url);
            return new Response("{}", {
                status: 401,
                headers: {
                    "www-authenticate":
                        'Bearer resource_metadata="http://192.168.1.1/.well-known/oauth-protected-resource"'
                }
            });
        };
        await discoverProvider("http://10.0.0.5:8000", undefined, request);
        expect(urls.length).toBeGreaterThan(0);
        expect(urls.every((url) => url.startsWith("http://10.0.0.5:8000/"))).toBe(true);
    });

    it("treats a guarded-fetch refusal as a refused address", async () => {
        const { RefusedAddressError } = await import("@/lib/safe-fetch");
        const request: ProbeRequest = async () => {
            throw new RefusedAddressError();
        };
        expect(await discoverProvider("https://rebinds.acme.test", undefined, request)).toEqual({
            state: "refused"
        });
    });
});
