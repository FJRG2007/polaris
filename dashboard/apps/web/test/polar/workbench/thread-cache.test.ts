import { beforeEach, describe, expect, it } from "vitest";
import { forgetThreads, keepThread, keptThread } from "@/lib/polar/thread-cache";

describe("the kept Code threads", () => {
    beforeEach(() => forgetThreads());

    it("answers what was last read, and forgets a session that is gone", () => {
        keepThread("a", { n: 1 });
        keepThread("a", { n: 2 });
        expect(keptThread("a")).toEqual({ n: 2 });
        keepThread("a", null);
        expect(keptThread("a")).toBeUndefined();
    });

    it("drops the one read longest ago past twelve", () => {
        for (let at = 0; at < 12; at++) keepThread(`s${at}`, { at });
        keepThread("s0", { at: 0 });
        keepThread("s12", { at: 12 });
        expect(keptThread("s1")).toBeUndefined();
        expect(keptThread("s0")).toEqual({ at: 0 });
    });
});
