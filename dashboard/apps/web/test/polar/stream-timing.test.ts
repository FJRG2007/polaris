/**
 * The line a turn logs about how its answer arrived: counts and timings only.
 */

import { describe, expect, it } from "vitest";
import { streamTiming } from "@/lib/polar/stream-timing";

describe("streamTiming", () => {
    it("reports an answer that came whole as one delta", () => {
        const timing = streamTiming(1_000);
        timing.note("text", 9_400);
        expect(timing.line("amazon-bedrock")).toBe(
            "polar: turn stream amazon-bedrock text 1 deltas first 8400ms last 8400ms, reasoning 0"
        );
    });

    it("counts both kinds with their first and last arrival", () => {
        const timing = streamTiming(0);
        timing.note("reasoning", 100);
        timing.note("reasoning", 300);
        timing.note("text", 500);
        timing.note("text", 650);
        timing.note("text", 900);
        expect(timing.line("anthropic")).toBe(
            "polar: turn stream anthropic text 3 deltas first 500ms last 900ms, reasoning 2 deltas first 100ms last 300ms"
        );
    });

    it("says nothing arrived when nothing did", () => {
        expect(streamTiming(0).line("groq")).toBe("polar: turn stream groq text 0, reasoning 0");
    });
});
