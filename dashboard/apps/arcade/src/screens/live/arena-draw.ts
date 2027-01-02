/**
 * The tide pool on a canvas. Frames come over the network unevenly - two at once,
 * then none for a while - so they are not drawn the moment they land: each is
 * placed by the tick the server stamped on it, and the drawing runs a little
 * behind the newest one, by as much as the connection has lately been uneven.
 * Everything is then drawn between the two frames around that moment, so motion
 * keeps one speed whenever frames arrive. The reader's own creature is drawn ahead
 * of that by the way it is being steered, so it answers the mouse at once; the
 * camera rides it, and it stays in the middle of the screen where the mouse
 * steers from.
 */

import { POOL_COLORS } from "./colors";
import { TICK_MS } from "../../lib/live/types";
import { speedOf } from "../../lib/live/arena/sim";
import { ENTITY, type ArenaFrame, type Named } from "../../lib/live/arena/view";

/** Where something was at a tick of the server. */
type Sample = readonly [tick: number, x: number, y: number, r: number];

interface Entity {
    /** Newest last; only what the drawing can still reach is kept. */
    readonly samples: Sample[];
    readonly kind: number;
    readonly ref: number;
}

export interface ArenaScene {
    readonly entities: Map<number, Entity>;
    readonly names: Map<number, Named>;
    readonly cams: Sample[];
    size: number;
    me: number;
    /** The newest tick heard. */
    tick: number;
    /** A tick's time on this clock at the earliest a frame has arrived for it. */
    offset: number | null;
    /** How much later than that frames have lately arrived. */
    late: number;
    /** The lead as drawn last, and when. */
    lead: [number, number];
    drawnAt: number;
}

export const newScene = (): ArenaScene => ({
    entities: new Map(),
    names: new Map(),
    cams: [],
    size: 1,
    me: 0,
    tick: 0,
    offset: null,
    late: 0,
    lead: [0, 0],
    drawnAt: 0
});

/** Later than this, frames are not uneven but stopped for a while. */
const RESYNC_MS = 600;

/** How many samples a thing keeps: a few ticks of drawing delay at most. */
const KEPT = 12;

/** Adds where something is at `tick`. A thing that stood still since its last
 *  sample stood there until the tick before, so it is not drawn drifting. */
function push(samples: Sample[], tick: number, x: number, y: number, r: number): void {
    const last = samples.at(-1);
    if (last && last[0] >= tick) samples.pop();
    const before = samples.at(-1);
    if (before && before[0] < tick - 1) samples.push([tick - 1, before[1], before[2], before[3]]);
    samples.push([tick, x, y, r]);
    if (samples.length > KEPT) samples.splice(0, samples.length - KEPT);
}

export function takeFrame(scene: ArenaScene, frame: ArenaFrame, now: number): void {
    if (frame.full) {
        scene.entities.clear();
        scene.names.clear();
        scene.cams.length = 0;
        scene.offset = null;
        scene.late = 0;
        scene.tick = frame.tick;
    }
    // The earliest a tick has come is how far this clock is from the server's;
    // it creeps later too, so a slower route is followed rather than fought
    const base = now - frame.tick * TICK_MS;
    // Far later than any uneven connection is a stream that stopped (a paused game, a hidden tab, a stall):
    // the clock starts again from here instead of drawing behind it for the next half minute
    if (scene.offset !== null && base - scene.offset > RESYNC_MS) {
        scene.offset = base;
        scene.late = 0;
    }
    if (scene.offset === null || base < scene.offset) scene.offset = base;
    else scene.offset += (base - scene.offset) * 0.002;
    const late = base - scene.offset;
    scene.late = late > scene.late ? late : scene.late * 0.99 + late * 0.01;
    scene.tick = Math.max(scene.tick, frame.tick);
    for (const id of frame.gone) scene.entities.delete(id);
    for (const [id, x, y, r, kind, ref] of frame.add as unknown as number[][]) {
        const held = scene.entities.get(id!);
        if (held) push(held.samples, frame.tick, x!, y!, r!);
        else if (kind !== undefined)
            scene.entities.set(id!, { samples: [[frame.tick, x!, y!, r!]], kind, ref: ref! });
    }
    for (const named of frame.who) scene.names.set(named[0], named);
    push(scene.cams, frame.tick, frame.cam[0], frame.cam[1], frame.cam[2]);
    scene.size = frame.size;
    scene.me = frame.me;
}

const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** How long the lead takes to follow a turn. */
const LEAD_EASE_MS = 90;
/** How far past the newest frame motion carries on when even the delay was short. */
const CARRY_TICKS = 1.5;
/** The longest the drawing waits behind the newest frame. */
const MOST_DELAY_MS = 250;

/** Where something is at `tick`, between the samples around it. */
function placeAt(samples: Sample[], tick: number, newest: number): [number, number, number] {
    const first = samples[0]!;
    if (samples.length === 1 || tick <= first[0]) return [first[1], first[2], first[3]];
    let index = samples.length - 1;
    while (index > 1 && samples[index - 1]![0] > tick) index--;
    const a = samples[index - 1]!;
    const b = samples[index]!;
    if (tick <= b[0]) {
        const t = (tick - a[0]) / (b[0] - a[0]);
        return [mix(a[1], b[1], t), mix(a[2], b[2], t), mix(a[3], b[3], t)];
    }
    // Past the last sample: still if it stopped, carried on if the frame is late
    if (b[0] < newest || b[0] - a[0] !== 1) return [b[1], b[2], b[3]];
    const t = Math.min(CARRY_TICKS, tick - b[0]);
    return [b[1] + (b[1] - a[1]) * t, b[2] + (b[2] - a[2]) * t, b[3]];
}

/** Drops what the drawing has moved past, keeping the sample it starts from. */
function trim(samples: Sample[], tick: number): void {
    let drop = 0;
    while (drop < samples.length - 2 && samples[drop + 1]![0] <= tick) drop++;
    if (drop) samples.splice(0, drop);
}

export function drawArena(
    context: CanvasRenderingContext2D,
    scene: ArenaScene,
    width: number,
    height: number,
    now: number,
    steer: { x: number; y: number },
    still: boolean
): void {
    const delay = Math.min(MOST_DELAY_MS, TICK_MS + scene.late + 8);
    const tick = (now - (scene.offset ?? now) - delay) / TICK_MS;
    const step = scene.drawnAt ? Math.min(100, Math.max(0, now - scene.drawnAt)) : 0;
    scene.drawnAt = now;
    const turn = still ? 1 : 1 - Math.exp(-step / LEAD_EASE_MS);
    const me = [...scene.entities.values()].find(
        (each) => each.kind === ENTITY.cell && each.ref === scene.me
    );
    // Ahead by what the drawing waits, plus the tick an input takes to be heard
    const size = me ? placeAt(me.samples, tick, scene.tick)[2] : 0;
    const reach = me ? (speedOf((size / 4) ** 2) * (delay + TICK_MS)) / 1000 : 0;
    const length = Math.hypot(steer.x, steer.y);
    const ahead = length ? (Math.min(1, length) * reach) / length : 0;
    scene.lead[0] += (steer.x * ahead - scene.lead[0]) * turn;
    scene.lead[1] += (steer.y * ahead - scene.lead[1]) * turn;
    const lead = me ? scene.lead : ([0, 0] as const);
    const cam = scene.cams.length ? placeAt(scene.cams, tick, scene.tick) : [0, 0, 500];
    trim(scene.cams, tick);
    const camX = cam[0]! + lead[0];
    const camY = cam[1]! + lead[1];
    const half = cam[2]!;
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
    for (let x = Math.ceil(left / 200) * 200; x <= Math.min(scene.size, camX + width / scale); x += 200) {
        context.moveTo(x, 0);
        context.lineTo(x, scene.size);
    }
    for (let y = Math.ceil(top / 200) * 200; y <= Math.min(scene.size, camY + height / scale); y += 200) {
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
        let [x, y, r] = placeAt(each.samples, tick, scene.tick);
        trim(each.samples, tick);
        if (each.kind === ENTITY.cell && each.ref === scene.me) {
            x += lead[0];
            y += lead[1];
        }
        rest.push([each, x, y, r]);
    }
    for (const [hue, list] of pellets) {
        context.fillStyle = `hsl(${hue} 90% 70%)`;
        context.beginPath();
        for (const each of list) {
            const [, x, y, r] = each.samples.at(-1)!;
            circle(x, y, r);
        }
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
