// What a slide looks and travels like: the body goes down and leans back, and the others are told.
import { describe, expect, it } from "vitest";
import { PersonRig } from "../../../arcade/engine/shooter/characters/pedestrians.js";
import { readEvent } from "../../../arcade/engine/shooter/net/protocol.js";

describe("sliding", () => {
    const flat = () => 0;

    it("puts the hips down and leans the body back, and lets it up again", () => {
        const rig = new PersonRig({ seed: 1 });
        const run = (slide: number) => {
            rig.slide = slide;
            for (let i = 0; i < 40; i++) rig.update(1 / 60, 0, i * 0.01, 0, flat, null);
            return { y: rig.pelvisY, tilt: rig.pelvisTilt };
        };
        const up = run(0);
        const down = run(1);
        expect(down.y).toBeLessThan(up.y - 0.3);
        expect(down.tilt).toBeLessThan(0);
        expect(run(0).y).toBeGreaterThan(down.y + 0.3);
    });

    it("is said with what the player holds", () => {
        expect(readEvent({ t: "held", w: "smg", reload: false, s: true }, false)).toBeTruthy();
        expect(readEvent({ t: "held", w: "smg", reload: false, s: 1 }, false)).toBeNull();
    });
});
