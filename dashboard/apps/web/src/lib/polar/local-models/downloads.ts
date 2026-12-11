/**
 * Hugging Face downloads onto the deployment's model servers: LM Studio's
 * download manager, with progress, pause, resume and cancel.
 *
 * A download is Ollama pulling `hf.co/<repo>:<quant>` (`download.ts` is its
 * state machine), streamed here and kept in a row, so a restart of the
 * dashboard shows it paused rather than forgetting it, and Resume continues
 * from the layers Ollama kept. The size and hash a download is checked against
 * are read from the Hub by the server, never taken from the browser. A server
 * takes a download only while its free disk holds it and every download
 * already under way there (`admitDownload`).
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { engineFetch } from "@/lib/polar/server-models/transport";
import { engineOn, serverHardwareOf } from "@/lib/polar/server-models/service";
import * as machine from "./download";
import * as hf from "./hf";
import { hfRepo } from "./hf-service";

/** How often progress is written to the row while bytes arrive. */
const SAVE_EVERY_MS = 5_000;
/** Downloads one server runs at once; more wait their turn as queued. */
export const PARALLEL_PER_SERVER = 2;
/** Downloads one server keeps listed. */
const LISTED = 50;

export type DownloadRefusal =
    | "absent"
    | "unreachable"
    | "not-found"
    | "blocked"
    | "disk"
    | "busy"
    | "rate-limited"
    | "unavailable";

interface Entry {
    rowId: string;
    engineId: string;
    ref: string;
    expected: machine.Expected;
    state: machine.DownloadState;
    controller: AbortController | null;
    savedAt: number;
    /** Where the automatic resume of a dropped stream stands. */
    retry?: machine.RetryState;
}

interface Registry {
    entries: Map<string, Entry>;
}

const REGISTRY = Symbol.for("polaris.polar.local-models.downloads");

function registry(): Registry {
    const holder = globalThis as { [REGISTRY]?: Registry };
    holder[REGISTRY] ??= { entries: new Map() };
    return holder[REGISTRY];
}

const keyOf = (engineId: string, ref: string) => `${engineId}\n${ref}`;

async function save(entry: Entry, force = false): Promise<void> {
    const now = Date.now();
    if (!force && now - entry.savedAt < SAVE_EVERY_MS) return;
    entry.savedAt = now;
    const { received } = machine.progressOf(entry.state);
    await prisma.polarModelDownload
        .update({
            where: { id: entry.rowId },
            data: {
                phase: entry.state.phase,
                receivedBytes: BigInt(Math.max(0, Math.round(received))),
                code: entry.state.code
            }
        })
        .catch(() => undefined);
}

function apply(entry: Entry, event: machine.DownloadEvent): boolean {
    const before = entry.state.phase;
    entry.state = machine.step(entry.state, event, entry.expected);
    return entry.state.phase !== before;
}

/** Read one pull's stream into its entry until it ends, then start the next queued one. */
async function run(entry: Entry): Promise<void> {
    const controller = new AbortController();
    entry.controller = controller;
    const startedAt = machine.progressOf(entry.state).received;
    try {
        const response = await engineFetch(entry.engineId)("http://engine/api/pull", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ model: entry.ref, stream: true }),
            signal: controller.signal
        });
        if (!response.ok || !response.body) {
            const body = await response.text().catch(() => "");
            apply(entry, {
                type: "line",
                line:
                    body ||
                    JSON.stringify({ error: response.status === 404 ? "not found" : "registry" })
            });
            if (machine.ACTIVE.has(entry.state.phase))
                apply(entry, {
                    type: "fail",
                    code: response.status === 404 ? "not-found" : "registry"
                });
            return;
        }
        const decoder = new TextDecoder();
        let buffered = "";
        for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
            buffered += decoder.decode(chunk, { stream: true });
            let newline = buffered.indexOf("\n");
            while (newline >= 0) {
                const changed = apply(entry, { type: "line", line: buffered.slice(0, newline) });
                buffered = buffered.slice(newline + 1);
                newline = buffered.indexOf("\n");
                await save(entry, changed);
            }
            if (buffered.length > 1_000_000) buffered = "";
        }
        if (buffered.trim()) apply(entry, { type: "line", line: buffered });
        apply(entry, { type: "ended" });
    } catch {
        // A pause or a cancel aborts on purpose; anything else broke the stream.
        if (!controller.signal.aborted) apply(entry, { type: "ended" });
    } finally {
        entry.controller = null;
        if (
            entry.state.phase === "failed" &&
            (entry.state.code === "checksum" || entry.state.code === "size")
        ) {
            // What arrived is not what the Hub published: never leave it as a model.
            await removeFromServer(entry.engineId, entry.ref);
        }
        if (entry.state.phase === "canceled") {
            registry().entries.delete(keyOf(entry.engineId, entry.ref));
            await prisma.polarModelDownload
                .deleteMany({ where: { id: entry.rowId } })
                .catch(() => undefined);
        } else {
            await save(entry, true);
        }
        if (
            entry.state.phase === "failed" &&
            entry.state.code === "offline" &&
            !controller.signal.aborted
        ) {
            retryLater(entry, machine.progressOf(entry.state).received > startedAt);
        } else if (entry.state.phase === "done") {
            entry.retry = undefined;
        }
        void startQueued(entry.engineId);
    }
}

async function removeFromServer(engineId: string, ref: string): Promise<void> {
    await engineFetch(engineId)("http://engine/api/delete", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: ref }),
        signal: AbortSignal.timeout(8_000)
    }).catch(() => null);
}

function running(engineId: string): Entry[] {
    return [...registry().entries.values()].filter(
        (entry) => entry.engineId === engineId && entry.controller !== null
    );
}

/** Start queued downloads on a server while it has room for them. */
async function startQueued(engineId: string): Promise<void> {
    const waiting = [...registry().entries.values()].filter(
        (entry) =>
            entry.engineId === engineId &&
            entry.state.phase === "queued" &&
            entry.controller === null
    );
    for (const entry of waiting) {
        if (running(engineId).length >= PARALLEL_PER_SERVER) return;
        void run(entry);
    }
}

/**
 * Start downloading one quantization of a Hub repository onto a server. The
 * repository is read again here, so the size, hash and whether it can be
 * downloaded are the Hub's, not the request's.
 */
export async function startDownload(
    actorId: string,
    serverId: string,
    repoId: unknown,
    quantName: unknown
): Promise<DownloadRefusal | null> {
    const engine = await engineOn(serverId);
    if (!engine || engine.status !== "running") return "absent";
    const repo = await hfRepo(actorId, repoId, "gguf");
    if (repo === "not-found" || repo === "rate-limited" || repo === "unavailable") return repo;
    const quant = repo.quants.find((entry) => entry.quant === quantName);
    if (!quant) return "not-found";
    const ref = hf.ollamaRef(repo, quant);
    if (!ref || quant.files.length !== 1) return "blocked";
    const file = quant.files[0]!;
    const state = registry();
    const existing = state.entries.get(keyOf(engine.id, ref));
    if (existing && existing.state.phase !== "failed" && existing.state.phase !== "paused")
        return null;
    const hardware = await serverHardwareOf(serverId);
    const others = [...state.entries.values()].filter(
        (entry) => entry.engineId === engine.id && entry !== existing
    );
    const refusal = machine.admitDownload({
        freeDiskBytes: hardware?.freeDiskBytes,
        sizeBytes: file.sizeBytes + (repo.projector?.sizeBytes ?? 0),
        pendingBytes: machine.pendingBytes(others)
    });
    if (refusal) return refusal;
    if (existing) return resumeEntry(existing);
    const expected: machine.Expected = { sizeBytes: file.sizeBytes, sha256: file.sha256 };
    const row = await prisma.polarModelDownload.upsert({
        where: { engineId_ref: { engineId: engine.id, ref } },
        create: {
            engineId: engine.id,
            ref,
            repo: repo.id,
            quant: quant.quant,
            sizeBytes: BigInt(file.sizeBytes),
            sha256: file.sha256,
            startedById: actorId
        },
        update: {
            phase: "queued",
            code: null,
            sizeBytes: BigInt(file.sizeBytes),
            sha256: file.sha256,
            startedById: actorId
        },
        select: { id: true }
    });
    const entry: Entry = {
        rowId: row.id,
        engineId: engine.id,
        ref,
        expected,
        state: machine.DOWNLOAD_START,
        controller: null,
        savedAt: 0
    };
    state.entries.set(keyOf(engine.id, ref), entry);
    await save(entry, true);
    void startQueued(engine.id);
    return null;
}

/** Resume a dropped download by itself after a wait, unless it was paused, canceled or resumed meanwhile. */
function retryLater(entry: Entry, progressed: boolean): void {
    const next = machine.nextRetry(entry.retry ?? machine.RETRY_START, progressed);
    if (!next) {
        entry.retry = undefined;
        return;
    }
    entry.retry = next.state;
    const timer = setTimeout(() => {
        const still = registry().entries.get(keyOf(entry.engineId, entry.ref)) === entry;
        if (
            still &&
            entry.state.phase === "failed" &&
            entry.state.code === "offline" &&
            entry.controller === null
        )
            resumeEntry(entry);
    }, next.waitMs);
    timer.unref?.();
}

function resumeEntry(entry: Entry): null {
    apply(entry, { type: "resume" });
    void save(entry, true);
    void startQueued(entry.engineId);
    return null;
}

/** The entry for a row, rebuilt from the row after a restart. */
async function entryFor(engineId: string, ref: string): Promise<Entry | null> {
    const held = registry().entries.get(keyOf(engineId, ref));
    if (held) return held;
    const row = await prisma.polarModelDownload.findUnique({
        where: { engineId_ref: { engineId, ref } },
        select: { id: true, sizeBytes: true, sha256: true, phase: true, code: true }
    });
    if (!row) return null;
    const phase = (machine.DOWNLOAD_PHASES as readonly string[]).includes(row.phase)
        ? (row.phase as machine.DownloadPhase)
        : "paused";
    // A row left mid-download by a restart is paused: nothing streams it now.
    const state: machine.DownloadState = {
        ...machine.DOWNLOAD_START,
        phase: machine.ACTIVE.has(phase) ? "paused" : phase,
        code: (machine.DOWNLOAD_FAILURES as readonly string[]).includes(row.code ?? "")
            ? (row.code as machine.DownloadFailure)
            : null
    };
    const entry: Entry = {
        rowId: row.id,
        engineId,
        ref,
        expected: { sizeBytes: Number(row.sizeBytes), sha256: row.sha256 },
        state,
        controller: null,
        savedAt: 0
    };
    registry().entries.set(keyOf(engineId, ref), entry);
    return entry;
}

/** Pause, resume or cancel one download. */
export async function controlDownload(
    serverId: string,
    ref: unknown,
    step: "pause" | "resume" | "cancel"
): Promise<DownloadRefusal | null> {
    if (!hf.isHfRef(ref)) return "not-found";
    const engine = await engineOn(serverId);
    if (!engine) return "absent";
    const entry = await entryFor(engine.id, ref);
    if (!entry) return "not-found";
    if (step === "resume") {
        if (entry.state.phase !== "paused" && entry.state.phase !== "failed") return null;
        if (engine.status !== "running") return "absent";
        const hardware = await serverHardwareOf(serverId);
        const others = [...registry().entries.values()].filter(
            (other) => other.engineId === engine.id && other !== entry
        );
        const { received } = machine.progressOf(entry.state);
        const refusal = machine.admitDownload({
            freeDiskBytes: hardware?.freeDiskBytes,
            sizeBytes: Math.max(0, entry.expected.sizeBytes - received),
            pendingBytes: machine.pendingBytes(others)
        });
        if (refusal) return refusal;
        return resumeEntry(entry);
    }
    apply(entry, { type: step });
    if (entry.controller) {
        // The stream's own end writes the row (and, for a cancel, removes it).
        entry.controller.abort();
        return null;
    }
    if (step === "cancel") {
        registry().entries.delete(keyOf(engine.id, entry.ref));
        await prisma.polarModelDownload.deleteMany({ where: { id: entry.rowId } });
        return null;
    }
    await save(entry, true);
    return null;
}

export interface DownloadView {
    readonly ref: string;
    readonly repo: string;
    readonly quant: string;
    readonly phase: machine.DownloadPhase;
    readonly code: machine.DownloadFailure | null;
    readonly receivedBytes: number;
    readonly sizeBytes: number;
    readonly verified: boolean;
    readonly checked: boolean;
}

/** One server's downloads, newest first; a finished one is listed until it is cleared by the next. */
export async function downloadsOn(engineId: string): Promise<DownloadView[]> {
    const found = await prisma.polarModelDownload.findMany({
        where: { engineId },
        orderBy: { updatedAt: "desc" },
        take: LISTED,
        select: {
            ref: true,
            repo: true,
            quant: true,
            phase: true,
            code: true,
            receivedBytes: true,
            sizeBytes: true,
            sha256: true
        }
    });
    const held = registry().entries;
    return found.map((row) => {
        const live = held.get(keyOf(engineId, row.ref));
        const stored = (machine.DOWNLOAD_PHASES as readonly string[]).includes(row.phase)
            ? (row.phase as machine.DownloadPhase)
            : "paused";
        const phase = live ? live.state.phase : machine.ACTIVE.has(stored) ? "paused" : stored;
        const received = live ? machine.progressOf(live.state).received : Number(row.receivedBytes);
        const code = live
            ? live.state.code
            : (machine.DOWNLOAD_FAILURES as readonly string[]).includes(row.code ?? "")
              ? (row.code as machine.DownloadFailure)
              : null;
        return {
            ref: row.ref,
            repo: row.repo,
            quant: row.quant,
            phase,
            code,
            receivedBytes: Math.min(received, Number(row.sizeBytes) || received),
            sizeBytes: Number(row.sizeBytes),
            verified: live?.state.verified ?? phase === "done",
            checked: row.sha256 !== null
        };
    });
}

/** Clear a finished or failed download from the list. */
export async function clearDownload(
    serverId: string,
    ref: unknown
): Promise<DownloadRefusal | null> {
    if (!hf.isHfRef(ref)) return "not-found";
    const engine = await engineOn(serverId);
    if (!engine) return "absent";
    const live = registry().entries.get(keyOf(engine.id, ref));
    if (live && machine.ACTIVE.has(live.state.phase)) return "busy";
    registry().entries.delete(keyOf(engine.id, ref));
    await prisma.polarModelDownload.deleteMany({
        where: { engineId: engine.id, ref, phase: { in: ["done", "failed", "paused", "canceled"] } }
    });
    return null;
}

/** Every download of an engine stopped and forgotten, when its server is turned off. */
export async function forgetDownloads(engineId: string): Promise<void> {
    for (const [key, entry] of registry().entries) {
        if (entry.engineId !== engineId) continue;
        entry.controller?.abort();
        registry().entries.delete(key);
    }
    await prisma.polarModelDownload.deleteMany({ where: { engineId } }).catch(() => undefined);
}
