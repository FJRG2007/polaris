/** One shot, played to a standstill in fixed steps. The same balls and the same
 *  shot always end the same way. */

import * as table from "./table";

/** A shot as it travels: where to, how hard and with what spin. */
export interface Shot {
    readonly angle: number;
    /** 1 to 100. */
    readonly power: number;
    /** -100 (left) to 100 (right). */
    readonly side: number;
    /** -100 (draws back) to 100 (follows on). */
    readonly follow: number;
    /** Where the cue ball is set first, with the ball in hand. */
    readonly x?: number;
    readonly y?: number;
}

export interface Sound {
    readonly step: number;
    readonly kind: "ball" | "rail" | "pocket";
    readonly speed: number;
}

export interface Outcome {
    readonly balls: readonly table.Ball[];
    /** In the order they dropped, the cue ball as 0. */
    readonly potted: readonly { readonly n: number; readonly pocket: number }[];
    /** The first ball the cue ball touched. */
    readonly first: number | null;
    /** Whether a ball met a cushion once that touch was made. */
    readonly railAfter: boolean;
    readonly steps: number;
    readonly sounds: readonly Sound[];
    /** The balls as they were every `FRAME` steps, when asked for. */
    readonly frames: readonly (readonly table.Ball[])[];
}

export const STEPS_PER_SECOND = 480;
export const FRAME = 8;
const MAX_STEPS = STEPS_PER_SECOND * 30;
const DT = 1 / STEPS_PER_SECOND;

const BALL_BOUNCE = 0.95;
const RAIL_BOUNCE = 0.78;
/** Rolling friction, units a second each second, and the drag of the cloth. */
const FRICTION = 260;
const DRAG = 0.25;
const REST = 6;
const FOLLOW_GRIP = 0.34;
const SIDE_GRIP = 0.3;

export const cueSpeed = (power: number): number => 200 + power * 46;

interface Moving {
    n: number;
    x: number;
    y: number;
    vx: number;
    vy: number;
    on: boolean;
}

export function simulate(
    start: readonly table.Ball[],
    shot: Shot,
    options: { frames?: boolean } = {}
): Outcome {
    const balls: Moving[] = start.map((ball) => ({ ...ball, vx: 0, vy: 0, on: true }));
    const cue = balls.find((ball) => ball.n === 0)!;
    if (shot.x !== undefined && shot.y !== undefined) {
        cue.x = shot.x;
        cue.y = shot.y;
    }
    const aim = table.heading(shot.angle);
    const speed = cueSpeed(shot.power);
    cue.vx = aim.x * speed;
    cue.vy = aim.y * speed;

    let follow = shot.follow / 100;
    let side = shot.side / 100;
    let first: number | null = null;
    let railAfter = false;
    const potted: { n: number; pocket: number }[] = [];
    const sounds: Sound[] = [];
    const frames: table.Ball[][] = [];
    const snapshot = () => balls.filter((ball) => ball.on).map(({ n, x, y }) => ({ n, x, y }));
    const heard = (step: number, kind: Sound["kind"], loud: number) => {
        if (loud > 40) sounds.push({ step, kind, speed: loud });
    };

    const pot = (ball: Moving, step: number) => {
        let pocket = 0;
        let near = Infinity;
        table.POCKETS.forEach((each, at) => {
            const away = table.distance(ball, each);
            if (away < near) [near, pocket] = [away, at];
        });
        heard(step, "pocket", 1000);
        ball.on = false;
        potted.push({ n: ball.n, pocket });
    };

    /** Bounces off a surface whose outward normal is (nx, ny). */
    const bounce = (ball: Moving, nx: number, ny: number, step: number) => {
        const into = ball.vx * nx + ball.vy * ny;
        if (into >= 0) return;
        const before = Math.sqrt(ball.vx * ball.vx + ball.vy * ball.vy);
        ball.vx -= (1 + RAIL_BOUNCE) * into * nx;
        ball.vy -= (1 + RAIL_BOUNCE) * into * ny;
        if (ball === cue && side !== 0) {
            // Side spin bites the cushion and throws the ball along it
            const grip = side * SIDE_GRIP * -into;
            ball.vx += -ny * grip;
            ball.vy += nx * grip;
            side /= 2;
            const after = Math.sqrt(ball.vx * ball.vx + ball.vy * ball.vy);
            if (after > before) {
                ball.vx *= before / after;
                ball.vy *= before / after;
            }
        }
        if (first !== null) railAfter = true;
        heard(step, "rail", -into);
    };

    const rails = (ball: Moving, step: number) => {
        const { x, y } = ball;
        const alongX =
            x >= table.CORNER_MOUTH &&
            x <= table.WIDTH - table.CORNER_MOUTH &&
            Math.abs(x - table.WIDTH / 2) >= table.SIDE_MOUTH;
        const alongY = y >= table.CORNER_MOUTH && y <= table.HEIGHT - table.CORNER_MOUTH;
        if (alongX) {
            if (y < table.RADIUS) {
                bounce(ball, 0, 1, step);
                ball.y = table.RADIUS;
            } else if (y > table.HEIGHT - table.RADIUS) {
                bounce(ball, 0, -1, step);
                ball.y = table.HEIGHT - table.RADIUS;
            }
        }
        if (alongY) {
            if (x < table.RADIUS) {
                bounce(ball, 1, 0, step);
                ball.x = table.RADIUS;
            } else if (x > table.WIDTH - table.RADIUS) {
                bounce(ball, -1, 0, step);
                ball.x = table.WIDTH - table.RADIUS;
            }
        }
        for (const jaw of table.JAWS) {
            const dx = ball.x - jaw.x;
            const dy = ball.y - jaw.y;
            const squared = dx * dx + dy * dy;
            if (squared >= table.RADIUS * table.RADIUS || squared === 0) continue;
            const away = Math.sqrt(squared);
            bounce(ball, dx / away, dy / away, step);
            ball.x = jaw.x + (dx / away) * table.RADIUS;
            ball.y = jaw.y + (dy / away) * table.RADIUS;
        }
    };

    const collide = (a: Moving, b: Moving, step: number) => {
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const squared = dx * dx + dy * dy;
        const touching = 2 * table.RADIUS;
        if (squared >= touching * touching || squared === 0) return;
        const away = Math.sqrt(squared);
        const nx = dx / away;
        const ny = dy / away;
        const push = (touching - away) / 2;
        a.x -= nx * push;
        a.y -= ny * push;
        b.x += nx * push;
        b.y += ny * push;
        const closing = (a.vx - b.vx) * nx + (a.vy - b.vy) * ny;
        if (closing <= 0) return;
        const struck = a === cue ? b : b === cue ? a : null;
        const opening = struck !== null && first === null;
        if (opening) first = struck.n;
        const cvx = cue.vx;
        const cvy = cue.vy;
        const impulse = ((1 + BALL_BOUNCE) / 2) * closing;
        a.vx -= impulse * nx;
        a.vy -= impulse * ny;
        b.vx += impulse * nx;
        b.vy += impulse * ny;
        heard(step, "ball", closing);
        if (!opening || follow === 0) return;
        // Top or back spin takes the cue ball on, or back, along its old way,
        // but never with more energy than the touch had to give
        const was = cvx * cvx + cvy * cvy;
        const old = Math.sqrt(was);
        if (old === 0) return;
        const other = struck.vx * struck.vx + struck.vy * struck.vy;
        cue.vx += (cvx / old) * follow * FOLLOW_GRIP * closing;
        cue.vy += (cvy / old) * follow * FOLLOW_GRIP * closing;
        const now = cue.vx * cue.vx + cue.vy * cue.vy;
        const room = Math.max(0, was - other);
        if (now > room) {
            const scale = Math.sqrt(room / now);
            cue.vx *= scale;
            cue.vy *= scale;
        }
        follow = 0;
    };

    if (options.frames) frames.push(snapshot());
    let step = 0;
    let moving = true;
    while (moving && step < MAX_STEPS) {
        step += 1;
        for (const ball of balls) {
            if (!ball.on) continue;
            ball.x += ball.vx * DT;
            ball.y += ball.vy * DT;
        }
        for (let i = 0; i < balls.length; i += 1) {
            const a = balls[i]!;
            if (!a.on) continue;
            for (let j = i + 1; j < balls.length; j += 1) {
                const b = balls[j]!;
                if (b.on) collide(a, b, step);
            }
        }
        moving = false;
        for (const ball of balls) {
            if (!ball.on) continue;
            rails(ball, step);
            const out = ball.x < 0 || ball.x > table.WIDTH || ball.y < 0 || ball.y > table.HEIGHT;
            if (out || table.POCKETS.some((at) => table.distance(ball, at) < table.POCKET_RADIUS)) {
                pot(ball, step);
                continue;
            }
            const v = Math.sqrt(ball.vx * ball.vx + ball.vy * ball.vy);
            if (v === 0) continue;
            const next = v - (FRICTION + DRAG * v) * DT;
            if (next <= REST) {
                ball.vx = 0;
                ball.vy = 0;
                continue;
            }
            ball.vx *= next / v;
            ball.vy *= next / v;
            moving = true;
        }
        if (options.frames && (step % FRAME === 0 || !moving)) frames.push(snapshot());
    }
    return { balls: snapshot(), potted, first, railAfter, steps: step, sounds, frames };
}
