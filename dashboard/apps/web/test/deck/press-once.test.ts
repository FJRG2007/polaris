/**
 * A deck press that arrives twice - the plugin's failover sending it again on
 * another address while the first is still running - runs once (BUG-0454).
 */

import { beforeEach, describe, expect, it } from "vitest";
import {
    forgetPresses,
    pressId,
    pressOnce,
    PRESS_HELD_MS,
    PRESS_LIMIT
} from "@/lib/deck/press-once";

const ID = "6f0c1a2e-8a4b-4c1d-9e2f-3a4b5c6d7e8f";

beforeEach(() => forgetPresses());

describe("pressOnce", () => {
    it("runs a press once when its second arrival comes while the first still runs", async () => {
        let runs = 0;
        let finish: (value: string) => void = () => undefined;
        const run = () => {
            runs += 1;
            return new Promise<string>((resolve) => (finish = resolve));
        };
        const first = pressOnce("k1 places.device-toggle", ID, run, 0);
        const second = pressOnce("k1 places.device-toggle", ID, run, 8_000);
        finish("off");
        expect(await first).toBe("off");
        expect(await second).toBe("off");
        expect(runs).toBe(1);
    });

    it("answers a late second arrival what the first answered", async () => {
        let runs = 0;
        const run = async () => ++runs;
        expect(await pressOnce("k1 a", ID, run, 0)).toBe(1);
        expect(await pressOnce("k1 a", ID, run, 14_000)).toBe(1);
        expect(runs).toBe(1);
    });

    it("runs every new press, another key's, and one with no id", async () => {
        let runs = 0;
        const run = async () => ++runs;
        await pressOnce("k1 a", ID, run, 0);
        await pressOnce("k1 a", "7f0c1a2e-8a4b-4c1d-9e2f-3a4b5c6d7e8f", run, 0);
        await pressOnce("k2 a", ID, run, 0);
        await pressOnce("k1 a", null, run, 0);
        await pressOnce("k1 a", null, run, 0);
        expect(runs).toBe(5);
    });

    it("forgets a press once it is old, and keeps no more than its limit", async () => {
        let runs = 0;
        const run = async () => ++runs;
        await pressOnce("k1 a", ID, run, 0);
        await pressOnce("k1 a", ID, run, PRESS_HELD_MS + 1);
        expect(runs).toBe(2);
        forgetPresses();
        for (let index = 0; index <= PRESS_LIMIT; index += 1)
            await pressOnce("k1 a", `press-${String(index).padStart(8, "0")}`, run, 10);
        // The oldest was dropped to make room: sent again, it runs again.
        const before = runs;
        await pressOnce("k1 a", "press-00000000", run, 10);
        expect(runs).toBe(before + 1);
    });
});

describe("pressId", () => {
    it("takes a plain id and refuses anything else", () => {
        expect(pressId(ID)).toBe(ID);
        expect(pressId(` ${ID} `)).toBe(ID);
        expect(pressId(null)).toBeNull();
        expect(pressId("short")).toBeNull();
        expect(pressId("has spaces in it")).toBeNull();
        expect(pressId("x".repeat(101))).toBeNull();
    });
});
