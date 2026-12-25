/**
 * The update check without the API: a spent quota must not hide a release
 * (BUG-0474). Everything is answered by fakes; nothing reaches the network.
 */

import { releaseSource } from "@/main/releases";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { apiGate, githubApi, apiRetryAt, listedDigest, listedFile, publishedByTags, releaseLookup, taggedVersions, tagsRequest } from "@/main/release-lookup";

const source = releaseSource("https://github.com/owner/repo")!;
const DIGEST = "a".repeat(64);
const refs = (...versions: string[]) => `${versions.map((v) => `0047${DIGEST.slice(0, 40)} refs/tags/desktop-v${v}\n`).join("")}0000`;
const refused = () => new Response("", { status: 403 });

/** GitHub with `tags` pushed and `published` of them released. */
function github(published: readonly string[], tags: readonly string[], api: () => Response = refused) {
    return vi.fn(async (url: string, init: RequestInit) => {
        if (url === source.api) return api();
        if (url === source.git) return new Response(refs(...tags));
        if (init.method === "HEAD") return new Response(null, { headers: { "content-length": "1234" } });
        const version = /desktop-v([\d.]+)\/SHA256SUMS$/.exec(url)?.[1];
        if (version && published.includes(version)) return new Response(`${DIGEST}  Polaris-Setup.exe\n${DIGEST}  RELEASES\n`);
        return new Response("", { status: 404 });
    });
}

describe("release lookup", () => {
    beforeEach(() => githubApi.reset());

    it("reads the newest published release from the tags when the API answers 403", async () => {
        const fetch = github(["0.1.9", "0.1.10"], ["0.1.9", "0.1.10", "0.1.11", "0.1.1"]);
        expect(await releaseLookup(source, fetch)("0.1.1")).toEqual({
            ok: true,
            via: "tags",
            apiStatus: 403,
            release: {
                version: "0.1.10",
                tag: "desktop-v0.1.10",
                assets: [{ name: "Polaris-Setup.exe", size: 1234 }, { name: "RELEASES", size: 0 }]
            }
        });
    });

    it("says nothing is newer without downloading anything", async () => {
        const fetch = github([], ["0.1.1"]);
        expect(await releaseLookup(source, fetch)("0.1.1")).toMatchObject({ ok: true, via: "tags", release: null });
        expect(fetch).toHaveBeenCalledTimes(2);
    });

    it("keeps to the API while it answers", async () => {
        const fetch = github([], [], () => Response.json([{ tag_name: "desktop-v0.1.3", draft: false, prerelease: false }]));
        expect(await releaseLookup(source, fetch)("0.1.1")).toMatchObject({ via: "api", release: { version: "0.1.3" } });
        expect(fetch).toHaveBeenCalledTimes(1);
    });

    it("falls back when the API cannot be reached", async () => {
        const fetch = github(["0.1.2"], ["0.1.2"], () => {
            throw new Error("net::ERR_CONNECTION_RESET");
        });
        expect(await releaseLookup(source, fetch)("0.1.1")).toMatchObject({ via: "tags", release: { version: "0.1.2" } });
    });

    it("leaves a refused API alone until the limit resets", async () => {
        let at = 0;
        const fetch = github([], [], () => new Response("", { status: 429, headers: { "retry-after": "600" } }));
        const lookup = releaseLookup(source, fetch, apiGate(() => at));
        const asked = () => fetch.mock.calls.filter(([url]) => url === source.api).length;
        await lookup("0.1.1");
        at = 599_000;
        expect(await lookup("0.1.1")).toMatchObject({ via: "tags", apiStatus: 429 });
        expect(asked()).toBe(1);
        at = 600_000;
        await lookup("0.1.1");
        expect(asked()).toBe(2);
    });

    it("reports the refusal when the tags do not answer either", async () => {
        const fetch = vi.fn(async () => refused());
        expect(await releaseLookup(source, fetch)("0.1.1")).toEqual({ ok: false, status: 403 });
    });

    it("does not read a page that is not a list of tags as nothing newer", async () => {
        const fetch = vi.fn(async (url: string) => (url === source.api ? refused() : new Response("<html>sign in</html>")));
        expect(await releaseLookup(source, fetch)("0.1.1")).toMatchObject({ ok: false });
    });

    it("asks git for this app's tags only, in pkt-lines", () => {
        expect(tagsRequest("desktop-v")).toBe("0014command=ls-refs\n00010023ref-prefix refs/tags/desktop-v\n0000");
        expect(taggedVersions(refs("0.1.9", "0.2.0", "0.1.100"), "desktop-v", "0.1.9")).toEqual(["0.2.0", "0.1.100"]);
    });

    it("finds another product's newest release by its own prefix", async () => {
        const fetch = vi.fn(async (url: string) => {
            if (url === source.git) return new Response(`${DIGEST.slice(0, 40)} refs/tags/tv-v3.9\n${DIGEST.slice(0, 40)} refs/tags/tv-v3.10\n0000`);
            return new Response(`${DIGEST}  polaris-tv.apk\n`);
        });
        expect(await publishedByTags(fetch, source, "tv-v", null)).toEqual({ version: "3.10", tag: "tv-v3.10", names: ["polaris-tv.apk"] });
    });

    it("reads a file's digest from the release's list of files, never a neighbor's", async () => {
        const link = (name: string) => `<a href="/owner/repo/releases/download/t-v1/${name}">${name}</a>`;
        const html = `${link("bare.exe")}${link("app.exe")}<span>sha256:${DIGEST}</span>`;
        expect(listedDigest(html, "/owner/repo/releases/download/t-v1/app.exe")).toBe(DIGEST);
        expect(listedDigest(html, "/owner/repo/releases/download/t-v1/bare.exe")).toBeNull();
        expect(listedDigest(html, "/owner/repo/releases/download/t-v1/gone.exe")).toBeNull();
        const fetch = vi.fn(async (_url: string, init: RequestInit) =>
            init.method === "HEAD" ? new Response(null, { headers: { "content-length": "7" } }) : new Response(html)
        );
        expect(await listedFile(fetch, source.files("t-v1"), "https://github.com/owner/repo/releases/download/t-v1/app.exe")).toEqual({
            size: 7,
            sha256: DIGEST
        });
    });

    it("waits for the reset GitHub names, within bounds", () => {
        const spent = new Headers({ "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1000" });
        expect(apiRetryAt(403, spent, 0)).toBe(1_000_000);
        expect(apiRetryAt(403, new Headers(), 0)).toBe(3_600_000);
        expect(apiRetryAt(429, new Headers({ "retry-after": "1" }), 0)).toBe(60_000);
        expect(apiRetryAt(500, new Headers(), 0)).toBeNull();
    });
});
