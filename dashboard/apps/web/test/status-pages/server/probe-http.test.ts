/**
 * The HTTP check against a real server: the request it sends, the redirects it
 * follows when asked, and what it never carries to another origin. The address
 * rule is opened to this test's own loopback server only.
 */

import * as http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type * as Checks from "@polaris-app/status-pages/src/model/checks";
import { probe, probeIcmp } from "@polaris-app/status-pages/src/lib/probe";
import { evaluate, type CheckSpec } from "@polaris-app/status-pages/src/model/checks";

vi.mock("@polaris-app/status-pages/src/model/checks", async (original) => ({
    ...(await original<typeof Checks>()),
    addressAllowed: (address: string) => address === "127.0.0.1"
}));

const seen: { method: string; url: string; key: string | undefined; body: string }[] = [];
let base = "";
let other = "";
const servers: http.Server[] = [];

async function listen(handler: http.RequestListener): Promise<string> {
    const server = http.createServer(handler);
    servers.push(server);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

beforeAll(async () => {
    const record: http.RequestListener = (request, response) => {
        let body = "";
        request.on("data", (chunk) => (body += chunk));
        request.on("end", () => {
            const url = request.url ?? "";
            seen.push({
                method: request.method ?? "",
                url,
                key: request.headers["x-key"] as string | undefined,
                body
            });
            const to = (location: string, status = 302) =>
                response.writeHead(status, { location }).end();
            if (url === "/moved") return to("/ok");
            if (url === "/away") return to(`${other}/ok`, 307);
            if (url === "/loop") return to("/loop");
            if (url === "/inside") return to("http://127.0.0.2/");
            response.end(JSON.stringify({ data: { status: "ok" } }));
        });
    };
    base = await listen(record);
    other = await listen(record);
});

afterAll(() => {
    for (const server of servers) server.close();
});

const spec = (path: string, patch: Partial<CheckSpec> = {}): CheckSpec => ({
    kind: "http",
    target: `${base}${path}`,
    port: null,
    expectStatus: 200,
    keyword: "",
    dnsType: null,
    dnsExpect: "",
    timeoutMs: 3000,
    followRedirects: true,
    ...patch
});

const run = async (check: CheckSpec) => evaluate(check, await probe(check));

describe("an HTTP check", () => {
    it("sends the method, headers and body it was given", async () => {
        seen.length = 0;
        const check = spec("/ok", { method: "POST", headers: "X-Key: s3", requestBody: "ping" });
        expect(await run(check)).toMatchObject({ ok: true, error: null });
        expect(seen[0]).toMatchObject({ method: "POST", key: "s3", body: "ping" });
    });

    it("reads a JSON value and the absence of a word", async () => {
        const json = { jsonPath: "data.status", jsonExpect: "ok" };
        expect((await run(spec("/ok", json))).ok).toBe(true);
        expect((await run(spec("/ok", { ...json, jsonExpect: "no" }))).error).toBe("json");
        const absent = { keyword: "status", keywordAbsent: true };
        expect((await run(spec("/ok", absent))).error).toBe("keywordPresent");
    });

    it("follows a redirect only when asked", async () => {
        expect((await run(spec("/moved"))).ok).toBe(true);
        expect((await run(spec("/moved", { followRedirects: false }))).error).toBe("status");
    });

    it("keeps its headers and body from another origin", async () => {
        seen.length = 0;
        const check = spec("/away", { method: "POST", headers: "X-Key: s3", requestBody: "ping" });
        await run(check);
        expect(seen[1]).toMatchObject({ method: "POST", url: "/ok", body: "" });
        expect(seen[1]?.key).toBeUndefined();
    });

    it("stops a loop, and refuses a redirect to an address it may not dial", async () => {
        expect((await run(spec("/loop"))).error).toBe("redirects");
        expect((await run(spec("/inside"))).error).toBe("blocked");
    });
});

describe("a ping", () => {
    const answer = (code: string | number | null, output: string) => async () => ({
        code,
        output
    });

    it("reads the round trip, and tells a missing tool from silence", async () => {
        const reply = "64 bytes from 127.0.0.1: icmp_seq=1 ttl=64 time=12.4 ms";
        expect(await probeIcmp("127.0.0.1", 2000, answer(0, reply))).toEqual({
            kind: "tcp",
            latencyMs: 12
        });
        expect(await probeIcmp("127.0.0.1", 2000, answer(1, ""))).toMatchObject({
            error: "timeout"
        });
        expect(await probeIcmp("127.0.0.1", 2000, answer("ENOENT", ""))).toMatchObject({
            error: "pingUnavailable"
        });
    });
});
