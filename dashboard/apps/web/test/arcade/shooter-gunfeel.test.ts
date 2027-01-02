// @vitest-environment jsdom
// Gunfire in the shooter engine: how it sounds (through a recording AudioContext), what it shows and the path a shot
// from somebody else takes. The audio itself is only checked as data; nothing here can hear it.
import { startArena } from "../../../arcade/game/test-arena/main.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as weapons from "../../../arcade/engine/shooter/combat/weapons.js";
import { NEW_YORK_THEME } from "../../../arcade/game/new-york/engine/theme.js";
import { bearing } from "../../../arcade/engine/shooter/combat/combat-feedback.js";
import { surfaceStyle } from "../../../arcade/engine/shooter/combat/shot-effects.js";
import { gunSample, cueSample, RECIPES } from "../../../arcade/engine/shooter/audio/weapon-samples.js";
import { closestApproach, distanceMix, occluded } from "../../../arcade/engine/shooter/audio/weapon-audio.js";

const RATE = 8000;

HTMLCanvasElement.prototype.getContext = (() => ({
    createRadialGradient: () => ({ addColorStop() {} }),
    fillRect() {},
    set fillStyle(_value: unknown) {}
})) as never;

type Source = { buffer: { length: number } | null; into: unknown; at: number };
const played: Source[] = [];
let panners: { positionX: { value: number } }[] = [];

class FakeContext {
    currentTime = 0;
    sampleRate = RATE;
    state = "running";
    destination = {};
    listener = {
        positionX: { value: 0 }, positionY: { value: 0 }, positionZ: { value: 0 },
        forwardX: { value: 0 }, forwardY: { value: 0 }, forwardZ: { value: 0 },
        upX: { value: 0 }, upY: { value: 0 }, upZ: { value: 0 }
    };
    node(extra: object = {}) {
        return { connect: (to: unknown) => to, gain: { value: 1 }, ...extra };
    }
    createGain() { return this.node(); }
    createBiquadFilter() { return this.node({ frequency: { value: 0 }, Q: { value: 0 } }); }
    createDynamicsCompressor() {
        const p = () => ({ value: 0 });
        return this.node({ threshold: p(), knee: p(), ratio: p(), attack: p(), release: p() });
    }
    createPanner() {
        const panner = this.node({ positionX: { value: 0 }, positionY: { value: 0 }, positionZ: { value: 0 } });
        panners.push(panner as never);
        return panner;
    }
    createBuffer(_channels: number, length: number) {
        const data = new Float32Array(length);
        return { length, getChannelData: () => data };
    }
    createBufferSource() {
        const source = {
            buffer: null, into: null as unknown, playbackRate: { value: 1 },
            connect(to: unknown) { this.into = to; return to; },
            start(at: number) { played.push({ buffer: this.buffer, into: this.into, at }); },
            stop() {}
        };
        return source;
    }
    resume() { return Promise.resolve(); }
}

beforeEach(() => {
    played.length = 0;
    panners = [];
    vi.stubGlobal("AudioContext", FakeContext);
});

afterEach(() => {
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
    localStorage.clear();
});

function arena() {
    const canvas = document.createElement("canvas");
    document.body.appendChild(canvas);
    const game = startArena({ canvas });
    for (let frame = 0; frame < 5; frame++) game.update(1 / 60, frame / 60);
    return game;
}

const energy = (data: Float32Array) => data.reduce((sum, v) => sum + v * v, 0);
const crossings = (data: Float32Array) => data.reduce((n, v, i) => n + (i && v * data[i - 1]! < 0 ? 1 : 0), 0) / data.length;

describe("gun sounds", () => {
    it("gives every class its own report, in three layers, within range", () => {
        const seen = new Set<string>();
        for (const kind of Object.keys(RECIPES)) {
            for (const layer of ["own", "near", "far"]) {
                const data = gunSample(kind, layer, RATE, 1800);
                expect(data.every((v) => Number.isFinite(v) && Math.abs(v) <= 1), `${kind} ${layer}`).toBe(true);
                expect(energy(data)).toBeGreaterThan(1);
                expect(data.at(-1)).toBeCloseTo(0, 3);
                seen.add(`${data.length}:${energy(data).toFixed(3)}`);
            }
        }
        expect(seen.size).toBe(Object.keys(RECIPES).length * 3);
        // A shotgun rings far longer than an SMG
        expect(gunSample("shotgun", "near", RATE, 1200).length).toBeGreaterThan(gunSample("smg", "near", RATE, 2400).length * 3);
    });

    it("makes a distant shot duller than a near one", () => {
        expect(crossings(gunSample("rifle", "far", RATE, 1200))).toBeLessThan(crossings(gunSample("rifle", "near", RATE, 1200)) / 2);
    });

    it("builds the cues", () => {
        for (const name of ["hit", "head", "kill", "hurt", "empty", "magOut", "magIn", "whizz", "snap", "thud", "ping", "soft", "splash"]) {
            const data = cueSample(name, RATE);
            expect(data.every(Number.isFinite), name).toBe(true);
            expect(energy(data), name).toBeGreaterThan(0.01);
        }
    });

    it("moves from crack to boom, dulls and delays with distance, and muffles what is behind a wall", () => {
        const close = distanceMix(3), away = distanceMix(120);
        expect(close.near).toBeGreaterThan(close.far);
        expect(away.far).toBeGreaterThan(away.near);
        expect(away.cutoff).toBeLessThan(close.cutoff / 3);
        expect(away.delay).toBeCloseTo(120 / 343);
        expect(distanceMix(30, true).cutoff).toBeLessThan(1200);
        const wall = [{ minX: -5, maxX: 5, minY: 0, maxY: 3, minZ: 4, maxZ: 5 }];
        const ear = { x: 0, y: 1.6, z: 0 };
        expect(occluded(ear, { x: 0, y: 1.6, z: 10 }, wall)).toBe(true);
        expect(occluded(ear, { x: 20, y: 1.6, z: 0 }, wall)).toBe(false);
    });

    it("finds where a round passes nearest the head", () => {
        const out = { x: 0, y: 0, z: 0, along: 0, distance: 0 };
        closestApproach({ x: 1, y: 0, z: -10 }, { x: 1, y: 0, z: 10 }, { x: 0, y: 0, z: 0 }, out);
        expect(out).toMatchObject({ x: 1, z: 0, along: 10, distance: 1 });
    });
});

describe("shots in the engine", () => {
    it("plays yours flat and somebody else's from where it was fired", () => {
        const game = arena();
        const shooter = game.shooter;
        shooter.sfx.report("smg", { x: 0, y: 1.5, z: 9 }, true);
        expect(played.at(-1)!.into).toBe(shooter.sfx.own);
        expect(played.at(-1)!.at).toBe(0);
        expect(shooter.remoteShot({ weapon: "blaster", from: { x: 30, y: 1.5, z: 10 }, to: { x: -30, y: 1.5, z: 10.5 } })).toBe(true);
        const report = panners.find((p) => p.positionX.value === 30);
        expect(report).toBeDefined();
        const spatial = played.filter((s) => s.into !== shooter.sfx.own && s.into !== shooter.sfx.ui);
        // Near and far layers late by the distance, then the whizz of the round going past
        expect(spatial.length).toBeGreaterThanOrEqual(3);
        expect(spatial[0]!.at).toBeGreaterThan(0.05);
        expect(shooter.sfx.buffers.has("whizz")).toBe(true);
    });

    it("drops a malformed shot from the network", () => {
        const { shooter } = arena();
        const at = { x: 1, y: 1, z: 1 };
        expect(shooter.remoteShot()).toBe(false);
        expect(shooter.remoteShot({ weapon: "toString", from: at, to: { x: 2, y: 1, z: 1 } })).toBe(false);
        expect(shooter.remoteShot({ weapon: "blaster", from: { x: Number.NaN, y: 0, z: 0 }, to: at })).toBe(false);
        expect(shooter.remoteShot({ weapon: "blaster", from: at, to: at })).toBe(false);
        expect(shooter.remoteShot({ weapon: "blaster", from: { x: -1e308, y: 0, z: 0 }, to: { x: 1e308, y: 0, z: 0 } })).toBe(false);
        expect(played).toHaveLength(0);
    });

    it("fires with its flash, case and marker, hands the round over, and grows nothing however long it fires", () => {
        const game = arena();
        const shooter = game.shooter;
        const sent = vi.fn();
        shooter.onShot = sent;
        const children = shooter.root.children.length;
        shooter.input.fire = true;
        for (let frame = 0; frame < 240; frame++) game.update(1 / 60, 1 + frame / 60);
        shooter.input.fire = false;
        expect(sent.mock.calls.length).toBeGreaterThan(20);
        expect(sent.mock.calls[0]![0]).toMatchObject({ weapon: "blaster", from: { x: expect.any(Number) } });
        expect(shooter.effects.shellState.some((s: { life: number }) => s.life > 0)).toBe(true);
        expect(shooter.root.children.length).toBeLessThanOrEqual(children + shooter.crew.length * 2 + shooter.pickups.length);
        expect(panners).toHaveLength(16);
        // One buffer per class, layer and variant at most, whatever was fired
        expect(shooter.sfx.buffers.size).toBeLessThan(20);
    });

    it("says nothing when the game is muted", () => {
        const canvas = document.createElement("canvas");
        document.body.appendChild(canvas);
        const { shooter } = startArena({ canvas });
        shooter.sfx.soundOn = () => false;
        shooter.remoteShot({ weapon: "blaster", from: { x: 5, y: 1, z: 5 }, to: { x: 0, y: 1, z: 5 } });
        expect(played).toHaveLength(0);
    });

    it("points at whoever hurts you", () => {
        const game = arena();
        game.shooter.hurtPlayer(5, { x: 10, z: 10 });
        game.update(1 / 60, 2);
        const shown = [...document.querySelectorAll<HTMLElement>("[data-damage]")].filter((el) => el.style.opacity !== "0");
        expect(shown).toHaveLength(1);
        expect(shown[0]!.style.transform).toMatch(/^rotate\(-?\d/);
        const north = { x: 0, z: -1 }, me = { x: 0, z: 0 };
        expect(bearing(north, me, { x: 0, z: -5 })).toBeCloseTo(0);
        expect(bearing(north, me, { x: 5, z: 0 })).toBeCloseTo(Math.PI / 2);
        expect(bearing(north, me, { x: -5, z: 0 })).toBeCloseTo(-Math.PI / 2);
    });
});

describe("recoil and surfaces", () => {
    const { rifle } = NEW_YORK_THEME.weapons;

    it("climbs in the class's pattern while held and starts over after a pause", () => {
        const state = weapons.createWeaponState(rifle);
        const kick = (at: number) => {
            weapons.pullTrigger(state, at, { down: true, random: () => 0.5 })!;
            return state.burst;
        };
        expect([kick(0), kick(0.12), kick(0.24)]).toEqual([0, 1, 2]);
        expect(kick(2)).toBe(0);
        expect(weapons.RECOIL_PATTERNS.rifle[0]![0]).toBe(1);
    });

    it("answers each surface in its own way", () => {
        expect(surfaceStyle("metal").sound).toBe("ping");
        expect(surfaceStyle("sand")).toBe(surfaceStyle("grass"));
        expect(surfaceStyle("body").hole).toBe(false);
        expect(surfaceStyle("anything")).toBe(surfaceStyle("concrete"));
    });
});

describe("the first shot", () => {
    it("finds its samples computed ahead, one every few frames", () => {
        const { shooter } = arena();
        for (let frame = 0; frame < 200; frame++) shooter.sfx.warm();
        expect(shooter.sfx.cold).toHaveLength(0);
        expect(shooter.sfx.samples.size).toBe(36);
        shooter.sfx.report("rifle", { x: 0, y: 1, z: 0 }, true);
        expect(shooter.sfx.samples.size).toBe(35);
    });
});
