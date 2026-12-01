/**
 * The site-logo route every screen draws a site's logo from.
 *
 * Signed-in only, never a hunt for a LAN name or an address, an answer already
 * held served without counting against anybody, and a caller over the cap told
 * to come back rather than handed a "no logo" the browser would keep.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

let signedIn = true;
const held = vi.fn();
const find = vi.fn();
const rateLimit = vi.fn(async () => ({ ok: true }));

vi.mock("@/lib/api-session", () => ({
    apiUser: async () => (signedIn ? { id: "reader" } : new Response(null, { status: 401 }))
}));
vi.mock("@/lib/api-key-auth", () => ({
    requireApiKey: async (request: Request) =>
        request.headers.get("authorization") === "Bearer good-key"
            ? { userId: "key-owner", scopes: [] }
            : new Response(null, { status: 401 })
}));
vi.mock("@/lib/rate-limit-service", () => ({ rateLimit }));
vi.mock("@/lib/site-logo/fetch", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/site-logo/fetch")>()),
    heldSiteLogo: held,
    findSiteLogo: find
}));

const { GET } = await import("../../src/app/api/site-logo/[site]/route");

const LOGO = { bytes: new Uint8Array([1, 2, 3]), type: "image/png" };

function ask(site: string, key?: string): Promise<Response> {
    const headers: Record<string, string> = key ? { authorization: `Bearer ${key}` } : {};
    const url = `http://polaris.test/api/site-logo/${encodeURIComponent(site)}`;
    return GET(new Request(url, { headers }), {
        params: Promise.resolve({ site: encodeURIComponent(site) })
    });
}

beforeEach(() => {
    vi.clearAllMocks();
    signedIn = true;
    rateLimit.mockResolvedValue({ ok: true });
});

describe("GET /api/site-logo/[site]", () => {
    it("answers only a signed-in caller", async () => {
        signedIn = false;
        expect((await ask("www.brand.example")).status).toBe(401);
        expect(find).not.toHaveBeenCalled();
    });

    it("answers an account key, the extension's way in, and counts its hunts as that account's", async () => {
        signedIn = false;
        expect((await ask("www.brand.example", "wrong-key")).status).toBe(401);
        held.mockReturnValue(undefined);
        find.mockResolvedValue(LOGO);
        expect((await ask("www.brand.example", "good-key")).status).toBe(200);
        expect(rateLimit).toHaveBeenCalledWith(
            "site-logo-hunt:key-owner",
            expect.any(Number),
            expect.any(Number)
        );
    });

    it("never hunts for a LAN name or an address", async () => {
        for (const site of ["nas.lan", "192.168.1.1", "printer"]) {
            expect((await ask(site)).status).toBe(404);
        }
        expect(held).not.toHaveBeenCalled();
        expect(find).not.toHaveBeenCalled();
    });

    it("serves a held logo without counting it, kept with a revalidation window", async () => {
        held.mockReturnValue(LOGO);
        const response = await ask("https://www.brand.example/es/");
        expect(response.status).toBe(200);
        expect(held).toHaveBeenCalledWith("www.brand.example");
        expect(response.headers.get("cache-control")).toContain("stale-while-revalidate");
        expect(response.headers.get("x-content-type-options")).toBe("nosniff");
        expect(rateLimit).not.toHaveBeenCalled();
    });

    it("hunts a new site and serves what it finds", async () => {
        held.mockReturnValue(undefined);
        find.mockResolvedValue(LOGO);
        const response = await ask("www.brand.example");
        expect(response.status).toBe(200);
        expect(new Uint8Array(await response.arrayBuffer())).toEqual(LOGO.bytes);
        expect(rateLimit).toHaveBeenCalledTimes(1);
    });

    it("tells a caller over the cap to come back, unkept", async () => {
        held.mockReturnValue(undefined);
        rateLimit.mockResolvedValue({ ok: false });
        const response = await ask("www.brand.example");
        expect(response.status).toBe(503);
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect(find).not.toHaveBeenCalled();
    });
});
