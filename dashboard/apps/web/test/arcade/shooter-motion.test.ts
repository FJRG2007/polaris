/**
 * How the shooter's people move: the weapon stays in the hands through every
 * gait, planted feet do not slide, the jump goes through its phases and lands
 * without a pop, and a strafe or a backpedal steps the way it goes.
 */

import "../../../arcade/game/new-york/engine/setup";
import * as THREE from "../../../arcade/node_modules/three/build/three.webgpu";
import { describe, expect, it } from "vitest";

import { jumpPhase, reloadHand } from "../../../arcade/engine/shooter/characters/animation";
import { PERSON_BONES, PersonRig } from "../../../arcade/engine/shooter/characters/pedestrians";
import { WEAPON_POINTS, createWeaponModel } from "../../../arcade/engine/shooter/combat/weapon-models";

type Rig = InstanceType<typeof PersonRig>;
type Weapon = keyof typeof WEAPON_POINTS;

const DT = 1 / 60;
const flat = () => 0;

/** Where a bind-pose point carried by `bone` is in the pose written for the GPU. */
function posed(rig: Rig, bone: number, bind: THREE.Vector3) {
    const at = bone * 8;
    return bind
        .clone()
        .applyQuaternion(new THREE.Quaternion().fromArray(rig.pose, at))
        .multiplyScalar(rig.s)
        .add(new THREE.Vector3().fromArray(rig.pose, at + 4));
}

/** The palm, on the forearm: 7 cm past the wrist along the arm's bind direction. */
function palm(rig: Rig, side: "L" | "R") {
    const bone = side === "L" ? PERSON_BONES.FOREARM_L : PERSON_BONES.FOREARM_R;
    const out = side === "L" ? 1 : -1;
    const along = new THREE.Vector3(out * Math.sin(0.14), -Math.cos(0.14), 0).multiplyScalar(0.325);
    return posed(rig, bone, rig.bind[bone].clone().add(along));
}

const ankle = (rig: Rig, foot: 0 | 1) => {
    const bone = foot === 0 ? PERSON_BONES.FOOT_L : PERSON_BONES.FOOT_R;
    return posed(rig, bone, rig.bind[bone]);
};

/** Distance from each palm to where it holds the weapon. */
function gaps(rig: Rig, weapon: Weapon) {
    const gun = createWeaponModel(weapon);
    rig.hold(gun);
    gun.updateMatrixWorld(true);
    const on = (point: number[]) => gun.localToWorld(new THREE.Vector3().fromArray(point));
    return {
        right: palm(rig, "R").distanceTo(on(WEAPON_POINTS[weapon].grip)),
        left: palm(rig, "L").distanceTo(on(WEAPON_POINTS[weapon].support))
    };
}

interface Walk {
    speed: number;
    /** Where it goes relative to where it faces, radians. */
    angle?: number;
    frames?: number;
    set?: (rig: Rig) => void;
    each?: (rig: Rig, frame: number) => void;
}

function walk({ speed, angle = 0, frames = 180, set, each }: Walk) {
    const rig = new PersonRig({ seed: 1 });
    set?.(rig);
    let x = 0;
    let z = 0;
    for (let frame = 0; frame < frames; frame++) {
        x += Math.sin(angle) * speed * DT;
        z += Math.cos(angle) * speed * DT;
        rig.update(DT, x, z, 0, flat);
        each?.(rig, frame);
    }
    return rig;
}

const armed = (weapon: Weapon, aim = 0) => (rig: Rig) => {
    rig.weapon = weapon;
    rig.longGun = weapon !== "pistol";
    rig.aim = aim;
};

describe("a weapon in the hands", () => {
    for (const weapon of ["rifle", "smg", "shotgun"] as const) {
        for (const aim of [0, 1]) {
            it(`keeps both palms on the ${weapon}, ${aim ? "aiming" : "carried"}, from standing to sprinting`, () => {
                for (const speed of [0, 1.5, 5.8, 8.2]) {
                    let worst = 0;
                    walk({
                        speed, set: armed(weapon, aim), each: (rig, frame) => {
                            if (frame < 30) return;
                            const { right, left } = gaps(rig, weapon);
                            worst = Math.max(worst, right, left);
                        }
                    });
                    expect(worst, `at ${speed} m/s`).toBeLessThan(0.03);
                }
            });
        }
    }

    it("keeps the pistol in the right palm, the left one joining it to aim", () => {
        walk({ speed: 5.8, set: armed("pistol"), each: (rig) => expect(gaps(rig, "pistol").right).toBeLessThan(0.02) });
        const aiming = gaps(walk({ speed: 1.5, set: armed("pistol", 1) }), "pistol");
        expect(aiming.left).toBeLessThan(0.03);
    });

    it("stays in them crouched, in the air and aiming up and down", () => {
        for (const pitch of [-0.9, 0.9]) {
            const rig = walk({ speed: 0, set: (r) => { armed("rifle", 1)(r); r.aimPitch = pitch; r.crouch = 1; } });
            expect(gaps(rig, "rifle").right).toBeLessThan(0.03);
        }
        const rig = walk({ speed: 4, set: armed("rifle") });
        for (let k = 1; k <= 30; k++) {
            rig.update(DT, 0, rig.z + 4 * DT, 0, flat, null, 0.03 * k);
            expect(gaps(rig, "rifle").right).toBeLessThan(0.03);
        }
    });

    it("sends the left hand to the magazine to reload, and back", () => {
        const rig = walk({ speed: 0, set: armed("rifle") });
        const gun = createWeaponModel("rifle");
        const toMagazine = (share: number) => {
            rig.reload = share;
            rig.update(DT, 0, 0, 0, flat);
            rig.hold(gun);
            gun.updateMatrixWorld(true);
            return palm(rig, "L").distanceTo(gun.localToWorld(new THREE.Vector3().fromArray(WEAPON_POINTS.rifle.magazine)));
        };
        expect(toMagazine(0.21)).toBeLessThan(0.03);
        expect(toMagazine(0.48)).toBeGreaterThan(0.12);
        expect(toMagazine(1)).toBeGreaterThan(0.12);
        expect(reloadHand(0)).toEqual({ magazine: 0, belt: 0 });
        expect(reloadHand(1)).toEqual({ magazine: 0, belt: 0 });
    });

    it("is carried low across the chest, and raised to the shoulder to aim", () => {
        const low = walk({ speed: 0, set: armed("rifle") });
        const up = walk({ speed: 0, set: armed("rifle", 1) });
        expect(up.gripPos.y).toBeGreaterThan(low.gripPos.y + 0.15);
        expect(low.gunPitch).toBeGreaterThan(0.25);
        expect(low.gunYaw).toBeGreaterThan(0.5);
        expect(up.gunPitch).toBeCloseTo(0);
    });
});

describe("the gait", () => {
    for (const speed of [1.4, 5.8, 8.2]) {
        it(`plants its feet without sliding at ${speed} m/s`, () => {
            const last = [new THREE.Vector3(), new THREE.Vector3()];
            const slides: number[] = [];
            walk({
                speed, frames: 300, each: (rig, frame) => {
                    for (const i of [0, 1] as const) {
                        const foot = rig.feet[i];
                        const at = ankle(rig, i);
                        // flat on the sole, between the heel rolling down and coming up
                        if (frame > 90 && !foot.swing && Math.abs(foot.pitch) < 0.02) slides.push(Math.hypot(at.x - last[i].x, at.z - last[i].z) / DT);
                        last[i].copy(at);
                    }
                }
            });
            slides.sort((a, b) => a - b);
            expect(slides.length).toBeGreaterThan(5);
            expect(slides[Math.floor(slides.length * 0.75)]).toBeLessThan(speed * 0.12);
        });
    }

    it("swings free arms against the legs, further running than walking", () => {
        const swing = (speed: number) => {
            let ahead = -Infinity;
            let behind = Infinity;
            let together = 0;
            walk({
                speed, each: (rig, frame) => {
                    if (frame < 60) return;
                    const hand = palm(rig, "L").z - rig.z;
                    ahead = Math.max(ahead, hand);
                    behind = Math.min(behind, hand);
                    together += hand * (ankle(rig, 0).z - ankle(rig, 1).z);
                }
            });
            return { range: ahead - behind, together };
        };
        const walking = swing(1.5);
        const running = swing(5.8);
        expect(walking.together).toBeLessThan(0);
        expect(running.together).toBeLessThan(0);
        expect(running.range).toBeGreaterThan(walking.range + 0.1);
    });

    it("leans into a sprint", () => {
        const headAhead = (speed: number) => {
            const rig = walk({ speed });
            return posed(rig, PERSON_BONES.HEAD, rig.bind[PERSON_BONES.HEAD]).z - rig.z;
        };
        expect(headAhead(8.2)).toBeGreaterThan(headAhead(1.5) + 0.08);
    });

    for (const [name, angle] of [["strafes left", Math.PI / 2], ["strafes right", -Math.PI / 2], ["backpedals", Math.PI]] as const) {
        it(`${name} facing ahead, without its feet crossing`, () => {
            let crossed = 0;
            let frames = 0;
            let lowest = Infinity;
            const standing = walk({ speed: 0 }).pelvisY;
            walk({ speed: 5.8, angle, frames: 240, set: armed("rifle", 1), each: (r) => (lowest = Math.min(lowest, r.pelvisY)) });
            // running sideways never drops it to its knees
            expect(lowest).toBeGreaterThan(standing - 0.25);
            const rig = walk({
                speed: 3, angle, frames: 240, each: (r, frame) => {
                    if (frame < 90) return;
                    frames++;
                    if (ankle(r, 0).x - ankle(r, 1).x < -0.03) crossed++;
                }
            });
            expect(rig.yaw).toBeCloseTo(0);
            expect(crossed / frames).toBeLessThan(0.1);
        });
    }

    it("steps round when turned on the spot", () => {
        const rig = walk({ speed: 0 });
        let lifted = false;
        for (let frame = 0; frame < 60; frame++) {
            rig.update(DT, 0, 0, Math.PI / 2, flat);
            lifted ||= rig.feet.some((foot: { swing: boolean }) => foot.swing);
        }
        expect(lifted).toBe(true);
        expect(rig.yaw).toBeCloseTo(Math.PI / 2, 1);
    });

    it("stands crouched with one foot ahead of the other and the hips down", () => {
        const up = walk({ speed: 0 });
        const down = walk({ speed: 0, set: (rig) => (rig.crouch = 1) });
        expect(down.pelvisY).toBeLessThan(up.pelvisY - 0.3);
        expect(Math.abs(ankle(down, 0).z - ankle(down, 1).z)).toBeGreaterThan(0.2);
    });
});

describe("the jump", () => {
    it("is named from whether it is on the ground and how fast it rises or falls", () => {
        expect(jumpPhase({ grounded: true, vy: 0 })).toBe("ground");
        expect(jumpPhase({ grounded: false, vy: 5, airTime: 0.05 })).toBe("takeoff");
        expect(jumpPhase({ grounded: false, vy: 3, airTime: 0.2 })).toBe("rise");
        expect(jumpPhase({ grounded: false, vy: -2, airTime: 0.4 })).toBe("fall");
        expect(jumpPhase({ grounded: false, vy: -10, airTime: 1 })).toBe("longFall");
        expect(jumpPhase({ grounded: true, vy: 0, sinceLanding: 0.1 })).toBe("land");
    });

    for (const speed of [0, 6]) {
        it(`${speed ? "keeps the stride running" : "goes up"} with the legs apart, squashes on landing and does not pop`, () => {
            const rig = walk({ speed, set: armed("rifle") });
            const seen = new Set<string>();
            let z = rig.z;
            let air = 0;
            let vy = 5.2;
            let apart = 0;
            let jolt = 0;
            let before = [ankle(rig, 0), ankle(rig, 1)];
            const step = () => {
                z += speed * DT;
                rig.update(DT, 0, z, 0, flat, null, air);
                seen.add(rig.phaseName);
                const now = [ankle(rig, 0), ankle(rig, 1)];
                for (const i of [0, 1]) { const j = now[i].distanceTo(before[i]) - speed * DT; if (j > 0.25) console.log("JOLT", i, rig.phaseName, rig.sinceLanding, j.toFixed(2), before[i].toArray().map((v) => v.toFixed(2)), now[i].toArray().map((v) => v.toFixed(2))); jolt = Math.max(jolt, j); }
                before = now;
            };
            while (vy > 0 || air > 0) {
                vy -= 14.5 * DT;
                air = Math.max(0, air + vy * DT);
                step();
                if (air > 0.3) apart = Math.max(apart, Math.abs(before[0].z - before[1].z) + Math.abs(before[0].y - before[1].y));
            }
            const lowest = [];
            for (let k = 0; k < 40; k++) {
                step();
                lowest.push(rig.pelvisY);
            }
            expect([...seen]).toEqual(expect.arrayContaining(["takeoff", "rise", "fall", "land", "ground"]));
            expect(apart).toBeGreaterThan(speed ? 0.5 : 0.25);
            expect(Math.min(...lowest)).toBeLessThan(lowest.at(-1)! - 0.05);
            // no foot teleports from one frame to the next
            expect(jolt).toBeLessThan(0.3);
        });
    }

    it("flails in a long fall", () => {
        const rig = walk({ speed: 0 });
        let air = 30;
        let vy = 0;
        for (let k = 0; k < 90; k++) {
            vy -= 14.5 * DT;
            air += vy * DT;
            rig.update(DT, 0, 0, 0, flat, null, air);
        }
        expect(rig.phaseName).toBe("longFall");
        expect(palm(rig, "L").x - palm(rig, "R").x).toBeGreaterThan(1);
    });
});
