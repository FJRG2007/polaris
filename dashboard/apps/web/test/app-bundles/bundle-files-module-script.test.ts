/**
 * What an app's browser module is served with, for the browser to run it as a
 * module script, and the retry addresses the dashboard imports it under after a
 * failed fetch (BUG-0206): a browser refuses a module with any other type, and
 * remembers a failed address for the life of the page, so a retry has to name
 * an address of its own that still serves the same file.
 */

import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";

const dir = mkdtempSync(join(tmpdir(), "bundle-module-"));
mkdirSync(join(dir, "client"), { recursive: true });
writeFileSync(join(dir, "client", "till-screen-HI4HMBTT.js"), 'import "./chunk-ABC.js";export const TillScreen=1;');

vi.mock("@/lib/app-bundles/loader", () => ({
    loadedBundle: () => ({ version: "v2", dir, previous: { version: "v1", dir } })
}));

const { GET } = await import("@/app/api/app-bundles/[app]/[version]/[...file]/route");

afterAll(() => rmSync(dir, { recursive: true, force: true }));

const fetchFile = (version: string, ...file: string[]) =>
    GET({} as never, { params: Promise.resolve({ app: "hospitality", version, file }) });

describe("an app's browser module", () => {
    it("is served as JavaScript a browser runs as a module, cached for good", async () => {
        const response = await fetchFile("v2", "client", "till-screen-HI4HMBTT.js");
        expect(response.status).toBe(200);
        expect(response.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
        expect(response.headers.get("x-content-type-options")).toBe("nosniff");
        expect(response.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
        expect(response.headers.get("access-control-allow-origin")).toBe("*");
        expect(response.headers.get("location")).toBeNull();
    });

    it("is the same file under a retry address, for the version now and the one before", async () => {
        const plain = await (await fetchFile("v2", "client", "till-screen-HI4HMBTT.js")).text();
        for (const version of ["v2~r1", "v2~r42", "v1~r3"]) {
            const response = await fetchFile(version, "client", "till-screen-HI4HMBTT.js");
            expect(response.status).toBe(200);
            expect(response.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
            expect(response.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
            expect(await response.text()).toBe(plain);
        }
    });

    it("is not served for a build that is gone, retry mark or not", async () => {
        expect((await fetchFile("v0~r1", "client", "till-screen-HI4HMBTT.js")).status).toBe(404);
        expect((await fetchFile("v2~rx", "client", "till-screen-HI4HMBTT.js")).status).toBe(404);
        expect((await fetchFile("v2~r1", "server", "index.cjs")).status).toBe(404);
    });
});
