/**
 * One download of a Hub model onto a model server, as a state machine: what
 * may follow what, Ollama's pull stream folded into it, and the check of what
 * arrived against what the Hub said it would be.
 *
 *   queued -> downloading -> verifying -> done
 *                 |  ^            |
 *                 v  |            v
 *               paused         failed
 *   (any but done) -> canceled
 *
 * Ollama pulls `hf.co/<repo>:<quant>` itself, checks every layer's SHA-256
 * against its manifest ("verifying sha256 digest") and keeps the layers that
 * arrived when a pull stops, so pulling again resumes. On top of that, the
 * weights layer's digest must be the SHA-256 the Hub publishes for the GGUF
 * file and its size the file's size: a manifest that names another file is a
 * failed download, not a model. Nothing here names a path - Ollama keeps the
 * blobs in its own store, under its own digest names - so a download cannot
 * write outside the models volume.
 *
 * Pure.
 */

export const DOWNLOAD_PHASES = [
    "queued",
    "downloading",
    "verifying",
    "paused",
    "done",
    "failed",
    "canceled"
] as const;
export type DownloadPhase = (typeof DOWNLOAD_PHASES)[number];

export const DOWNLOAD_FAILURES = [
    "offline",
    "checksum",
    "disk",
    "not-found",
    "registry",
    "size"
] as const;
export type DownloadFailure = (typeof DOWNLOAD_FAILURES)[number];

export interface Expected {
    readonly sizeBytes: number;
    readonly sha256: string | null;
}

export interface DownloadState {
    readonly phase: DownloadPhase;
    /** Each layer's size and what has arrived of it, by digest. */
    readonly layers: Readonly<Record<string, { total: number; completed: number }>>;
    readonly code: DownloadFailure | null;
    /** Ollama said it verified every layer's digest. */
    readonly verified: boolean;
}

export type DownloadEvent =
    | { readonly type: "start" }
    | { readonly type: "line"; readonly line: string }
    | { readonly type: "pause" }
    | { readonly type: "resume" }
    | { readonly type: "cancel" }
    /** The stream ended (or broke) without Ollama saying it was done. */
    | { readonly type: "ended" }
    | { readonly type: "fail"; readonly code: DownloadFailure };

/** Tries in a row that bring no new bytes before a dropped download stays failed. */
export const RETRIES_WITHOUT_PROGRESS = 10;
export const FIRST_RETRY_MS = 2_000;
export const LONGEST_RETRY_MS = 60_000;

export interface RetryState {
    readonly misses: number;
    readonly waitMs: number;
}

export const RETRY_START: RetryState = { misses: 0, waitMs: FIRST_RETRY_MS };

/**
 * After a stream that dropped (`offline`): how long to wait before resuming
 * from what arrived, or null to stop and leave it failed for the person to
 * resume. A try that brought bytes starts the count and the wait over; one
 * that did not waits three times longer, up to a minute, so a slow link keeps
 * going and a dead one gives up after `RETRIES_WITHOUT_PROGRESS` tries. Pure.
 */
export function nextRetry(
    state: RetryState,
    progressed: boolean
): { state: RetryState; waitMs: number } | null {
    const misses = progressed ? 0 : state.misses + 1;
    if (misses >= RETRIES_WITHOUT_PROGRESS) return null;
    const waitMs = progressed ? FIRST_RETRY_MS : state.waitMs;
    return { waitMs, state: { misses, waitMs: Math.min(waitMs * 3, LONGEST_RETRY_MS) } };
}

export const DOWNLOAD_START: DownloadState = {
    phase: "queued",
    layers: {},
    code: null,
    verified: false
};

/** Phases the download is over in: nothing more arrives. */
export const FINAL: ReadonlySet<DownloadPhase> = new Set(["done", "canceled"]);
/** Phases a stream is open in. */
export const ACTIVE: ReadonlySet<DownloadPhase> = new Set(["queued", "downloading", "verifying"]);

/** Ollama's error text as a failure. Pure. */
export function failureOf(message: string): DownloadFailure {
    const text = message.toLowerCase();
    if (text.includes("digest mismatch") || text.includes("sha256")) return "checksum";
    if (text.includes("no space") || text.includes("disk")) return "disk";
    if (
        text.includes("does not exist") ||
        text.includes("not found") ||
        text.includes("401") ||
        text.includes("403")
    )
        return "not-found";
    return "registry";
}

/** Bytes arrived and expected so far, over every layer. Pure. */
export function progressOf(state: Pick<DownloadState, "layers">): {
    received: number;
    total: number;
} {
    const layers = Object.values(state.layers);
    return {
        received: layers.reduce((sum, layer) => sum + layer.completed, 0),
        total: layers.reduce((sum, layer) => sum + layer.total, 0)
    };
}

/**
 * Whether what arrived is what the Hub published: the weights layer is the
 * one whose digest is the file's SHA-256, or, with no hash published, the
 * largest layer; either way its size must be the file's. Pure.
 */
export function verifyArrival(
    state: Pick<DownloadState, "layers">,
    expected: Expected
): DownloadFailure | null {
    const entries = Object.entries(state.layers);
    if (entries.length === 0) return "size";
    if (expected.sha256) {
        const layer = state.layers[`sha256:${expected.sha256}`];
        if (!layer) return "checksum";
        return layer.total === expected.sizeBytes ? null : "size";
    }
    const largest = entries.reduce((best, entry) =>
        entry[1].total > best[1].total ? entry : best
    );
    // Without a hash, the size is all there is to compare: exact, as the Hub reports it.
    return largest[1].total === expected.sizeBytes ? null : "size";
}

function foldLine(state: DownloadState, line: string, expected: Expected): DownloadState {
    let parsed: {
        status?: unknown;
        digest?: unknown;
        total?: unknown;
        completed?: unknown;
        error?: unknown;
    };
    try {
        parsed = JSON.parse(line) as typeof parsed;
    } catch {
        return state;
    }
    if (typeof parsed !== "object" || parsed === null) return state;
    if (typeof parsed.error === "string")
        return { ...state, phase: "failed", code: failureOf(parsed.error) };
    if (parsed.status === "success") {
        const failed = verifyArrival(state, expected);
        return failed
            ? { ...state, phase: "failed", code: failed }
            : { ...state, phase: "done", code: null };
    }
    if (typeof parsed.status === "string" && parsed.status.startsWith("verifying")) {
        return { ...state, phase: "verifying", verified: true };
    }
    if (
        typeof parsed.digest === "string" &&
        /^sha256:[0-9a-f]{64}$/.test(parsed.digest) &&
        typeof parsed.total === "number" &&
        parsed.total > 0
    ) {
        const total = Math.floor(parsed.total);
        const completed =
            typeof parsed.completed === "number"
                ? Math.max(0, Math.min(Math.floor(parsed.completed), total))
                : 0;
        const before = state.layers[parsed.digest];
        // A resumed layer starts from what is on disk; a line never goes backwards.
        const layer = {
            total,
            completed: Math.max(completed, before && before.total === total ? before.completed : 0)
        };
        return {
            ...state,
            phase: "downloading",
            layers: { ...state.layers, [parsed.digest]: layer }
        };
    }
    if (state.phase === "queued" && typeof parsed.status === "string")
        return { ...state, phase: "downloading" };
    return state;
}

/**
 * The state after one event. An event that does not apply in the current
 * phase leaves it as it is: a pause of a finished download, a line after a
 * cancel, a resume of one still running. Pure.
 */
export function step(
    state: DownloadState,
    event: DownloadEvent,
    expected: Expected
): DownloadState {
    switch (event.type) {
        case "start":
            // Nothing is known until Ollama's first line.
            return state;
        case "line":
            return ACTIVE.has(state.phase) ? foldLine(state, event.line, expected) : state;
        case "pause":
            return ACTIVE.has(state.phase) ? { ...state, phase: "paused" } : state;
        case "resume":
            // A failed download resumes too: Ollama kept what arrived. One whose
            // bytes were wrong starts clean, since its layers are not wanted.
            if (state.phase === "paused") return { ...state, phase: "queued", code: null };
            if (state.phase === "failed") {
                const clean = state.code === "checksum" || state.code === "size";
                return {
                    ...state,
                    phase: "queued",
                    code: null,
                    verified: false,
                    layers: clean ? {} : state.layers
                };
            }
            return state;
        case "cancel":
            return state.phase === "done" ? state : { ...state, phase: "canceled" };
        case "ended":
            return ACTIVE.has(state.phase) ? { ...state, phase: "failed", code: "offline" } : state;
        case "fail":
            return ACTIVE.has(state.phase)
                ? { ...state, phase: "failed", code: event.code }
                : state;
    }
}

/** Room a disk needs beyond the file: the same margin the fit estimate keeps. */
export const DISK_MARGIN_BYTES = 1024 ** 3;

/**
 * Whether a server's disk takes one more download: its free space must hold
 * this file and what the downloads already under way there still have to
 * write, with a margin. Unknown free space is allowed - Ollama answers "no
 * space" itself, and that becomes a `disk` failure. Pure.
 */
export function admitDownload(input: {
    freeDiskBytes: number | undefined;
    sizeBytes: number;
    pendingBytes: number;
}): "disk" | null {
    if (input.freeDiskBytes === undefined) return null;
    const needed = input.sizeBytes * 1.05 + input.pendingBytes + DISK_MARGIN_BYTES;
    return input.freeDiskBytes >= needed ? null : "disk";
}

/** What downloads under way still have to write. Pure. */
export function pendingBytes(
    downloads: readonly { state: Pick<DownloadState, "phase" | "layers">; expected: Expected }[]
): number {
    return downloads.reduce((sum, entry) => {
        if (FINAL.has(entry.state.phase)) return sum;
        const { received } = progressOf(entry.state);
        return sum + Math.max(0, entry.expected.sizeBytes - received);
    }, 0);
}
