/** The pool table on a canvas: wood, cloth, balls, and the aim over them. */

import * as table from "../../../lib/party/pool/table";

/** The wood and cushion round the cloth, in table units. */
export const RAIL = 90;
export const VIEW_WIDTH = table.WIDTH + 2 * RAIL;
export const VIEW_HEIGHT = table.HEIGHT + 2 * RAIL;

const COLORS = ["#facc15", "#2563eb", "#dc2626", "#7c3aed", "#f97316", "#16a34a", "#9f1239"];
const FULL = Math.PI * 2;
/** How far the aim line is drawn past a cushion, in table units. */
const REBOUND = 320;

export interface Scene {
    readonly balls: readonly table.Ball[];
    /** Null while the balls roll or it is not this viewer's shot. */
    readonly aim: {
        readonly angle: number;
        readonly power: number;
        readonly guide: string;
        /** Shows that the cue ball can be picked up. */
        readonly hand: boolean;
    } | null;
}

export interface Guide {
    /** Where the cue ball's middle is when it first touches something. */
    readonly ghost: table.Point;
    readonly ball: table.Ball | null;
    /** Where the line goes after the first cushion, with no ball on the way. */
    readonly bounce: table.Point | null;
}

/** Follows the aim from the cue ball to the first ball or cushion. */
export function guideOf(balls: readonly table.Ball[], angle: number): Guide | null {
    const cue = balls.find((ball) => ball.n === 0);
    if (!cue) return null;
    const dir = table.heading(angle);
    const edge = (at: number, way: number, size: number) =>
        way > 0
            ? (size - table.RADIUS - at) / way
            : way < 0
              ? (table.RADIUS - at) / way
              : Infinity;
    let reach = Math.min(edge(cue.x, dir.x, table.WIDTH), edge(cue.y, dir.y, table.HEIGHT));
    let struck: table.Ball | null = null;
    for (const ball of balls) {
        if (ball.n === 0) continue;
        const dx = ball.x - cue.x;
        const dy = ball.y - cue.y;
        const along = dx * dir.x + dy * dir.y;
        const across = dx * dx + dy * dy - along * along;
        const touch = 4 * table.RADIUS * table.RADIUS;
        if (along <= 0 || across >= touch) continue;
        const at = along - Math.sqrt(touch - across);
        if (at < reach) [reach, struck] = [at, ball];
    }
    const ghost = { x: cue.x + dir.x * reach, y: cue.y + dir.y * reach };
    let bounce: table.Point | null = null;
    if (!struck) {
        const off = {
            x: Math.abs(edge(cue.x, dir.x, table.WIDTH) - reach) < 1e-6 ? -dir.x : dir.x,
            y: Math.abs(edge(cue.y, dir.y, table.HEIGHT) - reach) < 1e-6 ? -dir.y : dir.y
        };
        const far = Math.min(
            REBOUND,
            edge(ghost.x, off.x, table.WIDTH),
            edge(ghost.y, off.y, table.HEIGHT)
        );
        bounce = { x: ghost.x + off.x * far, y: ghost.y + off.y * far };
    }
    return { ghost, ball: struck, bounce };
}

function disc(context: CanvasRenderingContext2D, x: number, y: number, r: number, fill: string) {
    context.fillStyle = fill;
    context.beginPath();
    context.arc(x, y, r, 0, FULL);
    context.fill();
}

function line(context: CanvasRenderingContext2D, a: table.Point, b: table.Point) {
    context.beginPath();
    context.moveTo(a.x, a.y);
    context.lineTo(b.x, b.y);
    context.stroke();
}

function drawCloth(context: CanvasRenderingContext2D) {
    const wood = context.createLinearGradient(0, -RAIL, 0, table.HEIGHT + RAIL);
    wood.addColorStop(0, "#8a5a2b");
    wood.addColorStop(0.5, "#5b3716");
    wood.addColorStop(1, "#8a5a2b");
    context.fillStyle = wood;
    context.fillRect(-RAIL, -RAIL, VIEW_WIDTH, VIEW_HEIGHT);
    // The cushions, and the cloth inside them
    context.fillStyle = "#0f5f2d";
    context.fillRect(-30, -30, table.WIDTH + 60, table.HEIGHT + 60);
    const felt = context.createRadialGradient(
        table.WIDTH / 2,
        table.HEIGHT / 2,
        100,
        table.WIDTH / 2,
        table.HEIGHT / 2,
        table.WIDTH * 0.7
    );
    felt.addColorStop(0, "#1f9d55");
    felt.addColorStop(1, "#14703b");
    context.fillStyle = felt;
    context.fillRect(0, 0, table.WIDTH, table.HEIGHT);
    context.strokeStyle = "rgba(255,255,255,0.18)";
    context.lineWidth = 4;
    line(context, { x: table.HEAD.x, y: 0 }, { x: table.HEAD.x, y: table.HEIGHT });
    disc(context, table.FOOT.x, table.FOOT.y, 6, "rgba(255,255,255,0.35)");
    // Sights along the wood
    for (let step = 1; step < 8; step += 1) {
        if (step === 4) continue;
        for (const y of [-62, table.HEIGHT + 62])
            disc(context, (table.WIDTH / 8) * step, y, 9, "#fde68a");
    }
    for (let step = 1; step < 4; step += 1)
        for (const x of [-62, table.WIDTH + 62])
            disc(context, x, (table.HEIGHT / 4) * step, 9, "#fde68a");
    for (const pocket of table.POCKETS) {
        disc(context, pocket.x, pocket.y, table.POCKET_RADIUS + 10, "#b08d57");
        disc(context, pocket.x, pocket.y, table.POCKET_RADIUS + 2, "#050505");
    }
}

function drawBall(context: CanvasRenderingContext2D, ball: table.Ball, upright: number) {
    const { x, y, n } = ball;
    const r = table.RADIUS;
    disc(context, x + 7, y + 9, r, "rgba(0,0,0,0.35)");
    const color = n === 8 ? "#111827" : COLORS[(n - 1) % 8]!;
    const striped = n > 8;
    disc(context, x, y, r, n === 0 || striped ? "#f8fafc" : color);
    context.save();
    context.translate(x, y);
    context.rotate(upright);
    if (striped) {
        context.beginPath();
        context.arc(0, 0, r, 0, FULL);
        context.clip();
        context.fillStyle = color;
        context.fillRect(-r, -r * 0.62, 2 * r, r * 1.24);
    }
    if (n > 0) {
        disc(context, 0, 0, r * 0.52, "#f8fafc");
        context.fillStyle = "#111827";
        context.font = `bold ${Math.round(r * 0.72)}px sans-serif`;
        context.textAlign = "center";
        context.textBaseline = "middle";
        context.fillText(String(n), 0, 1);
    }
    context.restore();
    disc(context, x - r * 0.35, y - r * 0.4, r * 0.22, "rgba(255,255,255,0.55)");
}

function drawAim(context: CanvasRenderingContext2D, scene: Scene, cue: table.Ball) {
    const aim = scene.aim!;
    const dir = table.heading(aim.angle);
    const guide = guideOf(scene.balls, aim.angle)!;
    context.lineWidth = 5;
    if (aim.guide !== "off") {
        const long = aim.guide === "long";
        const reach = table.distance(cue, guide.ghost);
        const shown = long ? reach : Math.min(reach, 260);
        context.strokeStyle = "rgba(255,255,255,0.75)";
        context.setLineDash([22, 16]);
        line(context, cue, { x: cue.x + dir.x * shown, y: cue.y + dir.y * shown });
        context.setLineDash([]);
        if (long || shown === reach) {
            context.beginPath();
            context.arc(guide.ghost.x, guide.ghost.y, table.RADIUS, 0, FULL);
            context.stroke();
        }
        if (long && guide.bounce) {
            context.strokeStyle = "rgba(255,255,255,0.4)";
            line(context, guide.ghost, guide.bounce);
        }
        if (long && guide.ball) {
            const { ball, ghost } = guide;
            const nx = (ball.x - ghost.x) / (2 * table.RADIUS);
            const ny = (ball.y - ghost.y) / (2 * table.RADIUS);
            line(context, ball, { x: ball.x + nx * 160, y: ball.y + ny * 160 });
            // The cue ball leaves along what the touch does not take
            const kept = dir.x * nx + dir.y * ny;
            context.strokeStyle = "rgba(255,255,255,0.4)";
            line(context, ghost, {
                x: ghost.x + (dir.x - nx * kept) * 160,
                y: ghost.y + (dir.y - ny * kept) * 160
            });
        }
    }
    // The cue, drawn back by the power
    const back = table.RADIUS + 14 + aim.power * 2;
    const at = (away: number) => ({ x: cue.x - dir.x * away, y: cue.y - dir.y * away });
    context.lineCap = "round";
    context.strokeStyle = "#e7c58f";
    context.lineWidth = 13;
    line(context, at(back), at(back + 420));
    context.strokeStyle = "#4a2a12";
    context.lineWidth = 17;
    line(context, at(back + 420), at(back + 600));
    context.strokeStyle = "#38bdf8";
    context.lineWidth = 13;
    line(context, at(back), at(back + 10));
    context.lineCap = "butt";
}

/** Paints the whole table, turned a quarter where the screen stands upright. */
export function drawTable(canvas: HTMLCanvasElement, scene: Scene, portrait: boolean) {
    const context = canvas.getContext?.("2d");
    if (!context) return;
    const across = portrait ? VIEW_HEIGHT : VIEW_WIDTH;
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    const width = Math.round((canvas.clientWidth || across / 2) * ratio);
    const height = Math.round((width * (portrait ? VIEW_WIDTH : VIEW_HEIGHT)) / across);
    if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
    }
    const scale = width / across;
    context.setTransform(scale, 0, 0, scale, 0, 0);
    if (portrait) {
        context.translate(VIEW_HEIGHT, 0);
        context.rotate(Math.PI / 2);
    }
    context.translate(RAIL, RAIL);
    drawCloth(context);
    for (const ball of scene.balls) drawBall(context, ball, portrait ? -Math.PI / 2 : 0);
    const cue = scene.balls.find((ball) => ball.n === 0);
    if (!cue || !scene.aim) return;
    if (scene.aim.hand) {
        context.strokeStyle = "#fde047";
        context.lineWidth = 6;
        context.beginPath();
        context.arc(cue.x, cue.y, table.RADIUS * 1.8, 0, FULL);
        context.stroke();
    }
    drawAim(context, scene, cue);
}
