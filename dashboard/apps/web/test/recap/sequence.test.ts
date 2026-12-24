import { describe, expect, it } from "vitest";
import { BPM, STEPS_PER_BAR, notesAt, sectionFor, type Section } from "@/app/(app)/year/sequence";

const LOOP = STEPS_PER_BAR * 4;
const bar = (section: Section) =>
    Array.from({ length: STEPS_PER_BAR }, (_, step) => notesAt(section, step)).flat();
const voices = (section: Section) => new Set(bar(section).map((note) => note.voice));

describe("the soundtrack's sequencer", () => {
    it("plays at a lo-fi pop tempo", () => {
        expect(BPM).toBeGreaterThanOrEqual(100);
        expect(BPM).toBeLessThanOrEqual(120);
    });

    it("starts calm, builds, lifts on the reveals and ends gently", () => {
        expect([...voices("intro")].sort()).toEqual(["chord", "hat"]);
        expect(voices("build")).toContain("kick");
        expect(voices("build")).not.toContain("lead");
        expect(voices("lift")).toContain("lead");
        expect(bar("lift").length).toBeGreaterThan(bar("build").length);
        expect(voices("outro")).not.toContain("snare");
        expect(bar("outro").length).toBeLessThan(bar("build").length);
    });

    it("repeats after four bars", () => {
        for (let step = 0; step < LOOP; step++)
            expect(notesAt("lift", step + LOOP)).toEqual(notesAt("lift", step));
    });

    it("gives each slide its section", () => {
        expect(["intro", "messages", "people", "type", "end"].map(sectionFor)).toEqual([
            "intro",
            "build",
            "lift",
            "lift",
            "outro"
        ]);
    });
});
