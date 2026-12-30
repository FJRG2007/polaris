/**
 * Skyline Roam's third-person scheme: camera-relative directions, the vehicle
 * orbit's pitch limits and recenter timer, and the spring arm's length for a hit.
 */

import "../../../arcade/game/new-york/engine/setup.js";
import { describe, expect, it } from "vitest";

import * as rules from "../../../arcade/engine/shooter/player/player-rules.js";

const { VEHICLE_CAMERA } = rules;

describe("camera-relative movement", () => {
    it("goes where the camera faces, whatever the body does", () => {
        const east = rules.cameraRelativeMove(1, 0, Math.PI / 2);
        expect(east.x).toBeCloseTo(1);
        expect(east.z).toBeCloseTo(0);
        // Right of a camera looking along +z is -x
        expect(rules.cameraRelativeMove(0, 1, 0).x).toBeCloseTo(-1);
    });
});

describe("vehicle orbit", () => {
    const turned = () => ({ yaw: 2, pitch: 0.6, idle: 0 });

    it("keeps the pitch inside its limits", () => {
        expect(rules.clampOrbitPitch(3)).toBe(VEHICLE_CAMERA.pitch[1]);
        expect(rules.clampOrbitPitch(-3)).toBe(VEHICLE_CAMERA.pitch[0]);
        expect(rules.clampOrbitPitch(Number.NaN)).toBe(VEHICLE_CAMERA.restPitch);
    });

    it("waits for the idle time before drifting back", () => {
        const orbit = turned();
        rules.stepRecenter(orbit, VEHICLE_CAMERA.recenterAfter - 0.1, { speed: 10 });
        expect(orbit.yaw).toBe(2);
        for (let i = 0; i < 240; i++) rules.stepRecenter(orbit, 1 / 60, { speed: 10 });
        expect(orbit.yaw).toBeCloseTo(0, 2);
        expect(orbit.pitch).toBeCloseTo(VEHICLE_CAMERA.restPitch, 2);
    });

    it("restarts the timer on a drag and leaves a parked vehicle's view alone", () => {
        const dragged = { yaw: 2, pitch: 0.6, idle: 10 };
        rules.stepRecenter(dragged, 1, { speed: 10, held: true });
        expect(dragged).toEqual({ yaw: 2, pitch: 0.6, idle: 0 });
        const parked = turned();
        rules.stepRecenter(parked, 10, { speed: 0 });
        expect(parked.yaw).toBe(2);
    });

    it("drifts the same at 30 and 144 frames a second", () => {
        const run = (fps: number) => {
            const orbit = { yaw: 2, pitch: 0.6, idle: VEHICLE_CAMERA.recenterAfter };
            for (let i = 0; i < fps; i++) rules.stepRecenter(orbit, 1 / fps, { speed: 10 });
            return orbit.yaw;
        };
        expect(run(30)).toBeCloseTo(run(144), 6);
    });
});

describe("spring arm length", () => {
    it("is whole with no hit, short of a hit by the probe, and never under its minimum", () => {
        expect(rules.armDistance(8, Infinity, 0.25, 1.2)).toBe(8);
        expect(rules.armDistance(8, 5, 0.25, 1.2)).toBeCloseTo(4.75);
        expect(rules.armDistance(8, 0.5, 0.25, 1.2)).toBe(1.2);
        expect(rules.armDistance(8, 0.1, 0.25)).toBe(0);
    });
});
