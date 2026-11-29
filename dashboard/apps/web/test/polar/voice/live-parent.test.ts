import { describe, expect, it } from "vitest";
import { liveParentId } from "@/lib/polar/live-voice";

describe("liveParentId", () => {
    it("chains two exchanges saved before the screen shows the first", () => {
        const screen = [{ id: "q0" }, { id: "a0" }];
        // The first exchange hangs from the newest message on screen.
        expect(liveParentId(screen, null)).toBe("a0");
        // The second, saved before a render, hangs from the first one's reply,
        // not from the same message (which would fork the thread).
        expect(liveParentId(screen, "a1")).toBe("a1");
    });

    it("follows the screen once the saved reply is on it", () => {
        expect(liveParentId([{ id: "a1" }, { id: "typed" }], "a1")).toBe("typed");
        expect(liveParentId([], null)).toBeNull();
    });
});
