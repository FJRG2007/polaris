// @vitest-environment jsdom
// Vehicles as things on the map: walked up to, got into and out of, parked, taken from traffic.
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { URL as FileUrl, fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parkingSpots } from "../../../arcade/game/new-york/engine/parking.js";
import * as THREE from "../../../arcade/node_modules/three/build/three.webgpu.js";
import { VehiclePrompt } from "../../../arcade/engine/shooter/vehicles/prompt.js";
import { defineWorld } from "../../../arcade/engine/shooter/world/define-world.js";
import { PlayerController } from "../../../arcade/engine/shooter/player/controllers.js";
import { bindings, canonical } from "../../../arcade/engine/shooter/input/keybindings.js";
import { defineVehicles } from "../../../arcade/engine/shooter/vehicles/define-vehicle.js";
import { handleInteractKey, interact, interaction } from "../../../arcade/engine/shooter/vehicles/interaction.js";

const APP = fileURLToPath(new FileUrl("../../../arcade/", import.meta.url));
const HANDLING = { speed: 30, reverseSpeed: 10, acceleration: 5, rolling: 0.2, drag: 0.001, coast: 0.6, brake: 9, handbrake: 6, wheelbase: 2.7, grip: 9, cornering: 10 };

function body(type: string, x: number, z: number) {
    const wheels: unknown[] = [];
    const entity: Record<string, unknown> = {
        type, mesh: new THREE.Group(), position: new THREE.Vector3(x, 0, z), heading: 0, speed: 0, vx: 0, vz: 0,
        chassisPivot: new THREE.Group(), tiltPivot: new THREE.Group(), mainRotorPivot: new THREE.Group(), tailRotorPivot: new THREE.Group(),
        wheels, angularVel: 0, verticalSpeed: 0, turbo: 0, pitchAngle: 0, rollAngle: 0,
        cameraTargetOffset: new THREE.Vector3(), chaseDistance: 6, chaseHeight: 2, look: { body: "sedan", color: 1 }
    };
    entity.setLook = (look: unknown) => { entity.look = look; };
    return entity;
}

const parked = () => ({ mesh: new THREE.Group(), set() {} });

function scene(walls: object[] = []) {
    const vehicles = defineVehicles({
        car: { kind: "car", seats: 4, handling: HANDLING, spawnTags: [], create: () => body("car", 0, 0), createParked: parked },
        helicopter: { kind: "heli", seats: 2, handling: {}, spawnTags: [], create: () => body("helicopter", 60, 60) }
    });
    const world = defineWorld({
        bounds: { minX: -100, maxX: 100, minZ: -100, maxZ: 100 }, groundHeight: () => 0, spawns: { person: { x: 1.6, z: 0 } }, vehicles
    });
    const controller = new PlayerController(new THREE.Scene(), walls, world);
    const step = (frames = 70) => {
        for (let i = 0; i < frames; i++) controller.update(1 / 60, i / 60);
    };
    step(1);
    return { controller, step, person: controller.entities.person, car: controller.entities.car, heli: controller.entities.helicopter };
}

function stand(s: ReturnType<typeof scene>, x: number, z: number) {
    s.person.position.set(x, 0, z);
}

afterEach(() => {
    bindings.reset();
    localStorage.clear();
    document.body.innerHTML = "";
});

describe("getting into a vehicle", () => {
    it("is offered only within reach of a door", () => {
        const s = scene();
        stand(s, 2.5, 0);
        expect(interaction(s.controller)).toMatchObject({ type: "enter", verb: "drive" });
        stand(s, 8, 0);
        expect(interaction(s.controller)).toBeNull();
        expect(interact(s.controller)).toBeNull();
        expect(s.controller.activeMode).toBe("person");
    });

    it("drives it with E, shows the person getting in, and steps out beside the door", () => {
        const s = scene();
        stand(s, 1.6, 0);
        interact(s.controller);
        expect(s.controller.activeMode).toBe("car");
        expect(s.controller.boarding?.active).toBe(true);
        // Nothing to do while the door is still swinging
        expect(interaction(s.controller)).toBeNull();
        s.step();
        expect(interaction(s.controller)).toEqual({ type: "exit", blocked: null });
        interact(s.controller);
        expect(s.controller.activeMode).toBe("person");
        expect(s.person.position.x).toBeCloseTo(1.45);
        expect(s.person.position.z).toBeCloseTo(0);
    });

    it("steps out of the other door when a wall stands against the driver's", () => {
        const s = scene([{ minX: 1, maxX: 4, minY: 0, maxY: 3, minZ: -5, maxZ: 5 }]);
        stand(s, -1.5, 0);
        interact(s.controller);
        s.step();
        interact(s.controller);
        expect(s.person.position.x).toBeCloseTo(-1.45);
    });

    it("refuses to let a driver out at speed, or a pilot in the air", () => {
        const s = scene();
        stand(s, 1.6, 0);
        interact(s.controller);
        s.step();
        s.car.speed = 20;
        expect(interact(s.controller)).toMatchObject({ type: "exit", blocked: "fast" });
        expect(s.controller.activeMode).toBe("car");

        const flying = scene();
        stand(flying, 61.7, 60.9);
        expect(interaction(flying.controller)).toMatchObject({ verb: "fly" });
        interact(flying.controller);
        flying.step();
        flying.heli.position.y = 40;
        expect(interact(flying.controller)).toMatchObject({ blocked: "airborne" });
        flying.heli.position.y = 0.25;
        flying.heli.speed = 0;
        expect(interact(flying.controller)).toMatchObject({ blocked: null });
        expect(flying.controller.activeMode).toBe("person");
    });

    it("takes a parked car where it stands and leaves the one driven before", () => {
        const s = scene();
        s.controller.fleet.setSpots([{ mode: "car", x: 30, z: 0, heading: 1, look: { body: "suv", color: 2 } }]);
        stand(s, 30, 1.9);
        interact(s.controller);
        expect(s.controller.activeMode).toBe("car");
        expect([s.car.position.x, s.car.position.z, s.car.heading]).toEqual([30, 0, 1]);
        expect(s.car.look).toEqual({ body: "suv", color: 2 });
        expect(s.controller.fleet.near(0, 0, 100)).toMatchObject([{ mode: "car", x: 0, z: 0, look: { body: "sedan" } }]);
    });

    it("draws a bounded number of the parked ones, the nearest", () => {
        const s = scene();
        s.controller.fleet.setSpots(Array.from({ length: 400 }, (_, i) => ({ mode: "car", x: 10 + i * 0.4, z: 20, heading: 0 })));
        s.step(2);
        expect(s.controller.fleet.visible).toHaveLength(12);
        expect(s.controller.fleet.views.get("car")).toHaveLength(12);
        expect(s.controller.fleet.markers(0, 20).length).toBeLessThanOrEqual(62);
    });

    it("never leaves a spot inside a body the player left there", () => {
        const s = scene();
        s.controller.fleet.setSpots([{ mode: "car", x: 0.5, z: 0, heading: 0 }, { mode: "car", x: 30, z: 0, heading: 0 }]);
        s.controller.fleet.clearParkedBodies();
        expect(s.controller.fleet.near(0, 0, 100)).toMatchObject([{ x: 30 }]);
    });

    it("is solid: a walker does not pass through a parked car", () => {
        const s = scene();
        s.controller.fleet.setSpots([{ mode: "car", x: 30, z: 0, heading: 0 }]);
        s.step(2);
        const at = new THREE.Vector3(30.5, 0, 0);
        s.controller.pushOut(at, 0.48);
        expect(Math.abs(at.x - 30)).toBeGreaterThan(1.3);
    });

    it("takes a car from slow traffic, and its driver runs; a fast one is left alone", () => {
        const s = scene();
        const car = { ref: {}, x: 30, z: 0, heading: 0, speed: 9, look: { body: "van", color: 3 } };
        const take = vi.fn();
        s.controller.fleet.traffic = { nearest: () => car, take };
        stand(s, 31.6, 0);
        expect(interaction(s.controller)).toBeNull();
        car.speed = 0;
        expect(interaction(s.controller)).toMatchObject({ verb: "take" });
        interact(s.controller);
        expect(take).toHaveBeenCalledWith(car.ref);
        expect(s.car.position.x).toBe(30);
        expect(s.controller.fleeing.runners.filter((runner: { left: number }) => runner.left > 0)).toHaveLength(1);
        s.step(600);
        expect(s.controller.fleeing.runners.every((runner: { left: number }) => runner.left <= 0)).toBe(true);
    });
});

describe("the interact key and its prompt", () => {
    function press(code: string, controller: PlayerController, blocked = false) {
        const listener = (e: KeyboardEvent) => handleInteractKey(canonical(e.code), e, controller, blocked);
        window.addEventListener("keydown", listener);
        window.dispatchEvent(new KeyboardEvent("keydown", { code }));
        window.removeEventListener("keydown", listener);
    }

    it("follows the binding, and F only gets out", () => {
        const s = scene();
        stand(s, 1.6, 0);
        press("KeyF", s.controller);
        press("KeyE", s.controller, true);
        expect(s.controller.activeMode).toBe("person");
        bindings.bind("interact", "KeyG");
        press("KeyE", s.controller);
        expect(s.controller.activeMode).toBe("person");
        press("KeyG", s.controller);
        expect(s.controller.activeMode).toBe("car");
        s.step();
        press("KeyF", s.controller);
        expect(s.controller.activeMode).toBe("person");
    });

    it("names the bound key, and hides when there is nothing to do", () => {
        const onPress = vi.fn();
        const prompt = new VehiclePrompt(onPress);
        const button = document.querySelector<HTMLButtonElement>("[data-vehicle-prompt]")!;
        prompt.update(0.1, null);
        expect(button.hidden).toBe(true);
        bindings.bind("interact", "KeyG");
        prompt.update(0.1, { type: "enter", verb: "drive", target: {} });
        expect(button.hidden).toBe(false);
        expect(button.querySelector("kbd")!.textContent).toBe("G");
        button.click();
        expect(onPress).toHaveBeenCalled();
    });
});

describe("Skyline Roam", () => {
    it("offers no way to switch vehicle or to teleport", () => {
        const page = readFileSync(join(APP, "game", "new-york", "index.html"), "utf8");
        expect(page).not.toMatch(/data-mode=|data-teleport|teleport-popover|mode-switch/);
        for (const locale of ["en-US", "es-ES"]) {
            const catalog = JSON.parse(readFileSync(join(APP, "messages", locale, "new-york.json"), "utf8"));
            expect(catalog.teleport).toBeUndefined();
            // Seats are switched inside one vehicle; there is still no key to swap vehicles.
            expect(Object.keys(catalog.shooter.vehicle).sort()).toEqual(["airborne", "board", "drive", "fast", "fly", "leave", "ride", "seat", "take"]);
            expect(JSON.stringify(catalog.loading)).not.toMatch(/1 (to|a) 4/);
        }
    });

    it("parks cars beside the lanes, never in one, and bikes on the sidewalk", () => {
        const edge = { sx: 0, sz: 0, dx: 0, dz: 1, rx: -1, rz: 0, len: 300, half: 10.65, lanes: [-7.2, -3.6, 0, 3.6, 7.2] };
        const spots = parkingSpots([edge], () => true);
        const cars = spots.filter((spot) => spot.mode === "car");
        expect(cars.length).toBeGreaterThan(2);
        // Offsets are along the lane's right (-x here): past the outer lane's side, short of the curb
        for (const car of cars) {
            expect(-car.x - 0.86).toBeGreaterThan(7.2 + 0.85);
            expect(-car.x + 0.86).toBeLessThan(10.65);
        }
        expect(spots.filter((spot) => spot.mode === "cyclist").every((spot) => -spot.x > 10.65)).toBe(true);
        // A street with no room beside its lanes gets none
        expect(parkingSpots([{ ...edge, half: 8 }], () => true).some((spot) => spot.mode === "car")).toBe(false);
        expect(parkingSpots([edge], () => false)).toEqual([]);
    });
});
