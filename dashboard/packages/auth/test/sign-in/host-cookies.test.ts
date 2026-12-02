/**
 * Signing in and staying signed in through the cookie boundary
 * (`serveOnTheWire`), against a real better-auth instance on an in-memory store
 * configured the way Polaris runs it: over HTTPS every cookie is `__Host-`, over
 * plain HTTP the names stay what they were, a browser that still holds an old
 * name is carried over without being signed out, and a cookie tossed in from a
 * sibling domain cannot displace the real session.
 *
 * The browser is a cookie jar that keeps what a real one would: a `__Host-`
 * cookie only with Secure, Path=/ and no Domain.
 */

import { betterAuth } from "better-auth";
import type { Auth } from "../../src/auth.js";
import { serveOnTheWire } from "../../src/wire.js";
import { beforeEach, describe, expect, it } from "vitest";
import { parseSetCookieHeader } from "better-auth/cookies";
import { memoryAdapter } from "better-auth/adapters/memory";
import { readWireCookies } from "@polaris/core/host-cookies";
import { deviceAccountsPlugin, listDeviceAccounts } from "../../src/device-accounts.js";

const HTTPS_BASE = "https://polaris.fixture.test";
const PASSWORD = "Fixture-Password-123";
const SESSION = "polaris.session_token";

type Db = Record<string, Record<string, unknown>[]>;

let auth: Auth;

function createTestAuth(): Auth {
    const db: Db = { user: [], session: [], account: [], verification: [] };
    return betterAuth({
        baseURL: HTTPS_BASE,
        secret: "fixture-secret-value-0123456789abcdef",
        database: memoryAdapter(db),
        emailAndPassword: { enabled: true },
        // As createAuth sets it: bare names inside, the prefix at the boundary.
        advanced: { cookiePrefix: "polaris", useSecureCookies: false },
        plugins: [deviceAccountsPlugin()]
    }) as unknown as Auth;
}

interface Transport {
    readonly https: boolean;
    readonly secureFallback?: boolean;
}

/** A browser: the cookies it holds, and the rules it keeps them by. */
class Browser {
    readonly jar = new Map<string, string>();

    cookieHeader(): string | null {
        if (this.jar.size === 0) return null;
        return Array.from(this.jar, ([name, value]) => `${name}=${value}`).join("; ");
    }

    take(response: Response): void {
        for (const line of response.headers.getSetCookie()) {
            for (const [name, attributes] of parseSetCookieHeader(line)) {
                if (name.startsWith("__Host-")) {
                    // What a browser insists on before it keeps one at all.
                    expect(attributes.secure, line).toBe(true);
                    expect(attributes.path, line).toBe("/");
                    expect(attributes.domain, line).toBeUndefined();
                }
                expect(attributes.domain, line).toBeUndefined();
                if (attributes["max-age"] === 0 || attributes.value === "") this.jar.delete(name);
                else this.jar.set(name, attributes.value);
            }
        }
    }
}

function request(browser: Browser, path: string, transport: Transport, body?: unknown): Request {
    const base = transport.https ? HTTPS_BASE : "http://polaris.local";
    const headers = new Headers({
        origin: base,
        "x-forwarded-proto": transport.https ? "https" : "http"
    });
    const cookie = browser.cookieHeader();
    if (cookie) headers.set("cookie", cookie);
    if (body !== undefined) headers.set("content-type", "application/json");
    return new Request(`${base}/api/auth${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers,
        body: body === undefined ? undefined : JSON.stringify(body)
    });
}

async function serve(browser: Browser, path: string, transport: Transport, body?: unknown) {
    const response = await serveOnTheWire(
        request(browser, path, transport, body),
        transport.secureFallback ?? false,
        (translated) => auth.handler(translated)
    );
    browser.take(response);
    return response;
}

async function signUp(name: string): Promise<void> {
    await (
        auth.api as unknown as {
            signUpEmail(input: {
                body: { email: string; password: string; name: string };
            }): Promise<unknown>;
        }
    ).signUpEmail({ body: { email: `${name}@fixture.test`, password: PASSWORD, name } });
}

async function signIn(browser: Browser, name: string, transport: Transport, rememberMe = true) {
    const response = await serve(browser, "/sign-in/email", transport, {
        email: `${name}@fixture.test`,
        password: PASSWORD,
        rememberMe
    });
    expect(response.status).toBe(200);
    return response;
}

async function whoIsSignedIn(browser: Browser, transport: Transport): Promise<string | null> {
    const response = await serve(browser, "/get-session", transport);
    const session = (await response.json()) as { user?: { email?: string } } | null;
    return session?.user?.email ?? null;
}

beforeEach(async () => {
    auth = createTestAuth();
    await signUp("ada");
    await signUp("bob");
});

describe("over HTTPS", () => {
    const https = { https: true };

    it("signs in with __Host- cookies only, and stays signed in", async () => {
        const browser = new Browser();
        const response = await signIn(browser, "ada", https);
        const set = response.headers.getSetCookie().filter((line) => !/Max-Age=0/.test(line));
        expect(set.length).toBeGreaterThan(0);
        for (const line of set) expect(line).toMatch(/^__Host-polaris\./);
        expect([...browser.jar.keys()]).toContain(`__Host-${SESSION}`);
        expect([...browser.jar.keys()].some((name) => !name.startsWith("__Host-"))).toBe(false);
        expect(await whoIsSignedIn(browser, https)).toBe("ada@fixture.test");
    });

    it("signs out the __Host- session", async () => {
        const browser = new Browser();
        await signIn(browser, "ada", https);
        await serve(browser, "/sign-out", https, {});
        expect(browser.jar.has(`__Host-${SESSION}`)).toBe(false);
        expect(await whoIsSignedIn(browser, https)).toBeNull();
    });

    it("keeps the real session when a sibling tosses in a cookie of the old name", async () => {
        const victim = new Browser();
        await signIn(victim, "ada", https);
        // A valid session of somebody else's, planted under the old name - what a
        // Domain=<parent> cookie from a neighbouring instance looks like here.
        const attacker = new Browser();
        await signIn(attacker, "bob", { https: false });
        const planted = attacker.jar.get(SESSION)!;
        for (const order of ["before", "after"] as const) {
            const jar = new Map(victim.jar);
            victim.jar.clear();
            if (order === "before") victim.jar.set(SESSION, planted);
            for (const [name, value] of jar) if (name !== SESSION) victim.jar.set(name, value);
            if (order === "after") victim.jar.set(SESSION, planted);
            expect(await whoIsSignedIn(victim, https)).toBe("ada@fixture.test");
        }
    });

    it("lists each account a browser holds once", async () => {
        const browser = new Browser();
        await signIn(browser, "ada", https);
        await signIn(browser, "bob", https);
        const headers = new Headers({
            cookie: readWireCookies(browser.cookieHeader()).header ?? ""
        });
        const accounts = await listDeviceAccounts(auth, headers);
        expect(accounts.map((account) => account.email).sort()).toEqual([
            "ada@fixture.test",
            "bob@fixture.test"
        ]);
    });
});

describe("a browser signed in before the update", () => {
    it("is still signed in over HTTPS, and is moved to __Host- on the way", async () => {
        const browser = new Browser();
        // What a deployment wrote before this change: bare names.
        await signIn(browser, "ada", { https: false });
        const token = browser.jar.get(SESSION)!;
        expect(token).toBeTruthy();

        const response = await serve(browser, "/get-session", { https: true });
        const session = (await response.json()) as { user?: { email?: string } } | null;
        expect(session?.user?.email).toBe("ada@fixture.test");
        const carried = response.headers
            .getSetCookie()
            .find((line) => line.startsWith(`__Host-${SESSION}=`))!;
        expect(carried).toContain("Max-Age=2592000");
        expect(browser.jar.get(`__Host-${SESSION}`)).toBe(token);
        expect(browser.jar.has(SESSION)).toBe(false);
        expect(await whoIsSignedIn(browser, { https: true })).toBe("ada@fixture.test");
    });

    it("keeps a 'don't remember me' session ending with the browser", async () => {
        const browser = new Browser();
        await signIn(browser, "ada", { https: false }, false);
        const response = await serve(browser, "/get-session", { https: true });
        const carried = response.headers
            .getSetCookie()
            .find((line) => line.startsWith(`__Host-${SESSION}=`))!;
        expect(carried).not.toContain("Max-Age");
        expect(await whoIsSignedIn(browser, { https: true })).toBe("ada@fixture.test");
    });

    it("on a deployment that had asked for __Secure- names, too", async () => {
        const browser = new Browser();
        await signIn(browser, "ada", { https: false, secureFallback: true });
        expect(browser.jar.has(`__Secure-${SESSION}`)).toBe(true);
        expect(await whoIsSignedIn(browser, { https: true })).toBe("ada@fixture.test");
        expect(browser.jar.has(`__Host-${SESSION}`)).toBe(true);
        expect(browser.jar.has(`__Secure-${SESSION}`)).toBe(false);
    });
});

describe("over plain HTTP (the LAN)", () => {
    const http = { https: false };

    it("signs in with the names it always used, and stays signed in", async () => {
        const browser = new Browser();
        await signIn(browser, "ada", http);
        expect(browser.jar.has(SESSION)).toBe(true);
        expect([...browser.jar.keys()].some((name) => name.startsWith("__"))).toBe(false);
        expect(await whoIsSignedIn(browser, http)).toBe("ada@fixture.test");
    });

    it("keeps __Secure- names where the deployment asks for them", async () => {
        const browser = new Browser();
        await signIn(browser, "ada", { https: false, secureFallback: true });
        expect(browser.jar.has(`__Secure-${SESSION}`)).toBe(true);
        expect(await whoIsSignedIn(browser, { https: false, secureFallback: true })).toBe(
            "ada@fixture.test"
        );
    });
});
