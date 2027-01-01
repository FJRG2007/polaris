import type { UIMessage } from "ai";
import { describe, expect, it } from "vitest";
import { computerParts } from "@/components/polar/computer/computer-parts";
import { computerSettingsPatchSchema, DEFAULT_COMPUTER_SETTINGS, readComputerSettings } from "@/lib/polar/computer-settings";

describe("how a person wants their computer used", () => {
    it("reads anything unreadable as the default, field by field", () => {
        expect(readComputerSettings(null)).toEqual(DEFAULT_COMPUTER_SETTINGS);
        expect(readComputerSettings({ pointer: "warp", remember: false })).toEqual({ ...DEFAULT_COMPUTER_SETTINGS, remember: false });
    });

    it("takes a change of only what is named, and nothing else", () => {
        expect(computerSettingsPatchSchema.safeParse({ pointer: "slow" }).success).toBe(true);
        expect(computerSettingsPatchSchema.safeParse({ pointer: "slow", enabled: true }).success).toBe(false);
        expect(computerSettingsPatchSchema.safeParse({ instructions: "x".repeat(2_001) }).success).toBe(false);
    });

    it("lists the computer steps of the newest answer alone", () => {
        const messages = [
            { id: "1", role: "assistant", parts: [{ type: "tool-computer_look", toolCallId: "a", state: "output-available", input: {} }] },
            {
                id: "2",
                role: "assistant",
                parts: [
                    { type: "text", text: "ok" },
                    { type: "tool-computer_act", toolCallId: "b", state: "input-available", input: { action: "click" } }
                ]
            }
        ] as unknown as UIMessage[];
        expect(computerParts(messages)).toEqual([{ callId: "b", name: "computer_act", input: { action: "click" }, done: false }]);
    });
});
