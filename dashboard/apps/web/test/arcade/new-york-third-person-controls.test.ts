// @vitest-environment jsdom
/**
 * Skyline Roam's keys and cameras driven through the real controller and camera:
 * handbrake, crouch, facing while aiming, and the vehicle camera against a wall.
 */

import "../../../arcade/game/new-york/engine/setup.js";
import * as THREE from "../../../arcade/node_modules/three/build/three.webgpu.js";
import { describe, expect, it, vi } from "vitest";

import { CameraSystem } from "../../../arcade/engine/shooter/camera/cameras.js";
import { ThirdPersonControllerManager } from "../../../arcade/game/new-york/engine/controllers.js";

vi.mock("../../../arcade/game/new-york/engine/landmarks.js", () => ({ bryantParkLawn: () => 0 }));
// The city's map data and models are built from files the page ships; none of it is needed here
vi.mock("../../../arcade/game/new-york/engine/city-config.js", () => ({
    ISLAND_BOUNDS: { minX: -5000, maxX: 5000, minZ: -5000, maxZ: 5000, sidewalkHeight: 0.15 },
    CENTRAL_PARK_BOUNDS: { minX: 0, maxX: 0, minZ: 0, maxZ: 0 },
    getIslandBoundsAtZ: null,
    isTypingInField: () => false,
    blockAt: () => null,
    streetZ: () => 0
}));
vi.mock("../../../arcade/game/new-york/engine/cars.js", () => ({}));
vi.mock("../../../arcade/game/new-york/engine/helicopter.js", () => ({}));
vi.mock("../../../arcade/engine/shooter/characters/pedestrians.js", () => ({}));
vi.mock("../../../arcade/game/new-york/engine/tsl-materials.js", () => ({
    cityUniforms: {},
    createContactShadowMaterial: () => ({})
}));

const proto = ThirdPersonControllerManager.prototype as unknown as Record<
    string,
    (...args: unknown[]) => unknown
>;

// The controller's input and movement without its models, which need a GPU
function controller(mode: string) {
    const c = Object.create(proto) as any;
    c.activeMode = mode;
    c.keys = {
        forward: false,
        backward: false,
        left: false,
        right: false,
        up: false,
        down: false,
        turbo: false,
        handbrake: false
    };
    c.entities = {
        person: {
            type: "person",
            position: new THREE.Vector3(),
            heading: 0,
            speed: 0,
            vx: 0,
            vz: 0,
            verticalVel: 0
        }
    };
    c.colliders = [];
    c.getGroundHeight = () => 0;
    c.resolveHorizontalCollision = () => {};
    c.bindKeyboard();
    return c;
}

const key = (type: "keydown" | "keyup", code: string, init: KeyboardEventInit = {}) =>
    window.dispatchEvent(new KeyboardEvent(type, { code, ...init }));

describe("on foot", () => {
    it("crouches on C and on Ctrl, and still walks while Ctrl is held", () => {
        const c = controller("person");
        key("keydown", "KeyC");
        key("keyup", "KeyC");
        expect(c.entities.person.crouching).toBe(true);
        key("keydown", "ControlLeft", { ctrlKey: true });
        key("keyup", "ControlLeft");
        expect(c.entities.person.crouching).toBe(false);
        key("keydown", "ControlLeft", { ctrlKey: true });
        key("keydown", "KeyW", { ctrlKey: true });
        expect(c.entities.person.crouching).toBe(true);
        for (let i = 0; i < 30; i++) c.updatePerson(1 / 60);
        expect(
            Math.hypot(c.entities.person.position.x, c.entities.person.position.z)
        ).toBeGreaterThan(0.2);
        key("keyup", "KeyW");
        key("keyup", "ControlLeft");
    });

    it("faces the view while aiming, even walking sideways", () => {
        const c = controller("person");
        c.viewYaw = 1;
        c.aiming = true;
        key("keydown", "KeyD");
        for (let i = 0; i < 30; i++) c.updatePerson(1 / 60);
        expect(c.entities.person.heading).toBeCloseTo(1, 2);
        key("keyup", "KeyD");
    });
});

describe("vehicles", () => {
    it("takes Space as the handbrake and E only as climb or signal", () => {
        const c = controller("car");
        key("keydown", "KeyE");
        expect(c.keys.handbrake).toBe(false);
        key("keydown", "Space");
        expect(c.keys.handbrake).toBe(true);
        key("keyup", "Space");
        expect(c.keys.handbrake).toBe(false);
    });

    it("pulls the chase camera in before a wall behind the vehicle", () => {
        const wall = { minX: -40, maxX: 40, minZ: -30, maxZ: -4, minY: 0, maxY: 20 };
        const entity = {
            type: "car",
            heading: 0,
            speed: 0,
            position: new THREE.Vector3(),
            cameraTargetOffset: new THREE.Vector3(0, 1, 0),
            chaseDistance: 6.9,
            chaseHeight: 2.1
        };
        const cameras = new CameraSystem(document.createElement("canvas"), {
            getActiveEntity: () => entity,
            nearColliders: () => [wall]
        });
        for (let i = 0; i < 10; i++) cameras.update(1 / 60, 0);
        expect(cameras.camera.position.z).toBeGreaterThan(-4);
        expect(cameras.camera.position.z).toBeLessThan(0);
    });
});
