import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import { originPattern, sessionBuilds } from "@/lib/integrity";

// A unit test: the `browser` the module reads is the in-memory fake, stubbed by hand.
vi.stubGlobal("browser", fakeBrowser);

const OLD = "0123456789abcdef";
const NEW = "fedcba9876543210";

// The checker itself is shared and tested in packages/core/test/integrity-checker.test.ts.
describe("page code check", () => {
    beforeEach(() => fakeBrowser.reset());

    it("registers on the server's host, any port", () => {
        expect(originPattern("https://polaris.example:8443")).toBe("https://polaris.example/*");
        expect(originPattern("ftp://x")).toBeNull();
    });

    it("keeps each server's recent builds in session storage, so they outlive the worker (BUG-0282)", async () => {
        await sessionBuilds.write("https://a.example", [NEW, OLD]);
        await sessionBuilds.write("https://b.example", [OLD]);
        expect(await sessionBuilds.read("https://a.example")).toEqual([NEW, OLD]);
        expect(await sessionBuilds.read("https://b.example")).toEqual([OLD]);
        expect(await sessionBuilds.read("https://c.example")).toEqual([]);
    });

    it("reads only build stamps back, and holds a bounded number of servers", async () => {
        await fakeBrowser.storage.session.set({ "integrity-builds": { "https://a.example": [OLD, "../etc", 4] } });
        expect(await sessionBuilds.read("https://a.example")).toEqual([OLD]);
        for (let index = 0; index < 20; index++) await sessionBuilds.write(`https://s${index}.example`, [OLD]);
        const held = (await fakeBrowser.storage.session.get("integrity-builds"))["integrity-builds"] as Record<string, unknown>;
        expect(Object.keys(held)).toHaveLength(8);
        expect(await sessionBuilds.read("https://s19.example")).toEqual([OLD]);
    });
});
