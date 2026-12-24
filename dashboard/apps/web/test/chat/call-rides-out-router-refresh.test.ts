// @vitest-environment jsdom

/**
 * A call is not hung up by the router refreshing the screen across an update.
 *
 * Next's App Router loads the page in full whenever an RSC request does not come
 * back as flight data from its own build - which is every `router.refresh()`
 * answered by the new container, or dropped by the old one, while an update
 * rolls over. Every tab in a call that refreshed at that moment was reloaded out
 * of it (BUG-0426). Pinned through Next's own `fetchServerResponse`: while the
 * page is held, such an answer keeps the screen instead of loading the page;
 * once nothing is held the router's full load goes ahead as before.
 */

import { createRequire } from "node:module";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const checkForNewBuild = vi.fn(async () => false);
/** What `/api/version` says: undefined while nothing answers. */
let version: string | undefined;
vi.mock("@/lib/new-build", () => ({
    checkForNewBuild: (...args: unknown[]) => checkForNewBuild(...(args as [])),
    fetchCurrentBuild: async () => version
}));

const OWN = "build-own";
const NEW = "build-new";
const ROOM = "/chat/c/room-one";

/** What the next request reaches: a server answer, or a dropped connection. */
let answer: () => Promise<Response>;
const seen: string[] = [];

function flight(build: string): Response {
    const body = `1:"$Sreact.fragment"\n0:${JSON.stringify({ b: build, f: [], S: false })}\n`;
    return new Response(body, { status: 200, headers: { "content-type": "text/x-component" } });
}

type FetchServerResponse = (
    url: URL,
    options: { flightRouterState: unknown; nextUrl: string | null }
) => Promise<{ flightData: unknown }>;

let fetchServerResponse: FetchServerResponse;
let holdReload: () => () => void;
let release: (() => void) | null = null;

/**
 * Next's router asks for `react-server-dom-webpack/client`, which its own build
 * aliases to the copy it ships; outside that build the request is pointed at the
 * same copy here, and the webpack runtime it expects is stood in for (the
 * answers below reference no client modules).
 */
const resolver = createRequire(import.meta.url)("node:module") as {
    _resolveFilename: (request: string, ...rest: unknown[]) => string;
};
const resolveFilename = resolver._resolveFilename;

beforeAll(async () => {
    resolver._resolveFilename = function (request: string, ...rest: unknown[]) {
        const shipped = "next/dist/compiled/react-server-dom-webpack/client.browser";
        return resolveFilename.call(
            this,
            request === "react-server-dom-webpack/client" ? shipped : request,
            ...rest
        );
    };
    (globalThis as { __webpack_require__?: unknown }).__webpack_require__ = Object.assign(
        () => ({}),
        {
            u: () => ""
        }
    );
    // What Next inlines into the document it renders.
    (globalThis as { __next_f?: unknown[] }).__next_f = [
        [0],
        [1, `1:"$Sreact.fragment"\n0:{"P":null,"b":"${OWN}","p":"","c":["",""],"i":false}\n`]
    ];
    window.fetch = (async (input: RequestInfo | URL) => {
        seen.push(String(input));
        return answer();
    }) as typeof fetch;
    const { setAppBuildId } = await import("next/dist/client/app-build-id");
    setAppBuildId(OWN);
    ({ holdReload } = await import("@/lib/reload-safety"));
    const { guardHardNavigations } = await import("@/lib/hard-navigation-guard");
    guardHardNavigations();
    ({ fetchServerResponse } = (await import(
        "next/dist/client/components/router-reducer/fetch-server-response"
    )) as unknown as { fetchServerResponse: FetchServerResponse });
});

afterAll(() => {
    resolver._resolveFilename = resolveFilename;
    delete (globalThis as { __webpack_require__?: unknown }).__webpack_require__;
    delete (globalThis as { __next_f?: unknown[] }).__next_f;
});

beforeEach(() => {
    window.history.replaceState(null, "", ROOM);
    seen.length = 0;
    checkForNewBuild.mockClear();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
    release?.();
    release = null;
    vi.restoreAllMocks();
});

/** `router.refresh()` of the screen the tab is on, as the router sends it. */
async function refresh(path: string = ROOM): Promise<{ flightData: unknown }> {
    return fetchServerResponse(new URL(`${path}?_rsc=abc12`, location.origin), {
        flightRouterState: ["", { children: ["__PAGE__", {}] }, null, "refetch"],
        nextUrl: null
    });
}

/** A full page load is what the router does with a string. */
const loadsPage = (result: { flightData: unknown }) => typeof result.flightData === "string";

describe("a refresh during a call, across an update", () => {
    it("keeps the screen when the new build answers", async () => {
        release = holdReload();
        answer = async () => flight(NEW);
        const result = await refresh();
        expect(seen).toHaveLength(1);
        expect(loadsPage(result)).toBe(false);
        expect(result.flightData).toEqual([]);
        // The banner is told, and takes the update when the call is over.
        expect(checkForNewBuild).toHaveBeenCalledWith({ failed: true });
    });

    it("keeps the screen when the old container drops the request", async () => {
        release = holdReload();
        answer = async () => {
            throw new TypeError("Failed to fetch");
        };
        expect(loadsPage(await refresh())).toBe(false);
    });

    it("keeps the screen when the edge answers instead of the dashboard", async () => {
        release = holdReload();
        answer = async () =>
            new Response("Bad Gateway", { status: 502, headers: { "content-type": "text/plain" } });
        expect(loadsPage(await refresh())).toBe(false);
    });

    it("hands the router this build's answer untouched", async () => {
        release = holdReload();
        answer = async () => flight(OWN);
        const result = await refresh();
        expect(loadsPage(result)).toBe(false);
        expect(checkForNewBuild).not.toHaveBeenCalled();
    });

    it("lets a full load happen once nothing holds the page", async () => {
        answer = async () => flight(NEW);
        expect(loadsPage(await refresh())).toBe(true);
    });

    it("leaves going to another screen to the router", async () => {
        release = holdReload();
        answer = async () => flight(NEW);
        expect(loadsPage(await refresh("/chat/c/room-two"))).toBe(true);
    });
});

describe("going to another screen during a call", () => {
    beforeEach(async () => {
        release = holdReload();
        (await import("@/lib/keep-call")).setCallLive(true);
        version = undefined;
    });

    afterEach(async () => {
        (await import("@/lib/keep-call")).setCallLive(false);
    });

    it("waits for Polaris to answer rather than loading an error page", async () => {
        answer = async () =>
            new Response("404 page not found", {
                status: 404,
                headers: { "content-type": "text/plain" }
            });
        let result: { flightData: unknown } | null = null;
        void refresh("/tasks").then((got) => (result = got));
        // Asked again rather than handed to the router.
        await vi.waitFor(() => expect(seen.length).toBeGreaterThan(1), { timeout: 4_000 });
        expect(result).toBeNull();

        // Back, on the new build: the full load goes ahead, onto Polaris.
        version = NEW;
        answer = async () => flight(NEW);
        await vi.waitFor(() => expect(result).not.toBeNull(), { timeout: 6_000 });
        expect(loadsPage(result!)).toBe(true);
    }, 15_000);

    it("lets the router have an answer Polaris itself gave", async () => {
        version = OWN;
        answer = async () => new Response("<html></html>", { headers: { "content-type": "text/html" } });
        expect(loadsPage(await refresh("/status"))).toBe(true);
        expect(seen).toHaveLength(1);
    });
});

describe("the build id this page was drawn with", () => {
    it("is read from the inline script when the router already took the chunk", async () => {
        const guard = await import("@/lib/hard-navigation-guard");
        const kept = (globalThis as { __next_f?: unknown[] }).__next_f;
        (globalThis as { __next_f?: unknown[] }).__next_f = [[0]];
        const script = document.createElement("script");
        script.type = "text/plain";
        script.text = `self.__next_f.push([1,"0:{\\"P\\":null,\\"b\\":\\"${OWN}\\",\\"p\\":\\"\\"}\\n"])`;
        document.body.append(script);
        try {
            guard.resetDocumentBuildId();
            expect(guard.documentBuildId()).toBe(OWN);
        } finally {
            script.remove();
            (globalThis as { __next_f?: unknown[] }).__next_f = kept;
            guard.resetDocumentBuildId();
        }
    });
});
