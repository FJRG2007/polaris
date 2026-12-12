/**
 * A UUID on a page that is not a secure context. `crypto.randomUUID` is missing
 * there (http on a LAN address), and the dashboard crashed with
 * `crypto.randomUUID is not a function` until every caller went through
 * `randomUuid`.
 */

import { webcrypto } from "node:crypto";
import { randomUuid } from "../src/random-uuid.js";
import { afterEach, describe, expect, it, vi } from "vitest";

const V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** The `crypto` an insecure page has: random bytes, no `randomUUID`. */
function insecurePage(): void {
    vi.stubGlobal("crypto", { getRandomValues: webcrypto.getRandomValues.bind(webcrypto) });
}

afterEach(() => {
    vi.unstubAllGlobals();
});

describe("randomUuid", () => {
    it("uses crypto.randomUUID where the page has it", () => {
        const native = vi.fn(() => "11111111-2222-4333-8444-555555555555");
        vi.stubGlobal("crypto", {
            randomUUID: native,
            getRandomValues: webcrypto.getRandomValues.bind(webcrypto)
        });
        expect(randomUuid()).toBe("11111111-2222-4333-8444-555555555555");
        expect(native).toHaveBeenCalledOnce();
    });

    it("makes a version 4 UUID where crypto.randomUUID is missing", () => {
        insecurePage();
        expect(globalThis.crypto.randomUUID).toBeUndefined();
        for (let index = 0; index < 200; index += 1) expect(randomUuid()).toMatch(V4);
    });

    it("never repeats itself on an insecure page", () => {
        insecurePage();
        const made = new Set(Array.from({ length: 5000 }, () => randomUuid()));
        expect(made.size).toBe(5000);
    });

    it("is a version 4 UUID with the native function too", () => {
        expect(randomUuid()).toMatch(V4);
    });
});
