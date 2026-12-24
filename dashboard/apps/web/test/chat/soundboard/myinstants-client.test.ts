/**
 * The MyInstants client, against a stand-in for the network.
 *
 * The official API first, with or without a key; the public pages when the API
 * is out of allowance or does not answer, read from saved copies of the real
 * ones (`fixtures/`); the offline and quota states; the in-memory cache; and
 * the host allowlist every request and every redirect is held to.
 *
 * No request reaches the real MyInstants here.
 */

import { join } from "node:path";
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/integration-service", () => ({
    getIntegrationState: async () => null,
    getIntegrationSecret: async () => null
}));

const { createMyInstantsClient, parseInstantPage, parseSearchPage, MyInstantsError } = await import(
    "@/lib/chat/myinstants-client"
);

const fixture = (name: string): string => readFileSync(join(__dirname, "fixtures", name), "utf8");
const SEARCH_HTML = fixture("myinstants-search.html");
const INSTANT_HTML = fixture("myinstants-instant.html");

const API_PAGE = {
    count: 2,
    next: "https://www.myinstants.com/api/v1/instants/?name=faaah&page=2",
    previous: null,
    results: [
        { name: "FAAAH", slug: "faaah-63455", sound: "https://www.myinstants.com/media/sounds/faaah.mp3", color: "000000" },
        { name: "Elsewhere", slug: "elsewhere-1", sound: "https://evil.example/media/sounds/x.mp3", color: "000000" }
    ]
};

type Handler = (url: URL, headers: Record<string, string>) => Response;

let calls: { url: string; headers: Record<string, string> }[] = [];
let handler: Handler;

const request = async (address: string, init: { headers: Record<string, string> }): Promise<Response> => {
    calls.push({ url: address, headers: init.headers });
    return handler(new URL(address), init.headers);
};

const json = (body: unknown, status = 200): Response =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const html = (body: string): Response => new Response(body, { headers: { "content-type": "text/html" } });
const mp3 = (size = 64): Response =>
    new Response(new Uint8Array(size).fill(7), { headers: { "content-type": "audio/mpeg", "content-length": String(size) } });

function client(options: { key?: string; offline?: boolean } = {}) {
    return createMyInstantsClient({
        request,
        key: async () => options.key ?? "",
        offline: () => options.offline ?? false
    });
}

beforeEach(() => {
    calls = [];
    handler = () => new Response("unexpected", { status: 500 });
});

describe("searching", () => {
    it("asks the official API first, with an honest agent and no key", async () => {
        handler = (url) => (url.pathname === "/api/v1/instants/" ? json(API_PAGE) : new Response(null, { status: 500 }));
        const page = await client().search("faaah", 1);
        expect(page).toEqual({
            results: [{ slug: "faaah-63455", name: "FAAAH", sourceUrl: "https://www.myinstants.com/en/instant/faaah-63455/" }],
            hasMore: true
        });
        expect(calls).toHaveLength(1);
        const asked = new URL(calls[0]!.url);
        expect(asked.origin).toBe("https://www.myinstants.com");
        expect(asked.searchParams.get("name")).toBe("faaah");
        expect(asked.searchParams.get("page")).toBe("1");
        expect(calls[0]!.headers["user-agent"]).toBe("Polaris/1.0 (self-hosted workspace; soundboard)");
        expect(calls[0]!.headers).not.toHaveProperty("authorization");
    });

    it("sends the administrator's key when one is connected", async () => {
        handler = () => json(API_PAGE);
        await client({ key: "k-123" }).search("faaah", 1);
        expect(calls[0]!.headers.authorization).toBe("Token k-123");
    });

    it("answers the same search again from memory, one request in all", async () => {
        handler = () => json(API_PAGE);
        const shared = client();
        await Promise.all([shared.search("faaah", 1), shared.search("FAAAH", 1)]);
        await shared.search("faaah", 1);
        expect(calls).toHaveLength(1);
    });

    it("falls back to the public search page when the API's allowance is used up", async () => {
        handler = (url) => (url.pathname === "/api/v1/instants/" ? json({ detail: "throttled" }, 429) : html(SEARCH_HTML));
        const page = await client().search("faaah", 1);
        expect(page.hasMore).toBe(false);
        expect(page.results.map((result) => result.slug)).toEqual([
            "faaah-63455",
            "faaaaaaaaaaahhhhhhh-bass-boosted-41412",
            "faaah-slowed-13219"
        ]);
        expect(page.results[0]).toEqual({
            slug: "faaah-63455",
            name: "FAAAH",
            sourceUrl: "https://www.myinstants.com/en/instant/faaah-63455/"
        });
        expect(calls.map((call) => new URL(call.url).pathname)).toEqual(["/api/v1/instants/", "/en/search/"]);
        expect(new URL(calls[1]!.url).searchParams.get("name")).toBe("faaah");
        // Only the search page: no instant page is read for the rows.
        expect(calls.some((call) => call.url.includes("/instant/"))).toBe(false);
    });

    it("falls back the same way when the API fails", async () => {
        handler = (url) => (url.pathname === "/api/v1/instants/" ? new Response("oops", { status: 503 }) : html(SEARCH_HTML));
        expect((await client().search("faaah", 1)).results).toHaveLength(3);
    });

    it("says the allowance is used up when the page cannot answer either", async () => {
        handler = (url) => (url.pathname === "/api/v1/instants/" ? json({}, 429) : new Response("", { status: 503 }));
        await expect(client().search("faaah", 1)).rejects.toMatchObject({ reason: "quota" });
    });

    it("answers a search nothing matches with no results, not a failure (BUG-0326)", async () => {
        handler = () => new Response("Not Found", { status: 404 });
        expect(await client().search("zzzqqqxxx", 1)).toEqual({ results: [], hasMore: false });
        handler = (url) => (url.pathname === "/api/v1/instants/" ? new Response("oops", { status: 503 }) : new Response("", { status: 404 }));
        expect(await client().search("nothinglikethis", 1)).toEqual({ results: [], hasMore: false });
    });

    it("asks nothing at all while the server is offline, and says so", async () => {
        await expect(client({ offline: true }).search("faaah", 1)).rejects.toMatchObject({ reason: "offline" });
        expect(calls).toHaveLength(0);
    });

    it("never follows a redirect off MyInstants' host", async () => {
        handler = (url) =>
            url.hostname === "www.myinstants.com"
                ? new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest" } })
                : json(API_PAGE);
        await expect(client().search("faaah", 1)).rejects.toBeInstanceOf(MyInstantsError);
        expect(calls.every((call) => new URL(call.url).hostname === "www.myinstants.com")).toBe(true);
    });
});

describe("browsing with nothing typed", () => {
    it("reads the popular page, and asks for its next pages by number", async () => {
        handler = (url) => (url.pathname === "/en/index/us/" ? html(SEARCH_HTML) : new Response(null, { status: 500 }));
        const page = await client().search("", 1);
        expect(page.results.map((result) => result.name)).toEqual([
            "FAAAH",
            "FAAAAAAAAAAAHHHHHHH Bass Boosted",
            "FAAAH SLOWED"
        ]);
        // Three results is short of a full page: there is no next one.
        expect(page.hasMore).toBe(false);
        expect(new URL(calls[0]!.url).searchParams.has("page")).toBe(false);
        await client().search("", 2);
        expect(new URL(calls[1]!.url).searchParams.get("page")).toBe("2");
    });

    it("falls back to the API's unfiltered list when the page does not answer", async () => {
        handler = (url) => (url.pathname === "/api/v1/instants/" ? json(API_PAGE) : new Response(null, { status: 500 }));
        const page = await client().search("", 1);
        expect(page.results.map((result) => result.slug)).toEqual(["faaah-63455"]);
        const asked = new URL(calls.at(-1)!.url);
        expect(asked.pathname).toBe("/api/v1/instants/");
        expect(asked.searchParams.has("name")).toBe(false);
    });

    it("says offline rather than trying the API with no internet", async () => {
        await expect(client({ offline: true }).search("", 1)).rejects.toMatchObject({ reason: "offline" });
        expect(calls).toHaveLength(0);
    });
});

describe("fetching one sound", () => {
    it("takes a searched result's file from what the search already said", async () => {
        handler = (url) => (url.pathname === "/api/v1/instants/" ? json(API_PAGE) : mp3());
        const shared = client();
        await shared.search("faaah", 1);
        const sound = await shared.sound({ slug: "faaah-63455" });
        expect(sound).toMatchObject({
            title: "FAAAH",
            sourceUrl: "https://www.myinstants.com/en/instant/faaah-63455/",
            mime: "audio/mpeg"
        });
        expect(sound.bytes).toHaveLength(64);
        expect(calls.map((call) => call.url)).toEqual([
            expect.stringContaining("/api/v1/instants/?"),
            "https://www.myinstants.com/media/sounds/faaah.mp3"
        ]);
    });

    it("reads a pasted instant page's file from the API's detail", async () => {
        handler = (url) =>
            url.pathname === "/api/v1/instants/faaah-63455/"
                ? json({ name: "FAAAH", slug: "faaah-63455", sound: "https://www.myinstants.com/media/sounds/faaah.mp3" })
                : mp3();
        const sound = await client().sound({ link: "https://www.myinstants.com/en/instant/faaah-63455/" });
        expect(sound.title).toBe("FAAAH");
        expect(calls).toHaveLength(2);
    });

    it("reads it off the instant's page's Download MP3 link when the API is out of allowance", async () => {
        handler = (url) => {
            if (url.pathname.startsWith("/api/")) return json({}, 429);
            if (url.pathname === "/en/instant/faaah-63455/") return html(INSTANT_HTML);
            return mp3();
        };
        const sound = await client().sound({ slug: "faaah-63455" });
        expect(sound).toMatchObject({ title: "FAAAH", sourceUrl: "https://www.myinstants.com/en/instant/faaah-63455/" });
        expect(calls.at(-1)!.url).toBe("https://www.myinstants.com/media/sounds/faaah.mp3");
    });

    it("stops asking the API once it refuses keyless requests, and reads the pages instead", async () => {
        handler = (url) => {
            if (url.pathname.startsWith("/api/")) return json({ detail: "Authentication credentials were not provided." }, 401);
            if (url.pathname.startsWith("/en/instant/")) return html(INSTANT_HTML);
            return mp3();
        };
        const keyless = client();
        expect(await keyless.sound({ slug: "faaah-63455" })).toMatchObject({ title: "FAAAH" });
        calls = [];
        await keyless.sound({ slug: "other-1" });
        expect(calls.some((call) => call.url.includes("/api/"))).toBe(false);
        expect(calls.map((call) => new URL(call.url).pathname)).toEqual(["/en/instant/other-1/", "/media/sounds/faaah.mp3"]);
    });

    it("keeps asking the API with a key even after a keyless refusal", async () => {
        handler = (url) => {
            if (url.pathname.startsWith("/api/")) return json({}, 401);
            if (url.pathname.startsWith("/en/instant/")) return html(INSTANT_HTML);
            return mp3();
        };
        const keyed = client({ key: "k" });
        await keyed.sound({ slug: "faaah-63455" });
        calls = [];
        await keyed.sound({ slug: "other-1" });
        expect(calls[0]!.url).toContain("/api/v1/instants/other-1/");
    });

    it("fetches a pasted sound file directly, credited to that file", async () => {
        handler = () => mp3();
        const sound = await client().sound({ link: "https://myinstants.com/media/sounds/vine_boom.mp3" });
        expect(sound).toMatchObject({ title: "vine boom", sourceUrl: "https://www.myinstants.com/media/sounds/vine_boom.mp3" });
        expect(calls.map((call) => call.url)).toEqual(["https://www.myinstants.com/media/sounds/vine_boom.mp3"]);
    });

    it("refuses a file larger than the cap before reading it", async () => {
        handler = () =>
            new Response("x", { headers: { "content-type": "audio/mpeg", "content-length": String(60 * 1024 * 1024) } });
        await expect(client().sound({ link: "https://www.myinstants.com/media/sounds/a.mp3" })).rejects.toMatchObject({
            reason: "tooLarge"
        });
    });

    it("refuses an answer that is not a sound", async () => {
        handler = () => html("<p>hi</p>");
        await expect(client().sound({ link: "https://www.myinstants.com/media/sounds/a.mp3" })).rejects.toMatchObject({
            reason: "notAudio"
        });
    });

    it("refuses a link that is not MyInstants' without asking anything", async () => {
        await expect(client().sound({ link: "https://evil.example/media/sounds/a.mp3" })).rejects.toMatchObject({
            reason: "notFound"
        });
        expect(calls).toHaveLength(0);
    });
});

describe("the public pages, parsed", () => {
    it("reads each result's slug and name off the search page", () => {
        expect(parseSearchPage(SEARCH_HTML).map((result) => result.name)).toEqual([
            "FAAAH",
            "FAAAAAAAAAAAHHHHHHH Bass Boosted",
            "FAAAH SLOWED"
        ]);
        expect(parseSearchPage("<html><body>nothing here</body></html>")).toEqual([]);
    });

    it("reads an instant page's title and Download MP3 link, and nothing else", () => {
        expect(parseInstantPage(INSTANT_HTML)).toEqual({
            title: "FAAAH",
            mediaUrl: "https://www.myinstants.com/media/sounds/faaah.mp3"
        });
        expect(parseInstantPage('<a download href="https://evil.example/media/sounds/x.mp3">Download MP3</a>')).toBeNull();
    });
});
