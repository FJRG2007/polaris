/**
 * The named policies a password field asks for: every password made for one
 * satisfies the range its own form enforces, the Wi-Fi one can be typed on a TV,
 * and the draw rejects the biased tail of the random range instead of folding it
 * in with a remainder.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import {
    generatePasswordFor,
    PASSWORD_POLICIES,
    resolvePasswordPolicy
} from "../src/password-policy";

const WIFI_PRINTABLE = /^[\x20-\x7e]{8,63}$/;
const LOOK_ALIKES = /[lIOo01]/;

afterEach(() => vi.restoreAllMocks());

describe("named policies", () => {
    it("keep their generated length inside their own range", () => {
        for (const [name, policy] of Object.entries(PASSWORD_POLICIES)) {
            const made = generatePasswordFor(name as keyof typeof PASSWORD_POLICIES);
            expect(made, name).not.toBeNull();
            expect(made!.length, name).toBeGreaterThanOrEqual(policy.minLength);
            expect(made!.length, name).toBeLessThanOrEqual(policy.maxLength);
        }
    });

    it("make a Wi-Fi passphrase of printable ASCII, 20 characters, no look-alikes, no symbols", () => {
        for (let run = 0; run < 200; run += 1) {
            const made = generatePasswordFor("wifi")!;
            expect(made).toMatch(WIFI_PRINTABLE);
            expect(made).toHaveLength(20);
            expect(made).toMatch(/^[A-Za-z0-9]+$/);
            expect(made).not.toMatch(LOOK_ALIKES);
        }
    });

    it("make an account password of at least 10 characters with a digit and a symbol", () => {
        for (let run = 0; run < 100; run += 1) {
            const made = generatePasswordFor("account")!;
            expect(made.length).toBeGreaterThanOrEqual(10);
            expect(made).toMatch(/\d/);
            expect(made).toMatch(/[!#$%&*+\-=?@^_]/);
        }
    });

    it("make a different password every time", () => {
        const seen = new Set(Array.from({ length: 50 }, () => generatePasswordFor("generic")));
        expect(seen.size).toBe(50);
    });

    it("clamp a custom policy's length into its range, and take a policy object as it is", () => {
        const policy = {
            minLength: 8,
            maxLength: 12,
            wanted: { ...PASSWORD_POLICIES.generic.wanted, length: 40 }
        };
        expect(generatePasswordFor(policy)).toHaveLength(12);
        expect(resolvePasswordPolicy(policy)).toBe(policy);
        expect(resolvePasswordPolicy(undefined)).toBe(PASSWORD_POLICIES.generic);
    });

    it("answer null for a policy the generator cannot honor", () => {
        const policy = {
            minLength: 1,
            maxLength: 4,
            wanted: { ...PASSWORD_POLICIES.generic.wanted }
        };
        expect(generatePasswordFor(policy)).toBeNull();
    });
});

describe("the random draw", () => {
    /** How many 32-bit draws one wifi password costs when the first value is `first`. */
    function drawsWhenFirstIs(first: number): number {
        const spy = vi.spyOn(crypto, "getRandomValues");
        let calls = 0;
        spy.mockImplementation(((array: Uint32Array) => {
            // The third draw is the first from the mixed pool, whose size is not a
            // power of two; the digit pool's eight characters divide 2^32 exactly.
            calls += 1;
            array[0] = calls === 3 ? first : 5;
            return array;
        }) as typeof crypto.getRandomValues);
        generatePasswordFor("wifi");
        const count = spy.mock.calls.length;
        spy.mockRestore();
        return count;
    }

    it("redraws a value from the short tail instead of taking a remainder", () => {
        // 0xFFFFFFFF is past the last whole multiple of the pool size, so a
        // correct draw discards it and asks again: one extra draw, not a biased pick.
        expect(drawsWhenFirstIs(0xffffffff)).toBe(drawsWhenFirstIs(0) + 1);
    });
});
