/**
 * Where the update timing lives: one row in the settings table, so the start of
 * a run survives the dashboard being replaced halfway through it - which every
 * update does - and the history is the same for every container serving.
 */

import { getSetting, swapSetting } from "@/lib/setting-store";
import {
    estimateUpdateMs,
    parseUpdateTiming,
    settleUpdateTiming,
    updaterWriting,
    updateRunActive,
    updateUnderway,
    type RunOutcome,
    type UpdateRunTiming,
    type UpdateTiming
} from "@/lib/update-timing";

const TIMING_KEY = "updates.timing";

/** Conditional writes lost to another container are read again this often. */
const ATTEMPTS = 3;

function runningBuild(): string | null {
    return (process.env.POLARIS_BUILD_SHA ?? "").trim() || null;
}

/** Rewrite the row from what it holds now; a lost race reads it again. */
async function change(next: (timing: UpdateTiming) => UpdateTiming | null): Promise<UpdateTiming> {
    for (let attempt = 0; ; attempt += 1) {
        const raw = await getSetting(TIMING_KEY);
        const timing = parseUpdateTiming(raw);
        const changed = next(timing);
        if (!changed) return timing;
        if (await swapSetting(TIMING_KEY, raw, JSON.stringify(changed))) return changed;
        if (attempt + 1 >= ATTEMPTS) return timing;
    }
}

/**
 * Start an update unless one is already going, in which case the caller is told
 * it "started": it attaches to the running one, and no second updater is run
 * (the host command removes the first one's container, mid-update).
 *
 * The claim is a compare-and-swap on the timing row, taken before anything slow,
 * so it holds across the dashboard being replaced and between two containers. A
 * start that does not happen gives it back.
 */
export async function runUpdateOnce<T extends string>(
    outcome: RunOutcome | null,
    start: () => Promise<T>
): Promise<T | "started"> {
    const startedAt = Date.now();
    if (!(await claimRun(outcome, startedAt))) return "started";
    let trigger: T | undefined;
    try {
        trigger = await start();
        return trigger;
    } finally {
        if (trigger !== "started") await releaseRun(startedAt).catch(() => undefined);
    }
}

async function claimRun(outcome: RunOutcome | null, now: number): Promise<boolean> {
    for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
        const raw = await getSetting(TIMING_KEY);
        const stored = parseUpdateTiming(raw);
        const timing = settleUpdateTiming(stored, runningBuild(), outcome, now) ?? stored;
        if (timing.run && updateRunActive(timing.run, outcome, now)) return false;
        if (updaterWriting(outcome, now)) return false;
        const claimed = { ...timing, run: { startedAt: now, from: runningBuild() } };
        if (await swapSetting(TIMING_KEY, raw, JSON.stringify(claimed))) return true;
    }
    return false;
}

async function releaseRun(startedAt: number): Promise<void> {
    await change((timing) =>
        timing.run?.startedAt === startedAt ? { ...timing, run: null } : null
    );
}

/**
 * Close the run if it has landed or failed, and say what is still running.
 * Called by everything that polls during an update and by the watcher's tick,
 * so an update nobody watched is measured too.
 */
export async function currentUpdateRun(outcome: RunOutcome | null): Promise<UpdateRunTiming | null> {
    const now = Date.now();
    const timing = await change((stored) => settleUpdateTiming(stored, runningBuild(), outcome, now));
    if (!timing.run || !updateRunActive(timing.run, outcome, now)) return null;
    return { startedAt: timing.run.startedAt, estimateMs: estimateUpdateMs(timing.history) };
}

/** Asked on every `/api/version`, so read at most this often per container. */
const UNDERWAY_MEMO_MS = 5_000;
/** The probe that reads it must answer even with the database gone: past this, "no". */
const UNDERWAY_WAIT_MS = 400;
let underway: { readonly at: number; readonly value: boolean } | null = null;

/**
 * Whether an update is under way, for the tabs (`/api/version`). Never throws and
 * never waits on a database that does not answer - the same route tells a tab
 * whether Polaris answers at all.
 */
export async function updateUnderwayNow(now = Date.now()): Promise<boolean> {
    if (underway && now - underway.at < UNDERWAY_MEMO_MS) return underway.value;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), UNDERWAY_WAIT_MS);
    });
    const read = getSetting(TIMING_KEY)
        .then((raw) => updateUnderway(parseUpdateTiming(raw), runningBuild(), now))
        .catch(() => false);
    const value = await Promise.race([read, late]).finally(() => clearTimeout(timer));
    underway = { at: now, value };
    return value;
}

/** Forget the memo, for tests. */
export function resetUpdateUnderway(): void {
    underway = null;
}
