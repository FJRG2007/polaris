/**
 * What Polaris knows about each repository's GitHub-hosted turn: whether its
 * group puts GitHub next, and which hosted jobs are running.
 */

// enigma: kept in memory, which the one dashboard process owns. A restart forgets
// it until the next pass reads the repository again.
const next = new Map<string, boolean>();
const running = new Map<string, Set<number>>();

export function hostedNext(key: string): boolean {
    return next.get(key) === true;
}

/** Returns whether the answer changed. */
export function setHostedNext(key: string, value: boolean): boolean {
    const changed = hostedNext(key) !== value;
    next.set(key, value);
    return changed;
}

export function noteHostedJob(key: string, jobId: number, live: boolean): void {
    const jobs = running.get(key) ?? new Set<number>();
    if (live) jobs.add(jobId);
    else jobs.delete(jobId);
    running.set(key, jobs);
}

export function hostedRunning(key: string): number {
    return running.get(key)?.size ?? 0;
}
