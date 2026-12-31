/**
 * When a machine nobody uses is paused. Pure: the job reads the hypervisor and
 * the clock, this decides.
 *
 * A machine is in use while it spends CPU or moves traffic beyond what an idle
 * one does by itself (timers, address announcements), or while somebody works in
 * it through Polaris, which moves `activeAt` on directly.
 */

/** CPU above this share of one CPU is work. */
const BUSY_CPU = 0.05;
/** Traffic above this many bytes a minute is somebody talking to it. */
const BUSY_BYTES_PER_MINUTE = 8 * 1024;

/** Readings further apart than this say nothing about what happened between them. */
const LONGEST_GAP_SECONDS = 10 * 60;

export interface IdleReading {
    readonly at: Date;
    readonly cpuSeconds: number | null;
    readonly networkBytes: number | null;
}

export interface IdleState {
    /** The last reading, or null before the first. */
    readonly last: IdleReading | null;
    readonly activeAt: Date;
}

/** Whether the machine worked between two readings. */
export function wasBusy(before: IdleReading | null, now: IdleReading): boolean {
    if (!before) return true;
    const seconds = (now.at.getTime() - before.at.getTime()) / 1000;
    if (seconds <= 0 || seconds > LONGEST_GAP_SECONDS) return true;
    // A machine that reports neither cannot be called idle.
    if (now.cpuSeconds === null && now.networkBytes === null) return true;
    const cpu = (now.cpuSeconds ?? 0) - (before.cpuSeconds ?? 0);
    const bytes = (now.networkBytes ?? 0) - (before.networkBytes ?? 0);
    // Counters that went back belong to a machine that restarted in between.
    if (cpu < 0 || bytes < 0) return true;
    return cpu / seconds > BUSY_CPU || bytes / (seconds / 60) > BUSY_BYTES_PER_MINUTE;
}

/** What one reading changes: when it was last in use, and whether to pause it now. */
export function idleStep(state: IdleState, now: IdleReading, minutes: number): { activeAt: Date; pause: boolean } {
    const activeAt = wasBusy(state.last, now) ? now.at : state.activeAt;
    return { activeAt, pause: now.at.getTime() - activeAt.getTime() >= minutes * 60_000 };
}
