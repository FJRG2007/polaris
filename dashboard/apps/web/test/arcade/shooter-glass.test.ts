// Car windows and seats: a pane cracks and then shatters, two browsers agree on the damage, each seat fires only
// through its own window and metal takes most of a round.
import { describe, expect, it } from "vitest";
import { BROKEN, CRACKED, WHOLE, cabinShare, canShootFromSeat, hitPane, mergeGlass, paneState, seatAt } from "../../../arcade/engine/shooter/vehicles/glass.js";
import { CAR_HULL, castVehicles } from "../../../arcade/engine/shooter/vehicles/hull.js";
import { readEvent } from "../../../arcade/engine/shooter/net/protocol.js";

const turn = (degrees: number) => (degrees * Math.PI) / 180;

describe("a car window", () => {
    it("cracks, then shatters, each pane on its own", () => {
        const once = hitPane(0, 2);
        expect(paneState(once, 2)).toBe(CRACKED);
        expect(paneState(once, 3)).toBe(WHOLE);
        const twice = hitPane(once, 2);
        expect(paneState(twice, 2)).toBe(BROKEN);
        expect(hitPane(twice, 2)).toBe(twice);
    });

    it("is as damaged as either browser saw it", () => {
        const merged = mergeGlass(hitPane(hitPane(0, 0), 0), hitPane(0, 5));
        expect(paneState(merged, 0)).toBe(BROKEN);
        expect(paneState(merged, 5)).toBe(CRACKED);
    });

    it("is the one the round met", () => {
        const car = { x: 0, z: 0, heading: 0, hull: CAR_HULL };
        const side = castVehicles({ x: 5, y: 1.2, z: -0.2 }, { x: -1, y: 0, z: 0 }, 20, [car]);
        expect(side).toMatchObject({ surface: "glass", pane: 2 });
        const front = castVehicles({ x: 0, y: 1.2, z: 5 }, { x: 0, y: 0, z: -1 }, 20, [car]);
        expect(front).toMatchObject({ surface: "glass", pane: 0 });
    });
});

describe("shooting from a seat", () => {
    it("gives a passenger a side arc with a pistol or an SMG, and the driver a narrower one with a pistol", () => {
        expect(canShootFromSeat(1, "smg", turn(-90))).toBe(true);
        expect(canShootFromSeat(1, "smg", turn(90))).toBe(false);
        expect(canShootFromSeat(1, "rifle", turn(-90))).toBe(false);
        expect(canShootFromSeat(0, "pistol", turn(90))).toBe(true);
        expect(canShootFromSeat(0, "smg", turn(90))).toBe(false);
        expect(canShootFromSeat(0, "pistol", turn(0))).toBe(false);
    });

    it("seats the driver on the car's own side wherever it faces", () => {
        expect(seatAt({ x: 0, z: 0, heading: Math.PI }, 0).x).toBeCloseTo(-0.4);
    });

    it("lets a round through an open window whole, and little of it through the metal", () => {
        expect(cabinShare("glass", BROKEN)).toBe(1);
        expect(cabinShare("glass", CRACKED)).toBeLessThan(1);
        expect(cabinShare("metal", WHOLE)).toBeLessThan(0.25);
    });

    it("tells the others about a window in a few numbers", () => {
        expect(readEvent({ t: "glass", k: 3, g: 5 }, false)).toBeTruthy();
        expect(readEvent({ t: "glass", k: 3 }, false)).toBeNull();
    });
});
