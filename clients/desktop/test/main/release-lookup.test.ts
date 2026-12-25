/**
 * The update check without the API: a spent quota must not hide a release
 * (BUG-0474). Everything is answered by fakes; nothing reaches the network.
 */

import { releaseSource } from "@/main/releases";
import { describe, expect, it, vi } from "vitest";
import { apiRetryAt, newerVersions, releaseLookup, TAGS_REQUEST } from "@/main/release-lookup";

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
        const lookup = releaseLookup(source, fetch, () => at);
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
        expect(TAGS_REQUEST).toBe("0014command=ls-refs\n00010023ref-prefix refs/tags/desktop-v\n0000");
        expect(newerVersions(refs("0.1.9", "0.2.0", "0.1.100"), "0.1.9")).toEqual(["0.2.0", "0.1.100"]);
    });

    it("waits for the reset GitHub names, within bounds", () => {
        const spent = new Headers({ "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1000" });
        expect(apiRetryAt(403, spent, 0)).toBe(1_000_000);
        expect(apiRetryAt(403, new Headers(), 0)).toBe(3_600_000);
        expect(apiRetryAt(429, new Headers({ "retry-after": "1" }), 0)).toBe(60_000);
        expect(apiRetryAt(500, new Headers(), 0)).toBeNull();
    });
});
