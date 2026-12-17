/**
 * The frame a grid tile shows for a video, drawn once and kept.
 *
 * A video's tile is made in the browser: the file is opened, one frame is taken
 * and drawn onto a canvas. That is real work - a request or three to the
 * storage, a decoder - and it used to be thrown away with the tile. Opening a
 * clip unmounts the grid, closing it mounts the grid again, and every tile
 * started over from the icon: a folder of videos took as long to come back as
 * it took the first time.
 *
 * So the still outlives the tile. It is held here by the file's address and
 * version (when it changed, how big it is), so an edited file is a new key and
 * never a stale frame, and a tile that mounts asks `cachedStill` during its
 * first render and paints it with no placeholder at all.
 *
 * The same goes for a picture the server drew: once it has arrived, a tile that
 * mounts for it again renders it straight away rather than an icon first.
 *
 * Also here, because they are the same problem: a frame being drawn is shared
 * by whoever asks for it, so a tile that mounts while its own frame is still
 * on the way waits for that one instead of opening the file a second time; and
 * only a few frames are drawn at once, so a folder of two hundred clips opens a
 * handful of connections, not two hundred.
 *
 * Bounded in count and in age. This layer is memory; a caller may hand
 * `stillFor` a `StillStore` (`still-store`) that keeps the frame on the device
 * and refills this one after a reload. `dropStills` and the store's own drop
 * are what signing out and switching account call, so the next person on the
 * device never sees it. The age limit is what makes access that was withdrawn
 * stop showing the frame.
 */

/** Frames held at once. A still is a few kilobytes, so this is a couple of
 *  megabytes at most, enough for a large folder and its neighbors. */
const KEPT = 400;

/** How long a frame is trusted. Past it the tile draws a new one, which also
 *  re-checks that the reader may still open the file. */
const MAX_AGE_MS = 10 * 60 * 1000;

/** How long a file that could not be drawn is left alone. Long enough that
 *  coming back to a folder does not retry every clip the browser cannot
 *  decode, short enough that a drive that was down is tried again. */
const GIVE_UP_MS = 60 * 1000;

/** Frames drawn at the same time. Each one holds a connection to the storage
 *  and a decoder until it is done. */
const AT_ONCE = 3;

interface Held {
    readonly at: number;
    /** The picture, or null for a file that could not be drawn. */
    readonly still: string | null;
}

const held = new Map<string, Held>();
const underway = new Map<string, Promise<string | null | undefined>>();
const waiting: Array<() => void> = [];
let running = 0;

/** What identifies one frame: where it is read from and which version of the
 *  file that is. */
export function stillKey(source: string, version: string): string {
    return `${version}|${source}`;
}

/** A drawn frame as an address. A browser that cannot write webp answers with a
 *  png, which is many times the size, so that one is asked for a jpeg instead. */
export function encodeStill(canvas: Pick<HTMLCanvasElement, "toDataURL">): string {
    const webp = canvas.toDataURL("image/webp", 0.7);
    return webp.startsWith("data:image/webp") ? webp : canvas.toDataURL("image/jpeg", 0.7);
}

function fresh(entry: Held | undefined): entry is Held {
    if (!entry) return false;
    return Date.now() - entry.at < (entry.still === null ? GIVE_UP_MS : MAX_AGE_MS);
}

/** The frame if one is held and still trusted, else null. Synchronous, so a tile
 *  can paint it on its first render. */
export function cachedStill(key: string): string | null {
    const entry = held.get(key);
    if (!fresh(entry)) return null;
    // Recently used goes to the back of the line.
    held.delete(key);
    held.set(key, entry);
    return entry.still;
}

/** Whether this file was tried lately and could not be drawn. */
export function stillFailed(key: string): boolean {
    const entry = held.get(key);
    return fresh(entry) && entry.still === null;
}

function keep(key: string, still: string | null): void {
    held.delete(key);
    held.set(key, { at: Date.now(), still });
    while (held.size > KEPT) {
        const oldest = held.keys().next().value as string;
        held.delete(oldest);
    }
}

function turn(): Promise<void> {
    if (running < AT_ONCE) {
        running += 1;
        return Promise.resolve();
    }
    return new Promise((resolve) => waiting.push(resolve));
}

function release(): void {
    const next = waiting.shift();
    if (next) next();
    else running -= 1;
}

/** Where a frame is kept beyond this page, when it may be. */
export interface StillStore {
    read(): Promise<string | null>;
    write(still: string): Promise<void>;
}

/** How many tiles want each frame that has not been drawn yet. */
const interest = new Map<string, number>();

/**
 * The frame for a key: held, already being drawn, or drawn now by `draw`.
 *
 * Every asker shares the one draw. A draw that has started always finishes and
 * is kept - the grid that asked for it is usually the one being returned to -
 * but one still waiting for its turn is dropped when every tile that wanted it
 * has gone, so a folder scrolled past or closed does not go on opening clips
 * nobody is looking at. Resolves undefined for such a draw: no answer, not a
 * failure, and nothing is remembered about the file.
 */
export function stillFor(
    key: string,
    draw: () => Promise<string | null>,
    store?: StillStore
): Promise<string | null | undefined> {
    const entry = held.get(key);
    if (fresh(entry)) return Promise.resolve(entry.still);
    interest.set(key, (interest.get(key) ?? 0) + 1);
    const shared = underway.get(key);
    if (shared) return shared;
    const started = (async (): Promise<string | null | undefined> => {
        // The device's own copy first, and before waiting for a turn: reading it
        // costs nothing like a draw, and a folder that was drawn before should
        // not queue behind clips that were not.
        const stored = await store?.read().catch(() => null);
        if (stored) {
            keep(key, stored);
            return stored;
        }
        await turn();
        try {
            if (!interest.get(key)) return undefined;
            const still = await draw();
            keep(key, still);
            if (still && store) void store.write(still).catch(() => undefined);
            return still;
        } finally {
            release();
        }
    })().finally(() => {
        underway.delete(key);
        interest.delete(key);
    });
    underway.set(key, started);
    return started;
}

/** A tile that asked for a frame and no longer wants it. */
export function loseInterest(key: string): void {
    const left = (interest.get(key) ?? 0) - 1;
    if (left > 0) interest.set(key, left);
    else interest.delete(key);
}

/** Pictures the server drew that have arrived once, by address. */
const arrived = new Set<string>();

/** Whether this picture has been shown before - its bytes are in the browser's
 *  own cache (it is sent immutable), so the tile can draw it at once instead of
 *  an icon first. */
export function pictureArrived(source: string): boolean {
    return arrived.has(source);
}

export function rememberPicture(source: string): void {
    arrived.delete(source);
    arrived.add(source);
    while (arrived.size > KEPT * 5) arrived.delete(arrived.values().next().value as string);
}

/** Forget every frame. What signing out and switching account do. */
export function dropStills(): void {
    held.clear();
    arrived.clear();
}
