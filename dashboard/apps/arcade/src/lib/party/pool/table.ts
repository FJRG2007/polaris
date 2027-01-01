/** The measures of the pool table, and arithmetic that answers the same in
 *  every engine: a shot is sent as its input and played again wherever it is
 *  watched, so nothing here leans on `Math.sin` and friends. */

export const WIDTH = 2000;
export const HEIGHT = 1000;
export const RADIUS = 24;
/** How near a pocket's middle a ball drops. */
export const POCKET_RADIUS = 48;
/** How far from a corner, along each rail, its mouth reaches. */
export const CORNER_MOUTH = 60;
/** Half the width of a side pocket's mouth. */
export const SIDE_MOUTH = 44;

export interface Point {
    readonly x: number;
    readonly y: number;
}

/** A ball on the table; 0 is the cue ball. */
export interface Ball extends Point {
    readonly n: number;
}

export const POCKETS: readonly Point[] = [
    { x: 0, y: 0 },
    { x: WIDTH / 2, y: -12 },
    { x: WIDTH, y: 0 },
    { x: 0, y: HEIGHT },
    { x: WIDTH / 2, y: HEIGHT + 12 },
    { x: WIDTH, y: HEIGHT }
];

/** The ends of the cushions, which a ball can rattle off. */
export const JAWS: readonly Point[] = [
    ...[0, HEIGHT].flatMap((y) =>
        [CORNER_MOUTH, WIDTH / 2 - SIDE_MOUTH, WIDTH / 2 + SIDE_MOUTH, WIDTH - CORNER_MOUTH].map(
            (x) => ({ x, y })
        )
    ),
    ...[0, WIDTH].flatMap((x) => [CORNER_MOUTH, HEIGHT - CORNER_MOUTH].map((y) => ({ x, y })))
];

/** Where the cue ball is spotted, and the line a break is played from behind. */
export const HEAD: Point = { x: WIDTH / 4, y: HEIGHT / 2 };
export const FOOT: Point = { x: (WIDTH * 3) / 4, y: HEIGHT / 2 };

/** Angles are whole thousandths of a degree. */
export const TURN = 360_000;

const PI = 3.141592653589793;

/** Sine and cosine of an angle of the first octant, by their series. */
function series(x: number): readonly [number, number] {
    const q = x * x;
    const sin =
        x * (1 - (q / 6) * (1 - (q / 20) * (1 - (q / 42) * (1 - (q / 72) * (1 - q / 110)))));
    const cos = 1 - (q / 2) * (1 - (q / 12) * (1 - (q / 30) * (1 - (q / 56) * (1 - q / 90))));
    return [sin, cos];
}

/** The unit vector of a heading: 0 points right, and it turns down the table. */
export function heading(angle: number): Point {
    const turned = ((angle % TURN) + TURN) % TURN;
    const quarter = Math.floor(turned / (TURN / 4));
    const rest = turned - quarter * (TURN / 4);
    const high = rest > TURN / 8;
    const [sin, cos] = series(((high ? TURN / 4 - rest : rest) / TURN) * 2 * PI);
    const x = high ? sin : cos;
    const y = high ? cos : sin;
    if (quarter === 0) return { x, y };
    if (quarter === 1) return { x: -y, y: x };
    if (quarter === 2) return { x: -x, y: -y };
    return { x: y, y: -x };
}

/** The heading from `from` towards `to`, as a shot carries it. */
export function angleTo(from: Point, to: Point): number {
    const turned = Math.round((Math.atan2(to.y - from.y, to.x - from.x) / (2 * PI)) * TURN);
    return ((turned % TURN) + TURN) % TURN;
}

export const distance = (a: Point, b: Point): number =>
    Math.sqrt((a.x - b.x) * (a.x - b.x) + (a.y - b.y) * (a.y - b.y));

/** Whether a ball may be set down at `at`: on the cloth and touching no other. */
export function isFree(balls: readonly Ball[], at: Point): boolean {
    if (at.x < RADIUS || at.x > WIDTH - RADIUS) return false;
    if (at.y < RADIUS || at.y > HEIGHT - RADIUS) return false;
    return balls.every((ball) => ball.n === 0 || distance(ball, at) >= 2 * RADIUS);
}
