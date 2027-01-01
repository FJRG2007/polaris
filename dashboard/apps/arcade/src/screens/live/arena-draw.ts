/**
 * The tide pool on a canvas. It holds what the frames add and remove, glides
 * everything from the last frame to the newest, and moves the reader's own
 * creature a little ahead of the server so it answers at once. What is drawn
 * eases toward where things are rather than jumping there, so a frame that comes
 * late or early never shows as a stop or a jolt, and the camera rides the
 * reader's creature, which stays in the middle of the screen where the mouse
 * steers from.
 */

import { POOL_COLORS } from "./colors";
import { TICK_MS } from "../../lib/live/types";
import { speedOf } from "../../lib/live/arena/sim";
import { ENTITY, type ArenaFrame, type Named } from "../../lib/live/arena/view";

interface Entity {
    x: number;
    y: number;
    r: number;
    fromX: number;
    fromY: number;
    fromR: number;
    /** Where it was drawn last. */
    shownX: number;
    shownY: number;
    shownR: number;
    readonly kind: number;
    readonly ref: number;
}

export interface ArenaScene {
    readonly entities: Map<number, Entity>;
    readonly names: Map<number, Named>;
    readonly moved: Set<number>;
    size: number;
    me: number;
    cam: readonly [number, number, number];
    fromCam: readonly [number, number, number];
    at: number;
    /** The camera and the lead as drawn last, and when. */
    shown: [number, number, number] | null;
    lead: [number, number];
    drawnAt: number;
}

export const newScene = (): ArenaScene => ({
    entities: new Map(),
    names: new Map(),
    moved: new Set(),
    size: 1,
    me: 0,
    cam: [0, 0, 500],
    fromCam: [0, 0, 500],
    at: 0,
    shown: null,
    lead: [0, 0],
    drawnAt: 0
});

export function takeFrame(scene: ArenaScene, frame: ArenaFrame, now: number): void {
    if (frame.full) {
        scene.entities.clear();
        scene.names.clear();
        scene.moved.clear();
        scene.cam = frame.cam;
        scene.shown = null;
    }
    // What moved last time and not now has arrived
    for (const id of scene.moved) {
        const each = scene.entities.get(id);
        if (each) [each.fromX, each.fromY, each.fromR] = [each.x, each.y, each.r];
    }
    scene.moved.clear();
    for (const id of frame.gone) scene.entities.delete(id);
    for (const [id, x, y, r, kind, ref] of frame.add as unknown as number[][]) {
        const held = scene.entities.get(id!);
        if (held) {
            [held.fromX, held.fromY, held.fromR] = [held.x, held.y, held.r];
            [held.x, held.y, held.r] = [x!, y!, r!];
            scene.moved.add(id!);
        } else if (kind !== undefined)
            scene.entities.set(id!, {
                x: x!,
                y: y!,
                r: r!,
                fromX: x!,
                fromY: y!,
                fromR: r!,
                shownX: x!,
                shownY: y!,
                shownR: r!,
                kind,
                ref: ref!
            });
    }
    for (const named of frame.who) scene.names.set(named[0], named);
    scene.size = frame.size;
    scene.me = frame.me;
    scene.fromCam = scene.cam;
    scene.cam = frame.cam;
    scene.at = now;
}

const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** How long the drawing takes to catch up with a change, and the lead with a turn. */
const EASE_MS = 45;
const LEAD_EASE_MS = 140;
/** How far past the newest frame motion carries on while the next one is late. */
const CARRY = 1.6;

export function drawArena(
    context: CanvasRenderingContext2D,
    scene: ArenaScene,
    width: number,
    height: number,
    now: number,
    steer: { x: number; y: number },
    still: boolean
): void {
    // A late frame carries the motion on a little instead of stopping it
    const t = Math.min(CARRY, (now - scene.at) / TICK_MS);
    const step = scene.drawnAt ? Math.min(100, Math.max(0, now - scene.drawnAt)) : 0;
    scene.drawnAt = now;
    const ease = still ? 1 : 1 - Math.exp(-step / EASE_MS);
    const turn = still ? 1 : 1 - Math.exp(-step / LEAD_EASE_MS);
    const me = [...scene.entities.values()].find(
        (each) => each.kind === ENTITY.cell && each.ref === scene.me
    );
    const reach = me ? (speedOf((me.r / 4) ** 2) * TICK_MS) / 1000 : 0;
    scene.lead[0] += (steer.x * reach - scene.lead[0]) * turn;
    scene.lead[1] += (steer.y * reach - scene.lead[1]) * turn;
    const aimed: [number, number, number] = [
        mix(scene.fromCam[0], scene.cam[0], t) + (me ? scene.lead[0] : 0),
        mix(scene.fromCam[1], scene.cam[1], t) + (me ? scene.lead[1] : 0),
        mix(scene.fromCam[2], scene.cam[2], Math.min(1, t))
    ];
    const shown = scene.shown ?? aimed;
    for (let axis = 0; axis < 3; axis++) shown[axis] += (aimed[axis]! - shown[axis]!) * ease;
    scene.shown = shown;
    const [camX, camY, half] = shown;
    // The longer side of the screen shows what the server sends
    const scale = Math.max(width, height) / (half * 2);
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.fillStyle = POOL_COLORS.deep;
    context.fillRect(0, 0, width, height);
    context.setTransform(scale, 0, 0, scale, width / 2 - camX * scale, height / 2 - camY * scale);
    context.fillStyle = POOL_COLORS.water;
    context.fillRect(0, 0, scene.size, scene.size);
    context.strokeStyle = POOL_COLORS.ripple;
    context.lineWidth = 2;
    context.beginPath();
    const left = Math.max(0, camX - width / scale);
    const top = Math.max(0, camY - height / scale);
    for (
        let x = Math.ceil(left / 200) * 200;
        x <= Math.min(scene.size, camX + width / scale);
        x += 200
    ) {
        context.moveTo(x, 0);
        context.lineTo(x, scene.size);
    }
    for (
        let y = Math.ceil(top / 200) * 200;
        y <= Math.min(scene.size, camY + height / scale);
        y += 200
    ) {
        context.moveTo(0, y);
        context.lineTo(scene.size, y);
    }
    context.stroke();
    context.strokeStyle = POOL_COLORS.edge;
    context.lineWidth = 8;
    context.strokeRect(0, 0, scene.size, scene.size);

    const circle = (x: number, y: number, r: number) => {
        context.moveTo(x + r, y);
        context.arc(x, y, r, 0, Math.PI * 2);
    };
    // Pellets by color in one path each, which is what keeps a phone at speed
    const pellets = new Map<number, Entity[]>();
    const rest: [Entity, number, number, number][] = [];
    for (const each of scene.entities.values()) {
        if (each.kind === ENTITY.pellet) {
            const hue = Math.floor(each.ref / 45) * 45;
            const list = pellets.get(hue);
            if (list) list.push(each);
            else pellets.set(hue, [each]);
            continue;
        }
        let x = mix(each.fromX, each.x, t);
        let y = mix(each.fromY, each.y, t);
        const r = mix(each.fromR, each.r, Math.min(1, t));
        if (each.kind === ENTITY.cell && each.ref === scene.me) {
            x += scene.lead[0];
            y += scene.lead[1];
        }
        each.shownX += (x - each.shownX) * ease;
        each.shownY += (y - each.shownY) * ease;
        each.shownR += (r - each.shownR) * ease;
        rest.push([each, each.shownX, each.shownY, each.shownR]);
    }
    for (const [hue, list] of pellets) {
        context.fillStyle = `hsl(${hue} 90% 70%)`;
        context.beginPath();
        for (const each of list) circle(each.x, each.y, each.r);
        context.fill();
    }
    // Small under big; a whirlpool under everything
    rest.sort((a, b) =>
        a[0].kind === ENTITY.whirlpool ? -1 : b[0].kind === ENTITY.whirlpool ? 1 : a[3] - b[3]
    );
    const spin = still ? 0 : now / 900;
    for (const [each, x, y, r] of rest) {
        if (each.kind === ENTITY.whirlpool) {
            context.strokeStyle = POOL_COLORS.whirl;
            context.lineWidth = 6;
            for (let arm = 0; arm < 3; arm++) {
                context.globalAlpha = 0.55 - arm * 0.13;
                context.beginPath();
                context.arc(x, y, r * (1 - arm * 0.27), spin + arm * 2, spin + arm * 2 + 4.2);
                context.stroke();
            }
            context.globalAlpha = 1;
        } else if (each.kind === ENTITY.urchin) {
            context.strokeStyle = POOL_COLORS.spine;
            context.lineWidth = 4;
            context.beginPath();
            for (let spine = 0; spine < 16; spine++) {
                const angle = (spine * Math.PI) / 8 + spin / 6;
                context.moveTo(x, y);
                context.lineTo(x + Math.cos(angle) * r * 1.25, y + Math.sin(angle) * r * 1.25);
            }
            context.stroke();
            context.fillStyle = POOL_COLORS.urchin;
            context.beginPath();
            circle(x, y, r * 0.7);
            context.fill();
        } else if (each.kind === ENTITY.blob) {
            context.fillStyle = `hsl(${each.ref} 80% 60%)`;
            context.beginPath();
            circle(x, y, r);
            context.fill();
        } else drawCell(context, scene, each, x, y, r, spin, scale);
    }
}

/** A creature: a soft body with a rippling rim, two eyes and its name. */
function drawCell(
    context: CanvasRenderingContext2D,
    scene: ArenaScene,
    each: Entity,
    x: number,
    y: number,
    r: number,
    spin: number,
    scale: number
): void {
    const named = scene.names.get(each.ref);
    const team = named && named[3] >= 0 ? POOL_COLORS.teams[named[3]] : undefined;
    const hue = named?.[2] ?? 200;
    context.fillStyle = team ?? `hsl(${hue} 70% 55%)`;
    context.strokeStyle = each.ref === scene.me ? POOL_COLORS.name : POOL_COLORS.ink;
    context.lineWidth = Math.max(3, r * 0.08);
    context.beginPath();
    const points = 24;
    for (let point = 0; point <= points; point++) {
        const angle = (point / points) * Math.PI * 2;
        const wave = spin ? 1 + Math.sin(angle * 6 + spin * 3 + each.ref) * 0.025 : 1;
        const px = x + Math.cos(angle) * r * wave;
        const py = y + Math.sin(angle) * r * wave;
        if (point) context.lineTo(px, py);
        else context.moveTo(px, py);
    }
    context.fill();
    context.stroke();
    for (const side of [-1, 1]) {
        context.fillStyle = POOL_COLORS.name;
        context.beginPath();
        context.arc(x + side * r * 0.3, y - r * 0.3, r * 0.17, 0, Math.PI * 2);
        context.fill();
        context.fillStyle = POOL_COLORS.ink;
        context.beginPath();
        context.arc(x + side * r * 0.3, y - r * 0.28, r * 0.08, 0, Math.PI * 2);
        context.fill();
    }
    if (named && r * scale > 18) {
        const size = Math.max(12 / scale, r * 0.32);
        context.font = `600 ${size}px system-ui, sans-serif`;
        context.textAlign = "center";
        context.textBaseline = "middle";
        context.lineWidth = size * 0.18;
        context.strokeStyle = POOL_COLORS.ink;
        context.strokeText(named[1], x, y + r * 0.25);
        context.fillStyle = POOL_COLORS.name;
        context.fillText(named[1], x, y + r * 0.25);
    }
}
