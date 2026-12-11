/**
 * The popup's site logos, asked of Polaris's shared site-logo service.
 *
 * Pinned: the question goes to the instance with the account key and never to
 * the site, a LAN name or an address is never asked about, a missing logo is
 * remembered while a busy or unreachable server is not, and a site listed twice
 * is one request.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { askableHost, forgetSiteLogos, siteLogo } from "../src/lib/site-logo";

const ORIGIN = "https://polaris.example";
const PNG = new Uint8Array([137, 80, 78, 71]);

function answering(...replies: (() => Response)[]): {
    fetch: typeof fetch;
    calls: () => unknown[][];
} {
    const spy = vi.fn(async () =>
        (replies.shift() ?? (() => new Response(null, { status: 404 })))()
    );
    return { fetch: spy as unknown as typeof fetch, calls: () => spy.mock.calls };
}

const logo = (): Response =>
    new Response(PNG, { status: 200, headers: { "content-type": "image/png" } });

beforeEach(() => forgetSiteLogos());

describe("siteLogo", () => {
    it("asks the instance with the account key, and hands back a data URL", async () => {
        const net = answering(logo);
        const found = await siteLogo(ORIGIN, "key", "WWW.Brand.example", net);
        expect(found).toBe(`data:image/png;base64,${btoa(String.fromCharCode(...PNG))}`);
        const [url, init] = net.calls()[0] as [string, RequestInit];
        expect(url).toBe(`${ORIGIN}/api/site-logo/www.brand.example`);
        expect((init.headers as Record<string, string>).authorization).toBe("Bearer key");
        expect(init.credentials).toBe("omit");
    });

    it("never asks about a LAN name or an address", async () => {
        const net = answering(logo);
        for (const host of ["nas", "192.168.1.10", "[::1]", "nas.lan:5001"]) {
            expect(await siteLogo(ORIGIN, "key", host, net)).toBeNull();
        }
        expect(net.calls()).toHaveLength(0);
        expect(askableHost(null)).toBe(false);
    });

    it("remembers a site with no logo, and asks a site listed twice once", async () => {
        const net = answering(() => new Response(null, { status: 404 }));
        expect(await siteLogo(ORIGIN, "key", "none.example", net)).toBeNull();
        expect(await siteLogo(ORIGIN, "key", "none.example", net)).toBeNull();
        const twice = answering(logo);
        const [one, two] = await Promise.all([
            siteLogo(ORIGIN, "key", "twice.example", twice),
            siteLogo(ORIGIN, "key", "twice.example", twice)
        ]);
        expect(one).toBe(two);
        expect(net.calls()).toHaveLength(1);
        expect(twice.calls()).toHaveLength(1);
    });

    it("asks again after a busy or unreachable server", async () => {
        const net = answering(
            () => new Response(null, { status: 503 }),
            () => {
                throw new TypeError("offline");
            },
            logo
        );
        expect(await siteLogo(ORIGIN, "key", "later.example", net)).toBeNull();
        expect(await siteLogo(ORIGIN, "key", "later.example", net)).toBeNull();
        expect(await siteLogo(ORIGIN, "key", "later.example", net)).not.toBeNull();
        expect(net.calls()).toHaveLength(3);
    });

    it("draws letters for an answer that is not an image", async () => {
        const net = answering(
            () =>
                new Response("<html></html>", {
                    status: 200,
                    headers: { "content-type": "text/html" }
                })
        );
        expect(await siteLogo(ORIGIN, "key", "page.example", net)).toBeNull();
    });
});
