/**
 * The mazes, drawn by their left half and the middle column and mirrored.
 * `#` hedge, `.` dew, `o` a flare, a space is bare ground, `R` where the
 * fireflies start, `C` the toads' pond. An open end of a row leads round to the
 * other side.
 */

const HALVES = {
    orchard: [
        "##########",
        "#o........",
        "#.###.###.",
        "#.........",
        "#.###.#.##",
        "#.....#...",
        "#####.### ",
        "#####.#   ",
        "#####.# #C",
        "     .  #C",
        "#####.# ##",
        "#####.#   ",
        "#.........",
        "#.###.###.",
        "#o..#....R",
        "###.#.#.##",
        "#.....#...",
        "#.#######.",
        "#.........",
        "##########"
    ],
    lanterns: [
        "##########",
        "#.........",
        "#o##.####.",
        "#.##.#....",
        "#......###",
        "####.#....",
        "#....#.## ",
        "#.####.#  ",
        "#......# C",
        "###.##   C",
        "#......###",
        "#.##.#    ",
        "#.##.#.###",
        "#........R",
        "####.##.##",
        "#o...#....",
        "#.##...##.",
        "#....#....",
        "##########"
    ],
    marsh: [
        "##########",
        "#o...#....",
        "#.##...##.",
        "#.##.#.##.",
        "#....#....",
        "##.####.##",
        "#.........",
        "#.##.##.# ",
        "  ##.#   C",
        "#.##.# ###",
        "#....#    ",
        "####.#.###",
        "#........R",
        "#.###.###.",
        "#o..#.....",
        "#.#.#.#..#",
        "#.....#...",
        "##########"
    ]
} as const;

export type MazeId = keyof typeof HALVES;
export const MAZES = Object.keys(HALVES) as readonly MazeId[];

export interface Board {
    readonly id: MazeId;
    readonly width: number;
    readonly height: number;
    readonly walls: readonly boolean[];
    /** Every tile with dew, and those of them that hold a flare. */
    readonly dew: readonly number[];
    readonly flares: ReadonlySet<number>;
    readonly start: number;
    readonly pond: number;
}

const built = new Map<MazeId, Board>();

export function mazeBoard(id: MazeId): Board {
    const held = built.get(id);
    if (held) return held;
    const rows = HALVES[id].map((half) => half + [...half.slice(0, -1)].reverse().join(""));
    const width = rows[0]!.length;
    const walls: boolean[] = [];
    const dew: number[] = [];
    const flares = new Set<number>();
    let start = -1;
    let pond = -1;
    rows.forEach((row, y) =>
        [...row].forEach((tile, x) => {
            const at = y * width + x;
            walls[at] = tile === "#";
            if (tile === "." || tile === "o") dew.push(at);
            if (tile === "o") flares.add(at);
            // The first of the mirrored pair, so it is the left one
            if (tile === "R" && start < 0) start = at;
            if (tile === "C" && pond < 0) pond = at;
        })
    );
    const board = { id, width, height: rows.length, walls, dew, flares, start, pond };
    built.set(id, board);
    return board;
}

/** Up, left, down, right. */
export const STEPS = [
    [0, -1],
    [-1, 0],
    [0, 1],
    [1, 0]
] as const;

/** The tile one step `dir` from `at`, round the sides, or -1 into a hedge. */
export function stepFrom(board: Board, at: number, dir: number): number {
    const [dx, dy] = STEPS[dir]!;
    const x = ((at % board.width) + dx + board.width) % board.width;
    const y = Math.floor(at / board.width) + dy;
    if (y < 0 || y >= board.height) return -1;
    const to = y * board.width + x;
    return board.walls[to] ? -1 : to;
}

/** Steps from each tile to the nearest of `from`, -1 where there is no way. */
export function distances(board: Board, from: readonly number[]): Int16Array {
    const found = new Int16Array(board.width * board.height).fill(-1);
    const queue = [...from];
    for (const at of queue) found[at] = 0;
    for (let head = 0; head < queue.length; head++) {
        const at = queue[head]!;
        for (let dir = 0; dir < 4; dir++) {
            const to = stepFrom(board, at, dir);
            if (to >= 0 && found[to] === -1) {
                found[to] = found[at]! + 1;
                queue.push(to);
            }
        }
    }
    return found;
}
