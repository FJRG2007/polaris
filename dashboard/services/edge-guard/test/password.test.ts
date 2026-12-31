/**
 * A service with a password, asked for the way Traefik asks and through the proxy:
 * who gets in, what a wrong one costs, what stays open, and what an older guard does.
 */

import { connect } from "node:net";
import type { AddressInfo } from "node:net";
import type { GuardConfig } from "../src/authz.js";
import { createGuardServer } from "../src/server.js";
import { createServer, type Server } from "node:http";
import { hashLinkPassword } from "@polaris/core/link-password";
import { createProxyServer, ORIGIN_HEADER } from "../src/proxy.js";
import { PASSWORD_TRIES, resetPasswordGate } from "../src/password-gate.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
    decodeGuardRule,
    encodeGuardRule,
    signEdgeOrigin,
    type GuardRule
} from "@polaris/core/waf";

const SECRET = "test-secret-at-least-16-chars";
const RIGHT = "correcta ñ horse";
let now = 1_800_000_000;
let hash = "";
let guard: Server;
let proxy: Server;
let app: Server;
let reached = 0;

const url = (server: Server) => `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const listen = (server: Server) =>
    new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
const config = (): GuardConfig => ({
    secret: SECRET,
    authorizeUrl: "https://polaris",
    cookieName: "polaris.edge",
    now
});
const basic = (password: string) => `Basic ${Buffer.from(`:${password}`).toString("base64")}`;
const rule = (change: Partial<GuardRule> = {}) =>
    encodeGuardRule({
        deny: ["192.0.2.1"],
        requireLogin: false,
        rules: [],
        password: { hash, open: ["/api/hooks"] },
        ...change
    });

beforeAll(async () => {
    hash = await hashLinkPassword(RIGHT);
    guard = createGuardServer(config);
    proxy = createProxyServer(config);
    app = createServer((_, res) => {
        reached += 1;
        res.end("the app");
    });
    app.on("upgrade", (_, socket) => {
        reached += 1;
        socket.end("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: x\r\n\r\n");
    });
    await Promise.all([listen(guard), listen(proxy), listen(app)]);
});
afterAll(() => {
    for (const server of [guard, proxy, app]) server.close();
});
beforeEach(() => {
    now = 1_800_000_000;
    reached = 0;
    resetPasswordGate();
});

const ask = (headers: Record<string, string> = {}, change?: Partial<GuardRule>) =>
    fetch(`${url(guard)}/authz`, {
        headers: {
            "x-polaris-waf": rule(change),
            "x-forwarded-for": "198.51.100.4",
            "x-forwarded-host": "shop.example.com",
            "x-forwarded-proto": "https",
            "x-forwarded-uri": "/",
            accept: "text/html",
            ...headers
        },
        redirect: "manual"
    });

const enter = async () => {
    const answer = await ask({ authorization: basic(RIGHT), "x-polaris-password": "1" });
    expect(answer.status).toBe(302);
    return answer.headers.get("set-cookie")!;
};

describe("a service with a password", () => {
    it("shows a page that asks, in the visitor's language, and never the app", async () => {
        const answer = await ask({ "accept-language": "es" });
        expect(answer.status).toBe(401);
        expect(answer.headers.get("cache-control")).toBe("no-store");
        expect(answer.headers.get("www-authenticate")).toBeNull();
        const page = await answer.text();
        expect(page).toContain("Este sitio pide una contraseña");
        expect(page).toContain("shop.example.com");
        expect(page).not.toContain(hash);
    });

    it("lets a browser in with a cookie that works on this host and ends", async () => {
        const set = await enter();
        expect(set).toMatch(/HttpOnly; SameSite=Lax; Max-Age=604800; Secure/);
        const cookie = set.split(";")[0]!;
        expect((await ask({ cookie })).status).toBe(200);
        expect((await ask({ cookie, "x-forwarded-host": "other.example.com" })).status).toBe(401);
        expect((await ask({ cookie: cookie.replace(/=\d+/, "=1900000000") })).status).toBe(401);
        now += 604_800;
        expect((await ask({ cookie })).status).toBe(401);
    });

    it("asks everybody again when the password changes", async () => {
        const cookie = (await enter()).split(";")[0]!;
        const next = await hashLinkPassword("another one");
        expect((await ask({ cookie }, { password: { hash: next, open: [] } })).status).toBe(401);
    });

    it("lets a program in with it in the address, and answers one in a line", async () => {
        expect((await ask({ authorization: basic(RIGHT) })).status).toBe(200);
        const wrong = await ask({ authorization: basic("nope"), accept: "*/*" });
        expect(wrong.status).toBe(401);
        expect(wrong.headers.get("www-authenticate")).toContain("Basic");
        expect(await wrong.text()).toBe("This site needs a password.\n");
        expect((await ask({ authorization: "Bearer abc" })).status).toBe(401);
    });

    it("stops an address that keeps guessing, even once it has it right, and not the others", async () => {
        const attempt = (password: string, from = "198.51.100.4") =>
            ask({
                authorization: basic(password),
                "x-polaris-password": "1",
                "x-forwarded-for": from
            });
        const guesses = await Promise.all(
            Array.from({ length: PASSWORD_TRIES + 5 }, (_, i) => attempt(`guess ${i}`))
        );
        expect(guesses.filter((one) => one.status === 401).length).toBeLessThanOrEqual(
            PASSWORD_TRIES
        );
        for (let i = 0; i <= PASSWORD_TRIES; i++) await attempt("x");
        const limited = await attempt(RIGHT);
        expect(limited.status).toBe(429);
        expect(limited.headers.get("www-authenticate")).toBeNull();
        expect((await attempt(RIGHT, "198.51.100.5")).status).toBe(302);
        now += 601;
        expect((await attempt(RIGHT)).status).toBe(302);
    }, 20_000);

    it("leaves open only what is under the paths it names", async () => {
        const at = async (uri: string) => (await ask({ "x-forwarded-uri": uri })).status;
        expect(await at("/api/hooks")).toBe(200);
        expect(await at("/api/hooks/stripe?a=/../")).toBe(200);
        for (const uri of [
            "/api/hooksecret",
            "/api/hooks/../admin",
            "/api/hooks/%2e%2e/admin",
            "/api/hooks/..%2fadmin",
            "/api/hooks/..;/admin",
            "/api/hooks/%252e%252e/admin",
            "//api/hooks",
            "/api/hooks/\\..\\admin",
            "/x?/api/hooks"
        ])
            expect([uri, await at(uri)]).toEqual([uri, 401]);
    });

    it("comes after a refusal and before the login", async () => {
        expect((await ask({ "x-forwarded-for": "192.0.2.1" })).status).toBe(403);
        expect((await ask({}, { requireLogin: true })).status).toBe(401);
        const past = await ask({ authorization: basic(RIGHT) }, { requireLogin: true });
        expect(past.headers.get("location")).toContain("/edge/authorize");
    });

    it("asks for a sign-in on a guard from before passwords, and when it cannot be read", () => {
        const sent = JSON.parse(Buffer.from(rule(), "base64").toString());
        expect(sent.l).toBe(true);
        expect(decodeGuardRule(rule()).requireLogin).toBe(false);
        const broken = Buffer.from(JSON.stringify({ ...sent, pw: { h: "?" } })).toString("base64");
        expect(decodeGuardRule(broken)).toMatchObject({ requireLogin: true });
    });
});

describe("the same service behind the proxy", () => {
    const headers = (change?: Partial<GuardRule>) => ({
        [ORIGIN_HEADER]: signEdgeOrigin(url(app), SECRET),
        "x-polaris-waf": rule(change),
        "x-forwarded-for": "198.51.100.4",
        "x-forwarded-host": "shop.example.com"
    });

    it("is reached only with it, a request with a body included", async () => {
        expect((await fetch(url(proxy), { headers: headers() })).status).toBe(401);
        expect(reached).toBe(0);
        const sent = await fetch(url(proxy), {
            method: "POST",
            body: "x".repeat(200_000),
            headers: { ...headers(), authorization: basic(RIGHT) }
        });
        expect(await sent.text()).toBe("the app");
    });

    const upgrade = (sent: Record<string, string>) =>
        new Promise<string>((done) => {
            const lines = Object.entries(sent).map(([name, value]) => `${name}: ${value}\r\n`);
            const socket = connect((proxy.address() as AddressInfo).port, "127.0.0.1", () =>
                socket.write(
                    `GET /ws HTTP/1.1\r\nHost: shop.example.com\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n${lines.join("")}\r\n`
                )
            );
            let text = "";
            socket.on("data", (chunk) => (text += chunk));
            socket.on("close", () => done(text.split("\r\n")[0] ?? ""));
        });

    it("judges a live connection by the same rule", async () => {
        expect(await upgrade(headers())).toBe("HTTP/1.1 401 Unauthorized");
        const barred = { ...headers({ password: undefined }), "x-forwarded-for": "192.0.2.1" };
        expect(await upgrade(barred)).toBe("HTTP/1.1 403 Forbidden");
        expect(reached).toBe(0);
        expect(await upgrade(headers({ password: undefined }))).toContain("101");
        const cookie = (await enter()).split(";")[0]!;
        expect(await upgrade({ ...headers(), cookie })).toContain("101");
    });
});
