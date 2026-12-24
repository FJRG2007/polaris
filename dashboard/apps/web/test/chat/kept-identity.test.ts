/**
 * A read of the chat lists that found nothing new keeps what is drawn (BUG-0235).
 */

import { describe, expect, it } from "vitest";
import { keptList, keptSet } from "@/app/(app)/chat/kept-identity";

describe("keptList", () => {
    it("keeps the drawn list when the read says the same", () => {
        const drawn = [{ id: "s1", name: "Ops" }];
        expect(keptList(drawn, [{ id: "s1", name: "Ops" }])).toBe(drawn);
    });

    it("takes the read when anything in it changed", () => {
        const drawn = [{ id: "s1", name: "Ops" }];
        const renamed = [{ id: "s1", name: "Operations" }];
        expect(keptList(drawn, renamed)).toBe(renamed);
        const more = [...drawn, { id: "s2", name: "Dev" }];
        expect(keptList(drawn, more)).toBe(more);
    });
});

describe("keptSet", () => {
    it("keeps the drawn set when it holds the same ids, in any order", () => {
        const drawn = new Set(["a", "b"]);
        expect(keptSet(drawn, ["b", "a"])).toBe(drawn);
    });

    it("makes a new one when an id came or went", () => {
        const drawn = new Set(["a", "b"]);
        expect([...keptSet(drawn, ["a"])]).toEqual(["a"]);
        expect([...keptSet(drawn, ["a", "c"])]).toEqual(["a", "c"]);
    });
});
