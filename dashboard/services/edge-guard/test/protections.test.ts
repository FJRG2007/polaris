/**
 * The protections at the guard: what each one refuses, what it leaves alone, and that a
 * sign-in reaches the service exactly as it was sent.
 *
 * The decisions are asked of `evaluate`, and the ones that read a body or change a page go
 * through the real proxy in front of a real origin.
 */

import { AddressInfo } from "node:net";
import { createHash } from "node:crypto";
import { mazePage } from "../src/maze.js";
import { createServer, type Server } from "node:http";
import { createProxyServer, ORIGIN_HEADER } from "../src/proxy.js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { evaluate, type GuardConfig, type GuardRequest } from "../src/authz.js";
import { EDGE_PASS_COOKIE, encodeGuardRule, signEdgeOrigin } from "@polaris/core/waf";
import { createRateCounter, NO_WAF_PROTECTIONS, type WafProtections } from "@polaris/core";

const SECRET = "test-secret-at-least-16-chars";
const HOST = "shop.example.com";
const CHROME =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0 Safari/537.36";

const cfg = (now = 1_800_000_000): GuardConfig => ({
    secret: SECRET,
    authorizeUrl: "https://polaris",
    cookieName: "polaris.edge",
    now,
    nonce: "fixed"
});

const header = (protections: Partial<WafProtections>, rules: never[] | object[] = []) =>
    encodeGuardRule({
        deny: [],
        requireLogin: false,
        rules: rules as never,
        protections: { ...NO_WAF_PROTECTIONS, ...protections }
    });

const ask = (wafHeader: string, extra: Partial<GuardRequest> = {}): GuardRequest => ({
    wafHeader,
    forwardedFor: "203.0.113.9",
    forwardedHost: HOST,
    forwardedUri: "/",
    forwardedProto: "https",
    forwardedMethod: "GET",
    userAgent: CHROME,
    accept: "text/html",
    acceptLanguage: "en",
    ...extra
});

function solve(challenge: string, bits: number): string {
    for (let counter = 0; ; counter += 1) {
        const digest = createHash("sha256").update(`${challenge}:${counter}`).digest();
        if (digest.readUInt32BE(0) >>> (32 - bits) === 0) return String(counter);
    }
}

describe("limits", () => {
    const login = header({
        loginLimit: { enabled: true, requests: 3, windowSec: 60, blockSec: 600 }
    });
    const attempt = { forwardedMethod: "POST", forwardedUri: "/api/auth/sign-in/email" };

    it("stops an address that keeps trying to sign in, and says until when", () => {
        const limiter = createRateCounter();
        const go = (extra = {}, now?: number) =>
            evaluate(ask(login, { ...attempt, ...extra }), { ...cfg(now), limiter });
        for (let index = 0; index < 3; index += 1) expect(go().status).toBe(200);
        expect(go()).toMatchObject({
            status: 403,
            cause: "rate_limited",
            limited: true,
            until: (1_800_000_000 + 600) * 1000
        });
        // Another person, another site and an ordinary page are not its business.
        expect(go({ forwardedFor: "203.0.113.10" }).status).toBe(200);
        expect(go({ forwardedHost: "other.example.com" }).status).toBe(200);
        expect(go({ forwardedMethod: "GET" }).status).toBe(200);
        // And it is over when it said it would be.
        expect(go({}, 1_800_000_000 + 599).status).toBe(403);
        expect(go({}, 1_800_000_000 + 600).status).toBe(200);
    });

    it("counts one IPv6 line as one visitor", () => {
        const limiter = createRateCounter();
        const from = (ip: string) =>
            evaluate(ask(login, { ...attempt, forwardedFor: ip }), { ...cfg(), limiter }).status;
        expect([1, 2, 3].map((n) => from(`2001:db8:1:2::${n}`))).toEqual([200, 200, 200]);
        expect(from("2001:db8:1:2:aaaa::4")).toBe(403);
        expect(from("2001:db8:1:3::1")).toBe(200);
    });

    it("lets a rule step over them, and counts nothing without a counter", () => {
        const skip = {
            name: "partner",
            enabled: true,
            action: "skip",
            skip: ["rate_limits"],
            conditions: [{ field: "ip", operator: "equals", values: ["203.0.113.9"] }]
        };
        const limiter = createRateCounter();
        const free = header(
            { loginLimit: { enabled: true, requests: 1, windowSec: 60, blockSec: 60 } },
            [skip]
        );
        for (let index = 0; index < 5; index += 1)
            expect(evaluate(ask(free, attempt), { ...cfg(), limiter }).status).toBe(200);
        for (let index = 0; index < 5; index += 1)
            expect(evaluate(ask(login, attempt), cfg()).status).toBe(200);
    });

    it("applies a limit to its own part of the site", () => {
        const limiter = createRateCounter();
        const rule = header({
            rateLimits: [
                {
                    name: "api",
                    enabled: true,
                    path: "/api",
                    methods: [],
                    requests: 1,
                    windowSec: 60,
                    action: "challenge",
                    blockSec: 60
                }
            ]
        });
        const at = (uri: string) =>
            evaluate(ask(rule, { forwardedUri: uri }), { ...cfg(), limiter }).status;
        expect(at("/api/one")).toBe(200);
        expect(at("/apis")).toBe(200);
        expect(at("/api/two?x=1")).toBe(503);
        expect(at("/")).toBe(200);
    });
});

describe("bots", () => {
    it("refuses the kinds of model crawler that were chosen and no other", () => {
        const rule = header({ crawlers: ["training"] });
        const as = (userAgent: string, forwardedUri = "/") =>
            evaluate(ask(rule, { userAgent, forwardedUri }), cfg()).status;
        expect(as("Mozilla/5.0; compatible; GPTBot/1.2")).toBe(403);
        expect(as("Mozilla/5.0; compatible; GPTBot/1.2", "/robots.txt")).toBe(200);
        expect(as("Mozilla/5.0; compatible; OAI-SearchBot/1.0")).toBe(200);
        expect(as(CHROME)).toBe(200);
    });

    it("asks a script for the browser check and lets a browser through", () => {
        const rule = header({ botFight: true });
        expect(evaluate(ask(rule, { userAgent: "python-requests/2.31" }), cfg()).status).toBe(503);
        expect(evaluate(ask(rule), cfg()).status).toBe(200);
    });

    it("keeps images for the site and the ones it names", () => {
        const rule = header({ hotlink: true, hotlinkAllow: ["partner.example"] });
        const from = (referer?: string, forwardedUri = "/a/photo.JPG?w=200") =>
            evaluate(ask(rule, { referer, forwardedUri }), cfg()).status;
        expect(from("https://thief.example/page")).toBe(403);
        expect(from("https://news.partner.example/")).toBe(200);
        expect(from(`https://${HOST}/`)).toBe(200);
        expect(from(undefined)).toBe(200);
        expect(from("https://thief.example/page", "/about")).toBe(200);
    });
});

describe("the browser check", () => {
    const rule = {
        name: "ask",
        enabled: true,
        action: "challenge",
        conditions: [{ field: "path", operator: "starts_with", values: ["/admin"] }]
    };
    const blockAll = {
        name: "never",
        enabled: true,
        action: "block",
        conditions: [{ field: "path", operator: "starts_with", values: ["/admin/secret"] }]
    };

    it("is asked by a rule, lasts as long as the scope says, and lets later rules decide", () => {
        const wafHeader = header({ challengeMinutes: 60 }, [rule, blockAll]);
        expect(evaluate(ask(wafHeader), cfg()).status).toBe(200);
        const first = evaluate(ask(wafHeader, { forwardedUri: "/admin" }), cfg());
        if (first.status !== 503 || !("challenge" in first)) throw new Error("no challenge");
        expect(first.lasts).toBe(3600);
        const cookie = `${EDGE_PASS_COOKIE}=${first.challenge}.${solve(first.challenge, first.bits)}`;
        const again = (uri: string, now?: number) =>
            evaluate(ask(wafHeader, { forwardedUri: uri, cookie }), cfg(now)).status;
        expect(again("/admin")).toBe(200);
        expect(again("/admin", 1_800_000_000 + 3599)).toBe(200);
        expect(again("/admin", 1_800_000_000 + 3601)).toBe(503);
        expect(again("/admin/secret")).toBe(403);
    });
});

describe("through the proxy", () => {
    const LEAKED = "password123";
    const suffixOf = (value: string) =>
        createHash("sha1").update(value).digest("hex").toUpperCase().slice(5);
    let origin: Server;
    let proxy: Server;
    let originUrl = "";
    let proxyUrl = "";
    let seen: { body: string; leaked: string | undefined }[] = [];
    let page = "<html><body>hi</body></html>";
    let policy: string | undefined;
    const realFetch = globalThis.fetch;
    const lookups: string[] = [];

    beforeAll(async () => {
        origin = createServer((req, res) => {
            const chunks: Buffer[] = [];
            req.on("data", (chunk: Buffer) => chunks.push(chunk));
            req.on("end", () => {
                seen.push({
                    body: Buffer.concat(chunks).toString("utf8"),
                    leaked: req.headers["x-polaris-leaked-password"] as string | undefined
                });
                res.writeHead(200, {
                    "content-type": "text/html",
                    ...(policy ? { "content-security-policy": policy } : {})
                });
                res.end(page);
            });
        });
        await new Promise<void>((done) => origin.listen(0, "127.0.0.1", done));
        originUrl = `http://127.0.0.1:${(origin.address() as AddressInfo).port}`;
        proxy = createProxyServer(() => cfg());
        await new Promise<void>((done) => proxy.listen(0, "127.0.0.1", done));
        proxyUrl = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
        vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
            const target = String(url);
            if (!target.includes("pwnedpasswords.com")) return realFetch(url, init);
            lookups.push(target);
            return new Response(`${suffixOf(LEAKED)}:1000\r\n${"0".repeat(35)}:0`);
        });
    });
    afterAll(async () => {
        vi.unstubAllGlobals();
        await new Promise<void>((done) => proxy.close(() => done()));
        await new Promise<void>((done) => origin.close(() => done()));
    });

    const send = (
        protections: Partial<WafProtections>,
        path: string,
        init: RequestInit & { headers?: Record<string, string> } = {}
    ) =>
        realFetch(`${proxyUrl}${path}`, {
            ...init,
            headers: {
                [ORIGIN_HEADER]: signEdgeOrigin(originUrl, SECRET),
                "x-polaris-waf": header(protections),
                "user-agent": CHROME,
                ...init.headers
            }
        });
    const signIn = (
        leaked: WafProtections["leaked"],
        body: string,
        type = "application/x-www-form-urlencoded",
        headers: Record<string, string> = {}
    ) => {
        seen = [];
        return send({ leaked }, "/login", {
            method: "POST",
            body,
            headers: { "content-type": type, ...headers }
        });
    };

    it("refuses a sign-in with a public password before the service sees it", async () => {
        const response = await signIn("block", `user=ana&password=${LEAKED}`);
        expect(response.status).toBe(403);
        expect(await response.text()).toContain("leaked_password");
        expect(seen).toEqual([]);
        // Only the start of the hash ever left.
        expect(lookups.at(-1)).toMatch(/\/range\/[0-9A-F]{5}$/);
    });

    it("marks it instead when asked to, and hands the body over untouched", async () => {
        const body = JSON.stringify({ user: { email: "ana@example.com", password: LEAKED } });
        expect((await signIn("mark", body, "application/json")).status).toBe(200);
        expect(seen).toEqual([{ body, leaked: "1" }]);
    });

    it("lets a good password by, and never takes a visitor's word for the mark", async () => {
        const body = "password=correct+horse+battery+staple+91";
        const response = await signIn("block", body, undefined, {
            "x-polaris-leaked-password": "1"
        });
        expect(response.status).toBe(200);
        expect(seen).toEqual([{ body, leaked: undefined }]);
    });

    it("leaves a body it cannot read, and one that is no sign-in, as they are", async () => {
        expect((await signIn("block", "{not json", "application/json")).status).toBe(200);
        expect(seen[0]?.body).toBe("{not json");
        const asked = lookups.length;
        seen = [];
        await send({ leaked: "block" }, "/comments", {
            method: "POST",
            body: `password=${LEAKED}`,
            headers: { "content-type": "application/x-www-form-urlencoded" }
        });
        expect(seen).toHaveLength(1);
        expect(lookups).toHaveLength(asked);
    });

    it("swaps a script from an unsafe host, unless the page's policy would stop it", async () => {
        page = `<html><head><script src="https://cdn.polyfill.io/v3/polyfill.min.js?features=fetch"></script></head></html>`;
        const swapped = await (await send({ safeLibraries: true }, "/")).text();
        expect(swapped).toContain(
            `src="https://cdnjs.cloudflare.com/polyfill/v3/polyfill.min.js?features=fetch"`
        );
        policy = "script-src 'self' https://cdn.polyfill.io";
        expect(await (await send({ safeLibraries: true }, "/")).text()).toBe(page);
        policy = undefined;
        expect(await (await send({}, "/")).text()).toBe(page);
    });

    it("sends a refused crawler into the maze, and the site never hears of it", async () => {
        seen = [];
        const response = await send({ crawlers: ["training"], labyrinth: true }, "/post/1", {
            headers: { "user-agent": "GPTBot/1.2" }
        });
        const text = await response.text();
        expect(response.status).toBe(200);
        expect(response.headers.get("x-robots-tag")).toBe("noindex, nofollow");
        expect(text.match(/<a rel="nofollow"/g)).toHaveLength(8);
        expect(seen).toEqual([]);
        expect(mazePage("/post/1")).toBe(text);
        expect(mazePage("/post/2")).not.toBe(text);
    });
});
