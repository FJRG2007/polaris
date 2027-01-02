// @vitest-environment jsdom
/**
 * The shooter's models and effects, and the mouse look: every weapon has a
 * model, effects stay capped whatever is fired, and the pointer lock turns the
 * view in every follow camera and pauses only when the browser takes it away.
 */

import { NEW_YORK_THEME } from "../../../arcade/game/new-york/engine/theme.js";
import { wantedMode } from "../../../arcade/engine/shooter/modes/wanted.js";
import "../../../arcade/game/new-york/engine/setup.js";
import * as THREE from "../../../arcade/node_modules/three/build/three.webgpu.js";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createWeaponState } from "../../../arcade/engine/shooter/combat/weapons.js";
import { Shooter } from "../../../arcade/engine/shooter/combat/shooter.js";
import { CameraSystem } from "../../../arcade/engine/shooter/camera/cameras.js";
import * as models from "../../../arcade/engine/shooter/combat/weapon-models.js";
import * as effects from "../../../arcade/engine/shooter/combat/shot-effects.js";

// The cameras only borrow a lawn height from the landmarks, which load the city data
vi.mock("../../../arcade/game/new-york/engine/landmarks.js", () => ({ bryantParkLawn: () => 0 }));

const WEAPONS = NEW_YORK_THEME.weapons;

describe("weapon models", () => {
    it("builds one for every weapon, shared between holders", () => {
        for (const id of Object.keys(WEAPONS)) {
            const a = models.createWeaponModel(id);
            const b = models.createWeaponModel(id);
            expect(a.children.length).toBeGreaterThan(1);
            expect(a.children.length).toBeLessThanOrEqual(4);
            expect((a.children[0] as THREE.Mesh).geometry).toBe((b.children[0] as THREE.Mesh).geometry);
            expect(models.WEAPON_POINTS).toHaveProperty(id);
        }
    });
});

describe("shot effects", () => {
    it("never grows past its pools and clears itself", () => {
        const root = new THREE.Group();
        const fx = new effects.ShotEffects(root, "low");
        const children = root.children.length;
        for (let i = 0; i < 500; i++) {
            fx.tracer(new THREE.Vector3(), new THREE.Vector3(0, 0, 40));
            fx.impact({ x: 0, y: 1, z: 40 }, new THREE.Vector3(0, 0, -1), true);
            fx.muzzle(new THREE.Vector3(), new THREE.Quaternion(), 0.4);
        }
        expect(root.children.length).toBe(children);
        expect(fx.light).toBeNull();
        for (let i = 0; i < 100; i++) fx.update(0.05);
        expect(fx.tracers.every((t: { mesh: THREE.Mesh }) => !t.mesh.visible)).toBe(true);
        expect(fx.flashes.every((f: { group: THREE.Group }) => !f.group.visible)).toBe(true);
    });

    it("finds the face of a building a bullet hit", () => {
        const box = { minX: 0, maxX: 10, minZ: 0, maxZ: 10, minY: 0, maxY: 20 };
        const normal = effects.surfaceNormal(box, { x: 4, y: 3, z: 10 }, new THREE.Vector3());
        expect(normal.toArray()).toEqual([0, 0, 1]);
    });
});

describe("mouse look", () => {
    let locked: Element | null = null;

    function build(type: "person" | "car") {
        const canvas = document.createElement("canvas");
        document.body.appendChild(canvas);
        Object.defineProperty(document, "pointerLockElement", { configurable: true, get: () => locked });
        canvas.requestPointerLock = vi.fn(async () => {
            locked = canvas;
            document.dispatchEvent(new Event("pointerlockchange"));
        });
        document.exitPointerLock = vi.fn(() => {
            locked = null;
            document.dispatchEvent(new Event("pointerlockchange"));
        });
        window.matchMedia = vi.fn(() => ({ matches: true })) as never;
        const cameras = new CameraSystem(canvas, { getActiveEntity: () => ({ type, heading: 0 }) });
        cameras.onLockLost = vi.fn();
        vi.spyOn(document, "hasFocus").mockReturnValue(true);
        return cameras;
    }

    function move(x: number, y: number) {
        const event = new MouseEvent("mousemove");
        Object.defineProperties(event, { movementX: { value: x }, movementY: { value: y } });
        document.dispatchEvent(event);
    }

    afterEach(() => {
        locked = null;
        localStorage.clear();
    });

    it("turns the view on foot without a button held, inverted on request", () => {
        const cameras = build("person");
        cameras.requestLock();
        const { yaw, pitch } = cameras.personLook;
        move(100, 50);
        expect(cameras.personLook.yaw).toBeLessThan(yaw);
        expect(cameras.personLook.pitch).toBeLessThan(pitch);
        const low = cameras.personLook.pitch;
        cameras.setInvertY(true);
        move(0, 50);
        expect(cameras.personLook.pitch).toBeGreaterThan(low);
    });

    it("orbits a vehicle the same way", () => {
        const cameras = build("car");
        cameras.requestLock();
        move(100, 0);
        expect(cameras.orbitYawOffset).toBeLessThan(0);
    });

    it("reports a lock the browser took away, not one the game gave back", () => {
        const cameras = build("person");
        cameras.requestLock();
        cameras.releaseLock();
        expect(cameras.onLockLost).not.toHaveBeenCalled();
        cameras.requestLock();
        document.exitPointerLock();
        expect(cameras.onLockLost).toHaveBeenCalledTimes(1);
    });

    it("leaves the mouse alone while a menu owns it", () => {
        const cameras = build("person");
        cameras.lockAllowed = () => false;
        cameras.requestLock();
        expect(locked).toBeNull();
    });
});

describe("the shooter", () => {
    it("fires every weapon in both views, hitting walls and the street", () => {
        const camera = new THREE.PerspectiveCamera(52, 16 / 9, 0.1, 1000);
        camera.position.set(0, 1.66, 0);
        camera.lookAt(0, 0.5, 10);
        const entity = { position: new THREE.Vector3(), heading: 0, speed: 0 };
        const cameraSystem = {
            camera,
            activePresetId: "chase",
            personLook: { yaw: 0, pitch: 0 },
            isPersonView: () => true,
            getActivePreset: () => ({ category: "follow" }),
            needsLock: () => false
        };
        const shooter = new Shooter({
            theme: NEW_YORK_THEME,
            mode: wantedMode,
            scene: new THREE.Scene(),
            cameraSystem,
            controllerManager: { activeMode: "person", personHidden: false, getActiveEntity: () => entity },
            colliders: [{ minX: -5, maxX: 5, minZ: 30, maxZ: 40, minY: 0, maxY: 10 }],
            canvas: document.createElement("canvas"),
            damage: { value: 0 },
            soundOn: () => false,
            quality: "medium"
        });
        for (const view of ["chase", "pov"]) {
            cameraSystem.activePresetId = view;
            for (const id of Object.keys(WEAPONS)) {
                shooter.inventory[id] = createWeaponState(WEAPONS[id]);
                shooter.current = id;
                shooter.input.fire = false;
                shooter.update(0.5);
                const before = shooter.inventory[id].magazine;
                shooter.input.fire = true;
                shooter.update(0.02);
                expect(shooter.inventory[id].magazine).toBe(before - 1);
                expect(shooter.viewRoot.visible).toBe(view === "pov");
                expect(shooter.playerGun.visible).toBe(view === "chase");
                expect(shooter.effects.flashes.some((f: { group: { visible: boolean } }) => f.group.visible)).toBe(true);
            }
        }
    });
});

describe("the crews", () => {
    it("stand on the ground under them when they appear, as they walk, and where they fall", () => {
        // A park lawn east of x = 0, the road west of it
        const ground = (x: number) => (x > 0 ? 1.19 : 0);
        const entity = { position: new THREE.Vector3(), heading: 0, speed: 0 };
        const shooter = new Shooter({
            theme: NEW_YORK_THEME,
            mode: wantedMode,
            scene: new THREE.Scene(),
            cameraSystem: { camera: new THREE.PerspectiveCamera(), activePresetId: "chase" },
            controllerManager: { activeMode: "car", getActiveEntity: () => entity, getGroundHeight: ground },
            colliders: [],
            canvas: document.createElement("canvas"),
            damage: { value: 0 },
            soundOn: () => false,
            quality: "medium"
        });
        shooter.near = [];
        // The place is picked at random, and now and then there is none to be had.
        for (let i = 0; i < 200 && shooter.crew.length < 8; i++) shooter.spawnCrew({ x: 0, y: 0, z: 0 });
        expect(shooter.crew.length).toBe(8);
        const onGround = () => {
            for (const m of shooter.crew) {
                expect(m.y).toBe(ground(m.x));
                expect(m.group.position.y).toBe(ground(m.x));
            }
        };
        onGround();
        // Everybody crosses the park's edge
        for (const m of shooter.crew) m.x = -m.x;
        shooter.poseCrew(0.05, entity.position);
        onGround();
        const [fallen] = shooter.crew;
        fallen.alive = false;
        shooter.takedown(fallen);
        shooter.poseCrew(0.05, entity.position);
        onGround();
        expect(fallen.marker.visible).toBe(false);
    });
});

