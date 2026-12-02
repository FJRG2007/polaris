// @vitest-environment jsdom
/**
 * An app's part that a phone failed to fetch once used to stay "did not load"
 * until the page was reloaded: the browser remembers a failed module for the
 * life of the page, so importing the same address again fails without asking
 * the network (BUG-0206). The loader now retries by itself, under an address the
 * page never asked for, and tries again when the connection comes back.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import {
    PART_RETRY_DELAYS_MS,
    isLoadFailure,
    onPartRecovery,
    probe,
    retryAddress,
    withRetry
} from "@/components/app-bundles/part-retry";

const SAFARI = new TypeError("Importing a module script failed.");
const CHROME = new TypeError("Failed to fetch dynamically imported module: https://polaris.test/a.js");
const FIREFOX = new TypeError("error loading dynamically imported module: https://polaris.test/a.js");
const WEBPACK = Object.assign(new Error("Loading chunk 123 failed."), { name: "ChunkLoadError" });

/** An import that fails the way a browser does `failures` times, then works,
 *  recording every address it was asked for. */
function flakyImport(failures: number, error: Error = SAFARI) {
    const asked: string[] = [];
    const load = (address: string) => {
        asked.push(address);
        return asked.length <= failures ? Promise.reject(error) : Promise.resolve({ Part: () => null });
    };
    return { asked, load };
}

const SRC = "/api/app-bundles/hospitality/0123abcd/client/till-screen-HI4HMBTT.js";
const noWait = () => Promise.resolve();

afterEach(() => vi.restoreAllMocks());

describe("which failures are retried", () => {
    it("retries what every browser says when a module did not arrive", () => {
        for (const error of [SAFARI, CHROME, FIREFOX, WEBPACK, new TypeError("Load failed")])
            expect(isLoadFailure(error, true)).toBe(true);
    });

    it("does not retry a module that arrived and failed to run or parse", () => {
        expect(isLoadFailure(new SyntaxError("Invalid regular expression: invalid group specifier name"), true)).toBe(
            false
        );
        expect(isLoadFailure(new TypeError("(0, x.forwardRef) is not a function"), true)).toBe(false);
        expect(isLoadFailure(null, true)).toBe(false);
    });

    it("treats any failure while the browser is offline as the network's", () => {
        expect(isLoadFailure(new Error("anything"), false)).toBe(true);
    });
});

describe("the address of a retry", () => {
    it("marks the version in the path, so the module's chunks are new addresses too", () => {
        const first = retryAddress(SRC);
        const second = retryAddress(SRC);
        expect(first).toMatch(/^\/api\/app-bundles\/hospitality\/0123abcd~r\d+\/client\/till-screen-HI4HMBTT\.js$/);
        expect(second).not.toBe(first);
        // A chunk imported as "./chunk-X.js" resolves under the marked version.
        expect(new URL("./chunk-ABC.js", `https://polaris.test${first}`).pathname).toMatch(
            /^\/api\/app-bundles\/hospitality\/0123abcd~r\d+\/client\/chunk-ABC\.js$/
        );
    });

    it("replaces an earlier mark rather than stacking them, and keeps a whole URL whole", () => {
        expect(retryAddress(`${SRC.replace("0123abcd", "0123abcd~r7")}`)).not.toContain("~r7");
        expect(retryAddress(`https://polaris.test${SRC}`)).toMatch(/^https:\/\/polaris\.test\/api\/app-bundles\/hospitality\/0123abcd~r\d+\/client\//);
    });

    it("falls back to a query parameter for an address that is not a bundle file", () => {
        expect(retryAddress("/somewhere/else.js")).toMatch(/^\/somewhere\/else\.js\?retry=\d+$/);
    });
});

describe("retrying an import", () => {
    it("loads a part whose first fetch the network cut, at a new address", async () => {
        const { asked, load } = flakyImport(1);
        const module = await withRetry((attempt) => load(attempt === 0 ? SRC : retryAddress(SRC)), { wait: noWait });
        expect(module).toHaveProperty("Part");
        expect(asked).toHaveLength(2);
        expect(asked[0]).toBe(SRC);
        expect(asked[1]).not.toBe(SRC);
    });

    it("waits longer before each retry, and gives up after the last one", async () => {
        const waits: number[] = [];
        const { asked, load } = flakyImport(Infinity, CHROME);
        await expect(
            withRetry(() => load(SRC), {
                wait: async (ms) => {
                    waits.push(ms);
                }
            })
        ).rejects.toBe(CHROME);
        expect(waits).toEqual([...PART_RETRY_DELAYS_MS]);
        expect(asked).toHaveLength(PART_RETRY_DELAYS_MS.length + 1);
        expect([...waits].sort((a, b) => a - b)).toEqual(waits);
    });

    it("does not retry a module that does not parse", async () => {
        const broken = new SyntaxError("Unexpected token '{'");
        const { asked, load } = flakyImport(Infinity, broken);
        await expect(withRetry(() => load(SRC), { wait: noWait })).rejects.toBe(broken);
        expect(asked).toHaveLength(1);
    });

    it("recovers after two failures in a row", async () => {
        const { asked, load } = flakyImport(2, FIREFOX);
        await expect(withRetry(() => load(SRC), { wait: noWait })).resolves.toHaveProperty("Part");
        expect(asked).toHaveLength(3);
    });
});

describe("trying again by itself", () => {
    it("retries when the connection comes back and when the page is looked at again", () => {
        const retry = vi.fn();
        const stop = onPartRecovery(retry);
        window.dispatchEvent(new Event("online"));
        expect(retry).toHaveBeenCalledTimes(1);

        vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
        document.dispatchEvent(new Event("visibilitychange"));
        expect(retry).toHaveBeenCalledTimes(1);
        vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
        document.dispatchEvent(new Event("visibilitychange"));
        expect(retry).toHaveBeenCalledTimes(2);

        stop();
        window.dispatchEvent(new Event("online"));
        expect(retry).toHaveBeenCalledTimes(2);
    });
});

describe("saying why it failed", () => {
    it("asks the server for the address outside the module loader", async () => {
        const fetched = vi.fn(async () => new Response("Not found", { status: 404, headers: { "content-type": "text/plain" } }));
        vi.stubGlobal("fetch", fetched);
        await expect(probe(SRC)).resolves.toBe("404 text/plain");
        expect(fetched).toHaveBeenCalledWith(SRC, expect.objectContaining({ cache: "no-store" }));
        vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("Load failed"))));
        await expect(probe(SRC)).resolves.toBe("no answer (TypeError)");
        vi.unstubAllGlobals();
    });
});
