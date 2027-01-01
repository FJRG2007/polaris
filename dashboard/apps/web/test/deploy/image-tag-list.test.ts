/**
 * Listing an image's tags: every page, only from the registry that was asked, and
 * with a login only where the registry takes it.
 */

import { readImageTags, readTagDigest, resetRegistryCache } from "@/lib/registry";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Answer = (url: URL, authorization: string | undefined) => Response;

function serve(answer: Answer): string[] {
    const urls: string[] = [];
    vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string, init?: { headers?: Record<string, string> }) => {
            urls.push(url);
            return answer(new URL(url), init?.headers?.authorization);
        })
    );
    return urls;
}
const list = (tags: string[] | null, link?: string) =>
    new Response(JSON.stringify({ name: "x", tags }), { headers: link ? { link } : {} });
const LOGIN = { username: "me", password: "secret" };
const BASIC = `Basic ${Buffer.from("me:secret").toString("base64")}`;

beforeEach(() => resetRegistryCache());
afterEach(() => vi.unstubAllGlobals());

describe("listing tags", () => {
    it("reads every page", async () => {
        serve((url) =>
            url.searchParams.get("last") === "b"
                ? list(["c"])
                : list(["a", "b"], '</v2/acme/app/tags/list?last=b&n=1000>; rel="next"')
        );
        await expect(readImageTags("registry.example.com/acme/app")).resolves.toEqual(["a", "b", "c"]);
    });

    it("does not follow a page to somewhere else", async () => {
        const urls = serve(() => list(["a"], '<https://elsewhere.example.net/v2/acme/app/tags/list>; rel="next"'));
        await expect(readImageTags("registry.example.com/acme/app")).resolves.toEqual(["a"]);
        expect(urls).toHaveLength(1);
    });

    it("stops asking a registry that always has another page", async () => {
        const urls = serve(() => list(["a"], '</v2/acme/app/tags/list?last=a>; rel="next"'));
        await readImageTags("registry.example.com/acme/app");
        expect(urls).toHaveLength(20);
    });

    it("takes an image with no tags, and refuses one it cannot read", async () => {
        serve(() => list(null));
        await expect(readImageTags("registry.example.com/acme/app")).resolves.toEqual([]);
        serve(() => new Response(null, { status: 404 }));
        await expect(readImageTags("registry.example.com/acme/app")).rejects.toThrow(/404/);
    });
});

describe("with a login", () => {
    const challenge = (value: string) => new Response(null, { status: 401, headers: { "www-authenticate": value } });

    it("trades it for a token at the service the registry names", async () => {
        serve((url, authorization) => {
            if (url.host === "auth.example.com")
                return authorization === BASIC ? new Response('{"token":"t"}') : new Response(null, { status: 401 });
            return authorization === "Bearer t"
                ? list(["1"])
                : challenge('Bearer realm="https://auth.example.com/token",service="s"');
        });
        await expect(readImageTags("registry.example.com/acme/app", LOGIN)).resolves.toEqual(["1"]);
        // A token one login got is not handed to a reader without it.
        await expect(readImageTags("registry.example.com/acme/app")).rejects.toThrow(/401/);
    });

    it("is never sent in the clear", async () => {
        const urls = serve(() => challenge('Bearer realm="http://auth.example.com/token",service="s"'));
        await expect(readImageTags("registry.example.com/acme/app", LOGIN)).rejects.toThrow(/401/);
        expect(urls.some((url) => url.startsWith("http://"))).toBe(false);
    });

    it("goes as it is to a registry that asks for it so", async () => {
        serve((_url, authorization) =>
            authorization === BASIC
                ? new Response(null, { headers: { "docker-content-digest": "sha256:a" } })
                : challenge('Basic realm="registry"')
        );
        await expect(readTagDigest("registry.example.com/app", "1", LOGIN)).resolves.toBe("sha256:a");
        await expect(readTagDigest("registry.example.com/app", "1")).rejects.toThrow(/401/);
    });
});
