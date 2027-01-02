/** A crouch taken at a sprint slides, and the slide dies down to a crouched walk. */

import { describe, expect, it } from "vitest";
import { PERSON_MOVE, startSlide, stepSlide } from "../../../arcade/engine/shooter/player/player-rules.js";

describe("sliding", () => {
    it("starts from a sprint and not from a run", () => {
        expect(startSlide(0, PERSON_MOVE.run)).toBeNull();
        expect(startSlide(0, PERSON_MOVE.sprint)!.vz).toBeGreaterThan(PERSON_MOVE.sprint);
    });

    it("keeps its way and ends within a couple of seconds", () => {
        let v = startSlide(PERSON_MOVE.sprint, 0);
        let frames = 0;
        while (v && frames < 600) {
            expect(v.vz).toBe(0);
            v = stepSlide(v.vx, v.vz, 1 / 60);
            frames++;
        }
        expect(frames).toBeGreaterThan(30);
        expect(frames).toBeLessThan(120);
    });
});
