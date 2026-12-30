// @vitest-environment jsdom
// What vehicles do back: they stop rounds, stand in traffic's way, open a real door and are got on to.
import { describe, expect, it } from "vitest";
import * as THREE from "../../../arcade/node_modules/three/build/three.webgpu.js";
import { defineWorld } from "../../../arcade/engine/shooter/world/define-world.js";
import { PersonRig } from "../../../arcade/engine/shooter/characters/pedestrians.js";
import { resolveShot } from "../../../arcade/engine/shooter/combat/hit-resolution.js";
import { PlayerController } from "../../../arcade/engine/shooter/player/controllers.js";
import { createBikeFrame } from "../../../arcade/engine/shooter/characters/bike-frame.js";
import { defineVehicles } from "../../../arcade/engine/shooter/vehicles/define-vehicle.js";
import { BikeBoarding, CarBoarding } from "../../../arcade/engine/shooter/characters/car-boarding.js";

const car = { x: 0, y: 0, z: 10, heading: 0 };
const shoot = (origin: object, dir: object, colliders: object[] = []) => resolveShot(origin, dir, 100, colliders, [], [car]);
const ahead = { x: 0, y: 0, z: 1 };

describe("a round meeting a vehicle", () => {
    it("lands on the metal of the body and on the glass above it", () => {
        const body = shoot({ x: 0, y: 0.6, z: 0 }, ahead);
        expect(body).toMatchObject({ kind: "world", surface: "metal" });
        expect(body.distance).toBeCloseTo(10 - 2.25, 2);
        expect(body.normal.z).toBeCloseTo(-1);
        const glass = shoot({ x: 0, y: 1.2, z: 0 }, ahead);
        expect(glass).toMatchObject({ kind: "world", surface: "glass", hole: true });
        // Past the trunk, on the raked rear window
        expect(glass.distance).toBeGreaterThan(body.distance);
        expect(glass.normal.y).toBeGreaterThan(0.2);
    });

    it("turns with the car, and passes over, under and beside it", () => {
        const across = resolveShot({ x: -10, y: 0.6, z: 0 }, { x: 1, y: 0, z: 0 }, 100, [], [], [{ x: 0, z: 0, heading: Math.PI / 2 }]);
        expect(across.distance).toBeCloseTo(10 - 2.25, 2);
        expect(shoot({ x: 0, y: 1.8, z: 0 }, ahead).kind).toBe("none");
        expect(shoot({ x: 0, y: 0.1, z: 0 }, ahead).kind).toBe("none");
        expect(shoot({ x: 1.2, y: 0.6, z: 0 }, ahead).kind).toBe("none");
    });

    it("stops at whichever is nearer of the car and a wall", () => {
        const wall = { minX: -5, maxX: 5, minZ: 4, maxZ: 5, minY: 0, maxY: 3 };
        expect(shoot({ x: 0, y: 0.6, z: 0 }, ahead, [wall]).collider).toBe(wall);
    });
});

const HANDLING = { speed: 30, reverseSpeed: 10, acceleration: 5, rolling: 0.2, drag: 0.001, coast: 0.6, brake: 9 };

function body(type: string) {
    return {
        type, mesh: new THREE.Group(), position: new THREE.Vector3(), heading: 0, speed: 0, look: { body: "sedan", color: 1 },
        cameraTargetOffset: new THREE.Vector3(), chaseDistance: 6, chaseHeight: 2
    };
}

function fleetScene() {
    const vehicles = defineVehicles({
        car: { kind: "car", seats: 4, handling: HANDLING, spawnTags: [], create: () => body("car"), createParked: () => ({ mesh: new THREE.Group() }) }
    });
    const world = defineWorld({
        bounds: { minX: -100, maxX: 100, minZ: -100, maxZ: 100 }, groundHeight: () => 0, spawns: { person: { x: 5, z: 0 } }, vehicles
    });
    const controller = new PlayerController(new THREE.Scene(), [], world);
    controller.update(1 / 60, 0);
    return controller;
}

describe("the fleet", () => {
    it("lists what can be shot and what stands in the road", () => {
        const controller = fleetScene();
        controller.fleet.setSpots([{ mode: "car", x: 20, z: 0, heading: 0 }]);
        controller.fleet.update(1, controller.entities.person.position);
        controller.fleet.traffic = { nearest: () => null, around: () => [{ x: 30, z: 0, heading: 1 }] };
        expect(controller.fleet.targets(5, 0, 60).map((t) => t.x).sort((a, b) => a - b)).toEqual([0, 20, 30]);
        // Cars at the curb are the map's; only what the player left is stopped for
        expect(controller.fleet.roadblocks()).toEqual([{ x: 0, z: 0, heading: 0, halfL: 2.2, halfW: 0.9 }]);
        controller.activeMode = "car";
        expect(controller.fleet.roadblocks()).toEqual([]);
        expect(controller.fleet.targets(5, 0, 60).map((t) => t.x)).not.toContain(0);
    });
});

describe("boarding", () => {
    it("gets off a bicycle beside it, not thrown clear of its own frame", () => {
        const vehicles = defineVehicles({
            cyclist: { kind: "bike", seats: 1, handling: {}, spawnTags: [], create: () => body("cyclist") }
        });
        const world = defineWorld({
            bounds: { minX: -100, maxX: 100, minZ: -100, maxZ: 100 }, groundHeight: () => 0, spawns: { person: { x: 5, z: 0 } }, vehicles
        });
        const controller = new PlayerController(new THREE.Scene(), [], world);
        controller.activeMode = "cyclist";
        controller.entities.cyclist.position.set(0, 0, 0);
        controller.activeMode = "person";
        expect(controller.placeBeside("cyclist")).toMatchObject({ x: 0.85, door: [0.85, 0] });
    });

    it("opens a door hinged at its front edge, outward, and shuts it", () => {
        const entity = body("car");
        const scene = new CarBoarding(entity);
        const rig = { drive() {} };
        scene.start(true);
        const hinge = scene.door!.hinge;
        expect(scene.door!.group.parent).toBe(entity.mesh);
        expect(hinge.position.z).toBeCloseTo(0.5);
        scene.pose(rig, 0.45);
        expect(hinge.rotation.y).toBeLessThan(-1);
        scene.pose(rig, 0.6);
        expect(scene.active).toBe(false);
        expect(scene.door!.group.visible).toBe(false);
    });

    it("gets a rider from beside the bicycle onto it", () => {
        const leanPivot = new THREE.Group();
        const scene = new BikeBoarding({ leanPivot, pedalPhase: 0, bikeFrame: createBikeFrame() });
        const rig = new PersonRig({ seed: 1 });
        scene.start(true, 1);
        scene.pose(rig, 0.001);
        const beside = rig.headPosition.clone();
        scene.pose(rig, 2);
        expect(beside.x).toBeGreaterThan(0.3);
        expect(rig.headPosition.x).toBeCloseTo(0);
        expect(scene.active).toBe(false);
    });
});
