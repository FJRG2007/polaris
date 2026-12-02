// @vitest-environment jsdom
/**
 * A part that did not load says why in the server's log, with the address and
 * what the server answers for it, and a page that names a build the server no
 * longer has asks the server to draw it again - once - which hands the part
 * the address of the build installed now (BUG-0206).
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { loadAppModule } from "@/components/app-bundles/runtime";

const GONE = "/api/app-bundles/hospitality/0123abcd/client/missing-screen-AAAAAAAA.js";

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe("a part whose module is not there", () => {
    it("is reported with the server's answer, and the page is drawn again once", async () => {
        const posted: { url: string; body: string }[] = [];
        vi.stubGlobal(
            "fetch",
            vi.fn(async (url: string, init?: RequestInit) => {
                if (init?.method === "POST") {
                    posted.push({ url, body: String(init.body) });
                    return new Response(null, { status: 204 });
                }
                return new Response("Not found", { status: 404, headers: { "content-type": "text/plain" } });
            })
        );
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        const router = { push: vi.fn(), refresh: vi.fn() };

        await expect(loadAppModule(GONE, router)).rejects.toBeTruthy();
        expect(router.refresh).toHaveBeenCalledTimes(1);
        expect(posted).toHaveLength(1);
        expect(posted[0]?.url).toBe("/api/client-error");
        const report = JSON.parse(posted[0]?.body ?? "{}") as { boundary?: string; message?: string };
        expect(report.boundary).toBe("part");
        expect(report.message).toContain("/api/app-bundles/hospitality/");
        expect(report.message).toContain("server: 404 text/plain");

        // A second failure for the same address does not refresh in a loop.
        await expect(loadAppModule(GONE, router)).rejects.toBeTruthy();
        expect(router.refresh).toHaveBeenCalledTimes(1);
    });
});
