/**
 * Ribbon run: ribbons that grow by gathering seeds on a grid, faster the longer
 * they are. A wall, itself or another ribbon ends a ribbon's run; with wrap on,
 * an edge leads to the other side. Pure and stepped by a steady clock.
 */

export const WIDTH = 24;
export const HEIGHT = 16;
export const MAX_SNAKES = 4;
export const COLORS = ["lime", "coral", "sky", "violet"] as const;
/** Ticks before anything moves, so every player finds their ribbon. */
export const READY_TICKS = 30;
/** Ticks a move takes when short, by pace; each seed takes a little off. */
const MOVE_TICKS = { calm: 5, normal: 4, brisk: 3 } as const;
const PER_SEED = 0.08;
const FASTEST_TICKS = 1.6;
const START_LENGTH = 3;
/** Ways asked for and not yet taken: a quick corner is two of them. */
const QUEUED = 2;

/** Up, left, down, right: the order every screen sends a way in. */
export const VECTORS = [
    [0, -1],
    [-1, 0],
    [0, 1],
    [1, 0]
] as const;

/** Where each seat starts and which way it faces. */
const SPAWNS = [
    { x: 4, y: 3, dir: 3 },
    { x: 19, y: 12, dir: 1 },
    { x: 19, y: 3, dir: 2 },
    { x: 4, y: 12, dir: 0 }
] as const;

export interface SnakeOptions {
    readonly walls: "walls" | "wrap";
    readonly pace: keyof typeof MOVE_TICKS;
    readonly color: (typeof COLORS)[number] | "random";
    readonly rival: boolean;
}

export interface Snake {
    name: string;
    bot: boolean;
    color: number;
    /** Cells, head first. */
    body: number[];
    dir: number;
    queue: number[];
    alive: boolean;
    /** Left the game: its place may be taken. */
    gone: boolean;
    score: number;
    /** How far into the next move, 0 to 1. */
    progress: number;
}

export interface SnakeWorld {
    readonly options: SnakeOptions;
    readonly snakes: Snake[];
    food: number | null;
    phase: "ready" | "playing" | "over";
    /** The seat that outlasted the rest; null alone or where none did. */
    winner: number | null;
    ticks: number;
    seed: number;
}

/** Numbers in [0, 1) from the world's own seed (mulberry32). */
function random(world: SnakeWorld): number {
    world.seed = (world.seed + 0x6d2b79f5) | 0;
    let t = Math.imul(world.seed ^ (world.seed >>> 15), 1 | world.seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
}

export function moveTicks(world: Pick<SnakeWorld, "options">, score: number): number {
    return Math.max(FASTEST_TICKS, MOVE_TICKS[world.options.pace] - score * PER_SEED);
}

/** The cell one step from `cell`, or null where a wall is. */
export function neighbor(cell: number, dir: number, wrap: boolean): number | null {
    let x = (cell % WIDTH) + VECTORS[dir]![0];
    let y = Math.floor(cell / WIDTH) + VECTORS[dir]![1];
    if (wrap) {
        x = (x + WIDTH) % WIDTH;
        y = (y + HEIGHT) % HEIGHT;
    } else if (x < 0 || y < 0 || x >= WIDTH || y >= HEIGHT) return null;
    return y * WIDTH + x;
}

const occupied = (world: SnakeWorld) =>
    new Set(world.snakes.flatMap((snake) => (snake.alive ? snake.body : [])));

function seedFood(world: SnakeWorld) {
    const taken = occupied(world);
    const free: number[] = [];
    for (let cell = 0; cell < WIDTH * HEIGHT; cell++) if (!taken.has(cell)) free.push(cell);
    world.food = free.length ? free[Math.floor(random(world) * free.length)]! : null;
}

/** Places heading right across the whole garden. */
const spread = () =>
    Array.from({ length: HEIGHT }, (_, y) => ({ x: Math.floor(WIDTH / 2), y, dir: 3 as const }));

function spawn(world: SnakeWorld, seat: number) {
    const snake = world.snakes[seat]!;
    // Its own place, else another, so one joining late never lands on a ribbon
    snake.alive = false;
    const taken = occupied(world);
    const places = [SPAWNS[seat]!, ...SPAWNS, ...spread()];
    const laid = places.map(({ x, y, dir }) => {
        const [dx, dy] = VECTORS[dir]!;
        const head = y * WIDTH + x;
        const body = Array.from({ length: START_LENGTH }, (_, at) => head - at * (dx + dy * WIDTH));
        return { body, dir };
    });
    const { body, dir } = laid.find((each) => each.body.every((cell) => !taken.has(cell))) ?? laid[0]!;
    snake.body = body;
    snake.dir = dir;
    snake.queue = [];
    snake.alive = true;
    snake.score = 0;
    snake.progress = 0;
}

/** The first seat's color as chosen; the rest take the next ones in turn. */
function firstColor(world: SnakeWorld): number {
    const wanted = world.options.color;
    return wanted === "random"
        ? Math.floor(random(world) * COLORS.length)
        : Math.max(0, COLORS.indexOf(wanted));
}

export function createSnakes(options: SnakeOptions, seed: number): SnakeWorld {
    const world: SnakeWorld = {
        options,
        snakes: [],
        food: null,
        phase: "ready",
        winner: null,
        ticks: 0,
        seed
    };
    return world;
}

/** Seats a ribbon and answers its seat, or null where there is no place. A
 *  computer's gives way to a person when the garden is full. */
export function addSnake(world: SnakeWorld, name: string, bot = false): number | null {
    let seat = world.snakes.findIndex((snake) => snake.gone);
    if (seat < 0 && world.snakes.length < MAX_SNAKES) seat = world.snakes.length;
    if (seat < 0 && !bot) seat = world.snakes.findIndex((snake) => snake.bot);
    if (seat < 0) return null;
    // People take the first places, so the chosen color is a person's
    const others = world.snakes.filter((snake, at) => at !== seat && !snake.gone);
    const base = others[0]?.color ?? firstColor(world);
    const color = COLORS.map((_, step) => (base + step) % COLORS.length).find(
        (each) => !others.some((snake) => snake.color === each)
    )!;
    world.snakes[seat] = {
        name,
        bot,
        color,
        body: [],
        dir: 0,
        queue: [],
        alive: false,
        gone: false,
        score: 0,
        progress: 0
    };
    spawn(world, seat);
    seedFood(world);
    return seat;
}

export function releaseSnake(world: SnakeWorld, seat: number): void {
    const snake = world.snakes[seat];
    if (!snake) return;
    snake.alive = false;
    snake.gone = true;
}

/** A way asked for; turning back on itself is not one. */
export function steerSnake(world: SnakeWorld, seat: number, dir: number): void {
    const snake = world.snakes[seat];
    if (!snake?.alive || world.phase === "over" || !VECTORS[dir]) return;
    const last = snake.queue.at(-1) ?? snake.dir;
    if (dir === last || dir === (last + 2) % 4) return;
    if (snake.queue.length < QUEUED) snake.queue.push(dir);
}

/** The computer heads for the seed by the shortest way that does not end it. */
function think(world: SnakeWorld, snake: Snake) {
    const wrap = world.options.walls === "wrap";
    const taken = occupied(world);
    const distance = (cell: number) => {
        if (world.food === null) return 0;
        let x = Math.abs((cell % WIDTH) - (world.food % WIDTH));
        let y = Math.abs(Math.floor(cell / WIDTH) - Math.floor(world.food / WIDTH));
        if (wrap) [x, y] = [Math.min(x, WIDTH - x), Math.min(y, HEIGHT - y)];
        return x + y;
    };
    const ways = [snake.dir, (snake.dir + 1) % 4, (snake.dir + 3) % 4]
        .map((dir) => ({ dir, cell: neighbor(snake.body[0]!, dir, wrap) }))
        .filter((way) => way.cell !== null && !taken.has(way.cell));
    ways.sort((a, b) => distance(a.cell!) - distance(b.cell!));
    if (ways[0]) snake.queue = [ways[0].dir];
}

function finishWhereDue(world: SnakeWorld) {
    const playing = world.snakes.filter((snake) => !snake.gone);
    const people = playing.filter((snake) => !snake.bot);
    const alive = playing.filter((snake) => snake.alive);
    const contest = playing.length > 1;
    const done =
        people.every((snake) => !snake.alive) || (contest && alive.length <= 1);
    if (!done) return;
    world.phase = "over";
    world.winner = contest && alive.length === 1 ? world.snakes.indexOf(alive[0]!) : null;
}

export function stepSnakes(world: SnakeWorld): void {
    if (world.phase === "over") return;
    world.ticks++;
    // Seated a moment after the people, who take the first places and colors
    if (world.ticks === 1 && world.options.rival && !world.snakes.some((snake) => snake.bot))
        addSnake(world, "Nettle", true);
    if (world.phase === "ready") {
        if (world.ticks >= READY_TICKS) world.phase = "playing";
        return;
    }
    const wrap = world.options.walls === "wrap";
    const moving: { snake: Snake; head: number | null }[] = [];
    for (const snake of world.snakes) {
        if (!snake.alive) continue;
        snake.progress += 1 / moveTicks(world, snake.score);
        if (snake.progress < 1) continue;
        snake.progress -= 1;
        if (snake.bot) think(world, snake);
        snake.dir = snake.queue.shift() ?? snake.dir;
        moving.push({ snake, head: neighbor(snake.body[0]!, snake.dir, wrap) });
    }
    if (!moving.length) return finishWhereDue(world);
    // Every tail leaves before any head arrives
    let eaten = false;
    for (const { snake, head } of moving)
        if (head !== world.food) snake.body = snake.body.slice(0, -1);
    const taken = occupied(world);
    const crashed = moving.filter(
        ({ snake, head }) =>
            head === null ||
            taken.has(head) ||
            moving.some((other) => other.snake !== snake && other.head === head)
    );
    for (const { snake, head } of moving) {
        if (crashed.some((each) => each.snake === snake)) {
            snake.alive = false;
            continue;
        }
        snake.body = [head!, ...snake.body];
        if (head === world.food) {
            snake.score++;
            eaten = true;
        }
    }
    if (eaten) seedFood(world);
    finishWhereDue(world);
}
