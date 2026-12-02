/**
 * The latest AMD and Intel card reading of each machine, as the metrics
 * collector last took it - the same way `gpu-live.ts` holds the NVIDIA cards,
 * and for the same reasons: kept by the one process that collects, on
 * globalThis so the routes that read it see the collector's copy, and dropped
 * when a machine stops answering rather than shown as still there.
 *
 * Cards are not fitted to a running machine, so the machine Polaris runs on
 * is read from `/sys` once and then once an hour; a server is read with its
 * probe, which runs anyway.
 */

import { readLocalDrm, type DrmReport } from "./drm";

export interface MachineDrm {
    readonly at: number;
    readonly report: DrmReport;
}

/** A reading older than this is a machine that stopped answering. */
const STALE_MS = 10 * 60_000;
/** How long the machine Polaris runs on keeps one reading of its cards. */
const LOCAL_FRESH_MS = 60 * 60_000;

const REGISTRY = Symbol.for("polaris.gpu.drm-live");

interface Held {
    machines: Map<string, MachineDrm>;
    local: { at: number; report: DrmReport | null } | null;
}

function held(): Held {
    const holder = globalThis as { [REGISTRY]?: Held };
    holder[REGISTRY] ??= { machines: new Map(), local: null };
    return holder[REGISTRY];
}

/** Forget every reading, for tests. */
export function resetDrmReadings(): void {
    const holder = globalThis as { [REGISTRY]?: Held };
    delete holder[REGISTRY];
}

/** Record a machine's cards. A report with none clears it, so a card taken out stops showing. */
export function recordMachineDrm(subjectId: string, report: DrmReport | null | undefined, now = Date.now()): MachineDrm | null {
    const machines = held().machines;
    if (!report || report.cards.length === 0) {
        machines.delete(subjectId);
        return null;
    }
    const entry: MachineDrm = { at: now, report };
    machines.set(subjectId, entry);
    return entry;
}

/** The machine's AMD and Intel cards as last read, or null for a machine without one. */
export function machineDrm(subjectId: string, now = Date.now()): DrmReport | null {
    const machines = held().machines;
    const entry = machines.get(subjectId);
    if (!entry) return null;
    if (now - entry.at > STALE_MS) {
        machines.delete(subjectId);
        return null;
    }
    return entry.report;
}

/** The machine Polaris runs on, from `/sys`, read at most once an hour. */
export async function readLocalDrmCached(now = Date.now()): Promise<DrmReport | null> {
    const state = held();
    if (state.local && now - state.local.at < LOCAL_FRESH_MS) return state.local.report;
    const report = await readLocalDrm().catch(() => null);
    state.local = { at: now, report };
    return report;
}
