// Frightened voices are synthesized and differ, and when every spatial voice is busy the farthest sound gives way.
import { describe, expect, it } from "vitest";
import { WeaponAudio } from "../../../arcade/engine/shooter/audio/weapon-audio.js";
import { cueSample } from "../../../arcade/engine/shooter/audio/weapon-samples.js";

describe("screams", () => {
    it("come in voices that differ, audible and never clipping", () => {
        const all = ["scream0", "scream1", "scream2", "scream3", "gasp0", "gasp1"].map((name) => cueSample(name, 8000) as Float32Array);
        for (const data of all) {
            const peak = data.reduce((most, x) => Math.max(most, Math.abs(x)), 0);
            expect(peak).toBeGreaterThan(0.2);
            expect(peak).toBeLessThanOrEqual(1);
        }
        expect(all[4]!.length).toBeLessThan(all[0]!.length / 2);
    });
});

describe("the voice cap", () => {
    it("takes a silent voice first, then the farthest, and drops a sound farther than all", () => {
        const audio = new WeaponAudio({ soundOn: () => true, volume: () => 1, tones: {}, colliders: () => [] });
        audio.context = { currentTime: 10 };
        const voice = (distance: number, until: number) => ({ distance, until, sources: [null, null], panner: { setPosition: () => {} } });
        const pool = [voice(5, 20), voice(50, 20), voice(1, 0)];
        expect(audio.voice(pool, { x: 100, y: 0, z: 0 })).toBe(pool[2]);
        pool[2]!.until = 20;
        expect(audio.voice(pool, { x: 200, y: 0, z: 0 })).toBeNull();
        expect(audio.voice(pool, { x: 10, y: 0, z: 0 })).toBe(pool[2]);
    });
});
