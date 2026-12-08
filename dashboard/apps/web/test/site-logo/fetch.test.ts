/**
 * The shared site-logo hunt, over the real redirect walk in `safe-fetch`.
 *
 * Only the network is faked: a name resolves to a public address and each URL
 * answers what the fixture says. `brand.example/favicon.ico` is a 301 to the `www`
 * host, which the Vault's old icon fetch refused to follow - so a household name
 * got no logo at all.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const sites = new Map<string, () => Response>();
const asked: string[] = [];

vi.mock("undici", () => ({
    Agent: class {},
    fetch: async (url: URL | string) => {
        const href = String(url);
        asked.push(href);
        const answer = sites.get(href);
        return answer ? answer() : new Response("<html>not here</html>", { status: 404 });
    }
}));
vi.mock("node:dns/promises", () => ({
    lookup: async () => [{ address: "93.184.216.34", family: 4 }]
}));

const { findSiteLogo, heldSiteLogo } = await import("@/lib/site-logo/fetch");

const ICO = new Uint8Array([0, 0, 1, 0, 1, 0]);

function icon(type = "image/x-icon"): () => Response {
    return () => new Response(ICO, { status: 200, headers: { "content-type": type } });
}

function moved(to: string): () => Response {
    return () => new Response(null, { status: 301, headers: { location: to } });
}

beforeEach(() => {
    sites.clear();
    asked.length = 0;
});

describe("findSiteLogo", () => {
    it("follows a bare domain's redirect to its www favicon", async () => {
        sites.set("https://brand.example/favicon.ico", moved("https://www.brand.example:443/favicon.ico"));
        sites.set("https://www.brand.example/favicon.ico", icon());
        const logo = await findSiteLogo("brand.example");
        expect(logo?.type).toBe("image/x-icon");
        expect(logo?.bytes).toEqual(ICO);
    });

    it("finds a www host's favicon directly", async () => {
        sites.set("https://www.shop.example/favicon.ico", icon());
        expect((await findSiteLogo("www.shop.example"))?.type).toBe("image/x-icon");
    });

    it("reads the icon a page declares when the well-known paths have none", async () => {
        sites.set(
            "https://spa.example/",
            () =>
                new Response('<html><head><link rel="icon" href="/brand.png"></head></html>', {
                    status: 200,
                    headers: { "content-type": "text/html" }
                })
        );
        sites.set("https://spa.example/brand.png", icon("image/png"));
        expect((await findSiteLogo("spa.example"))?.type).toBe("image/png");
    });

    it("never takes a web page served at the favicon's address", async () => {
        sites.set(
            "https://html.example/favicon.ico",
            () =>
                new Response("<html></html>", {
                    status: 200,
                    headers: { "content-type": "text/html" }
                })
        );
        expect(await findSiteLogo("html.example")).toBeNull();
    });

    it("remembers an answer, a missing one included, so it is one hunt", async () => {
        sites.set("https://kept.example/favicon.ico", icon());
        await findSiteLogo("kept.example");
        const before = asked.length;
        expect(heldSiteLogo("kept.example")?.type).toBe("image/x-icon");
        await findSiteLogo("kept.example");
        expect(asked.length).toBe(before);

        expect(await findSiteLogo("none.example")).toBeNull();
        expect(heldSiteLogo("none.example")).toBeNull();
    });

    it("answers no logo when the certificate does not match, so the list draws letters", async () => {
        // Verification stays on: a refused handshake is a failed request, never
        // retried without it.
        const refused = () => {
            throw Object.assign(new TypeError("fetch failed"), {
                cause: { code: "ERR_TLS_CERT_ALTNAME_INVALID" }
            });
        };
        for (const path of ["/favicon.ico", "/apple-touch-icon.png", "/"]) {
            sites.set(`https://example.onpolaris.app${path}`, refused);
            sites.set(`https://onpolaris.app${path}`, refused);
            sites.set(`https://www.onpolaris.app${path}`, refused);
        }
        expect(await findSiteLogo("example.onpolaris.app")).toBeNull();
        expect(asked.some((href) => href.startsWith("https://example.onpolaris.app/"))).toBe(true);
    });
});
