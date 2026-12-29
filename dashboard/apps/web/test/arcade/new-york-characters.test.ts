/**
 * The city's people: the rig raises a weapon along the aim, sits down at a
 * car's wheel and falls back when taken down from the front, the aiming camera
 * comes in over the shoulder, and a raised weapon travels to the other players
 * without changing what a browser from before reads.
 */

import "../../../arcade/game/new-york/engine/setup.js";
import * as THREE from "../../../arcade/node_modules/three/build/three.webgpu.js";
import { describe, expect, it } from "vitest";

import { PERSON_BONES, PersonCrowd, PersonRig } from "../../../arcade/engine/shooter/characters/pedestrians.js";
import { WEAPON_POINTS } from "../../../arcade/engine/shooter/combat/weapon-models";
import { PERSON_CAMERA, personCameraPose } from "../../../arcade/engine/shooter/player/player-rules.js";
import { readActivityMessage, readFramePose, wireMessages } from "@/lib/chat/call-activity";

const flat = () => 0;

/** A bone's joint as written for the GPU: the translation plus the rotated bind joint. */
const boneHeight = (rig: InstanceType<typeof PersonRig>, bone: number) => {
    const at = bone * 8;
    const q = new THREE.Quaternion().fromArray(rig.pose, at);
    const moved = rig.bind[bone].clone().applyQuaternion(q).multiplyScalar(rig.s);
    return rig.pose[at + 5] + moved.y;
};

function standing(set: (rig: InstanceType<typeof PersonRig>) => void = () => {}) {
    const rig = new PersonRig({ seed: 1 });
    set(rig);
    rig.update(0.016, 0, 0, 0, flat);
    rig.update(0.016, 0, 0, 0, flat);
    return rig;
}

describe("the rig's hands", () => {
    it("hang with the weapon pointing down, and rise ahead of the body to aim", () => {
        const low = standing((rig) => (rig.weapon = "pistol"));
        const up = standing((rig) => {
            rig.weapon = "pistol";
            rig.aim = 1;
        });
        expect(up.gripPos.y).toBeGreaterThan(low.gripPos.y + 0.3);
        expect(up.gripPos.z).toBeGreaterThan(0.35);
        expect(low.gunPitch).toBeGreaterThan(0.6);
        expect(up.gunPitch).toBeCloseTo(0);
    });

    it("point a weapon where the aim does", () => {
        const rig = standing((r) => {
            r.weapon = "pistol";
            r.aim = 1;
            r.aimPitch = 0.4;
        });
        const gun = new THREE.Group();
        rig.hold(gun);
        const ahead = new THREE.Vector3(0, 0, 1).applyEuler(gun.rotation);
        expect(ahead.y).toBeCloseTo(Math.sin(0.4), 2);
        gun.updateMatrixWorld(true);
        // the model's grip, not its origin, is what sits in the palm
        expect(gun.localToWorld(new THREE.Vector3().fromArray(WEAPON_POINTS.pistol.grip)).distanceTo(rig.gripPos)).toBeLessThan(1e-6);
    });
});

describe("getting hurt", () => {
    it("goes over backwards when shot from the front", () => {
        const rig = standing();
        rig.hit(Math.PI);
        expect(rig.hitSide).toBe(1);
        rig.fallBack = true;
        rig.update(0.016, 0, 0, 0, flat, null, 0, true, 0.9);
        expect(boneHeight(rig, PERSON_BONES.HEAD)).toBeLessThan(0.3);
        const q = new THREE.Quaternion().fromArray(rig.pose, PERSON_BONES.CHEST * 8);
        expect(new THREE.Vector3(0, 1, 0).applyQuaternion(q).z).toBeLessThan(-0.9);
    });
});

describe("at the wheel", () => {
    it("stands beside the door and sits down inside the car", () => {
        const car = new THREE.Group();
        const rig = new PersonRig({ seed: 2 });
        rig.drive(car, 0);
        const outside = boneHeight(rig, PERSON_BONES.PELVIS);
        rig.drive(car, 1);
        expect(boneHeight(rig, PERSON_BONES.PELVIS)).toBeLessThan(outside - 0.25);
        expect(rig.placed).toBe(false);
    });
});

describe("the outline", () => {
    it("follows its crowd, and is only drawn where asked for", () => {
        expect(new PersonCrowd(2).meshes).toHaveLength(2);
        const crowd = new PersonCrowd(2, { farDistance: Infinity, outline: true });
        const [body, line] = crowd.meshes;
        crowd.begin();
        crowd.add(standing(), 0);
        crowd.end();
        expect(line.geometry).toBe(body.geometry);
        expect(line.count).toBe(1);
        expect(line.visible).toBe(true);
    });
});

describe("the aiming camera", () => {
    it("comes closer and further over the shoulder", () => {
        const feet = { x: 0, y: 0, z: 0 };
        const look = { yaw: 0, pitch: 0 };
        const hip = personCameraPose(feet, look, "third", 1);
        const aimed = personCameraPose(feet, look, "third", 1, 1);
        expect(hip.reach).toBe(PERSON_CAMERA.shoulder);
        expect(aimed.reach).toBe(PERSON_CAMERA.aimShoulder);
        expect(aimed.arm).toBeLessThan(hip.arm);
    });
});

describe("a raised weapon in a call", () => {
    const state = { x: 1, y: 0, z: 2, heading: 0, mode: "person" };

    it("goes in a message of its own, once more when lowered", () => {
        const raised = wireMessages("new-york", readFramePose({ ...state, aim: true })!, false);
        expect(raised.aiming).toBe(true);
        expect(raised.messages.map((m) => m.kind)).toEqual(["pose", "aim"]);
        expect(raised.messages[0]).not.toHaveProperty("pose.aim");
        for (const message of raised.messages) expect(readActivityMessage(message)).not.toBeNull();

        const lowered = wireMessages("new-york", readFramePose(state)!, false, true);
        expect(lowered.messages[1]).toEqual({ kind: "aim", game: "new-york", aiming: false });
        expect(wireMessages("new-york", readFramePose(state)!, false).messages).toHaveLength(1);
    });
});
