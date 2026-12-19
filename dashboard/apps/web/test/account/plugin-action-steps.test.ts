import { describe, expect, it } from "vitest";
import {
    appendBlock,
    appendStep,
    clampWait,
    MAX_STEPS,
    moveStep,
    removeStep,
    setStepAction,
    setStepWait
} from "@/app/(app)/account/plugins/action-steps";

const two = [{ action: "call.mic" }, { action: "call.camera", delay: 500 }];

describe("editing a control's list of actions", () => {
    it("stores one action as plain text and several as a list, and nothing as null", () => {
        expect(appendStep(null, "call.mic")).toBe("call.mic");
        expect(appendStep("call.mic", "call.camera")).toEqual([
            { action: "call.mic" },
            { action: "call.camera" }
        ]);
        expect(removeStep(two, 1)).toBe("call.mic");
        expect(removeStep("call.mic", 0)).toBeNull();
    });

    it("refuses a step past the limit", () => {
        const full = Array.from({ length: MAX_STEPS }, () => ({ action: "call.mic" }));
        expect(appendStep(full, "call.camera")).toBeNull();
    });

    it("keeps an action that lasts while held alone", () => {
        const rules = { held: new Set(["device:discord.ptt"]) };
        expect(appendStep(null, "device:discord.ptt", rules)).toBe("device:discord.ptt");
        expect(appendStep("call.mic", "device:discord.ptt", rules)).toBeNull();
        expect(appendStep("device:discord.ptt", "call.mic", rules)).toBeNull();
        expect(appendBlock("device:discord.ptt", rules)).toBe("held");
        expect(appendBlock(null, rules)).toBeNull();
        expect(appendStep("call.mic", "call.camera", rules)).toEqual([
            { action: "call.mic" },
            { action: "call.camera" }
        ]);
    });

    it("moves a step, leaving a move that changes nothing as it was", () => {
        expect(moveStep(two, 1, 0)).toEqual([{ action: "call.camera" }, { action: "call.mic" }]);
        expect(moveStep(two, 0, 0)).toBe(two);
        expect(moveStep(two, 0, 5)).toBe(two);
    });

    it("keeps a step's wait when its action changes, and never gives the first step one", () => {
        expect(setStepAction(two, 1, "call.share")).toEqual([
            { action: "call.mic" },
            { action: "call.share", delay: 500 }
        ]);
        expect(setStepWait(two, 0, 300)).toEqual([
            { action: "call.mic" },
            { action: "call.camera", delay: 500 }
        ]);
        expect(setStepWait(two, 1, 0)).toEqual([{ action: "call.mic" }, { action: "call.camera" }]);
        // The step that moves to the front loses its wait: nothing comes before it.
        expect(moveStep(two, 1, 0)).toEqual([{ action: "call.camera" }, { action: "call.mic" }]);
    });

    it("keeps a wait to whole milliseconds within the limit", () => {
        expect(clampWait(1500.4)).toBe(1500);
        expect(clampWait(-5)).toBe(0);
        expect(clampWait(10 ** 9)).toBe(10_000);
        expect(clampWait(Number.NaN)).toBe(0);
    });
});
