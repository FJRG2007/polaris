/**
 * Whatever sends the browser round, the middleware cuts it with a page before the
 * browser gives up. The loops here are made up and have nothing to do with
 * sessions: two screens sending to each other, and a chain whose address changes.
 */

import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import {
    LOOP_HOPS,
    LOOP_PATH_VISITS,
    TRAIL_CLEAR_SCRIPT,
    TRAIL_COOKIE,
    followHop
} from "@/lib/redirect-loop";

const { middleware } = await import("@/middleware");

const NAVIGATION = { "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" };

/** One browser, keeping the trail cookie as it is handed it. */
function browser(headers: Record<string, string> = NAVIGATION) {
    let held = "";
    return {
        async load(path: string) {
            const response = (await middleware(
                new NextRequest(`https://polaris.fixture.test${path}`, {
                    headers: { ...headers, ...(held ? { cookie: `${TRAIL_COOKIE}=${held}` } : {}) }
                })
            ))!;
            const next = response.cookies.get(TRAIL_COOKIE)?.value;
            if (next !== undefined) held = encodeURIComponent(next);
            return response;
        },
        /** What a rendered screen does. */
        rendered() {
            held = "";
        }
    };
}

/** Follow `to` for as long as the middleware lets the page be asked for. */
async function follow(start: string, to: (path: string, hop: number) => string) {
    const tab = browser();
    let path = start;
    for (let hop = 0; hop < 20; hop++) {
        const response = await tab.load(path);
        if (response.status === 508) return { hop, response };
        path = to(path, hop);
    }
    throw new Error("the browser would have given up");
}

describe("the redirect loop breaker", () => {
    it("cuts two screens sending to each other on the third visit", async () => {
        const { hop, response } = await follow("/drive", (path) =>
            path === "/drive" ? "/org/switch?to=a" : "/drive"
        );
        expect(hop).toBe(4);
        const page = await response.text();
        expect(page).toContain('href="/oauth/reset"');
        expect(page).toContain('href="/drive"');
    });

    it("cuts a screen redirecting to itself", async () => {
        expect((await follow("/oauth/desktop", (path) => path)).hop).toBe(2);
    });

    it("cuts a chain whose query keeps changing, before the browser does", async () => {
        const { hop } = await follow("/edge/authorize", (_path, count) => `/edge/authorize?n=${count}`);
        expect(hop).toBe(LOOP_PATH_VISITS - 1);
    });

    it("cuts a chain whose path keeps changing", async () => {
        const { hop } = await follow("/a", (_path, count) => `/a${count}`);
        expect(hop).toBe(LOOP_HOPS - 1);
    });

    it("leaves a file downloaded again and again alone", async () => {
        const tab = browser();
        for (let load = 0; load < 6; load++)
            expect((await tab.load("/p/token-fixture/raw")).status).toBe(200);
    });

    it("answers in Spanish, and never links off this origin", async () => {
        const tab = browser({ ...NAVIGATION, "accept-language": "es-ES" });
        await tab.load("//other.fixture.test/x");
        await tab.load("//other.fixture.test/x");
        const page = await (await tab.load("//other.fixture.test/x")).text();
        expect(page).toContain("Reintentar");
        expect(page).not.toContain('href="//');
    });

    it("leaves alone a screen that renders each time, scripts, and slow reloads", async () => {
        const tab = browser();
        const script = browser({ "sec-fetch-mode": "cors" });
        for (let load = 0; load < 30; load++) {
            expect((await tab.load("/drive")).status).toBe(200);
            tab.rendered();
            expect((await script.load("/drive")).status).toBe(200);
        }
        const first = followHop(undefined, "/a", 0);
        const second = followHop(first.cookie, "/a", 60_000);
        expect(followHop(second.cookie, "/a", 120_000).loop).toBe(false);
    });
});

describe("a screen whose scripts never ran", () => {
    it("still forgets its hops once it has been shown, so reloading it is no loop", () => {
        let cleared = "";
        let onLoad = () => {};
        runInNewContext(TRAIL_CLEAR_SCRIPT, {
            addEventListener: (_type: string, listener: () => void) => (onLoad = listener),
            setTimeout: (run: () => void) => run(),
            document: {
                set cookie(value: string) {
                    cleared = value;
                }
            }
        });
        expect(cleared).toBe("");
        onLoad();
        expect(cleared).toContain(`${TRAIL_COOKIE}=; `);
        expect(cleared).toContain("Max-Age=0");
    });
});

/** The one place a redirect happens before the middleware can see it. */
describe("the build's own redirects", () => {
    it("never send one moved address to another", () => {
        const config = readFileSync(new URL("../../next.config.mjs", import.meta.url), "utf8");
        const sources = [...config.matchAll(/source: "([^"]+)", destination:/g)].map((m) => m[1]);
        const targets = [...config.matchAll(/destination: "([^"?]+)[^"]*", permanent/g)].map(
            (m) => m[1]
        );
        expect(sources.length).toBeGreaterThan(5);
        expect(targets.filter((target) => sources.includes(target))).toEqual([]);
    });
});
