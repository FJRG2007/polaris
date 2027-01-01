/**
 * The line of deploys waiting on each server.
 *
 * It used to run strictly one at a time, so restarting twenty services from images
 * already on the server took twenty times as long as restarting one, with the
 * machine idle. Now what only starts containers runs beside others of its kind, as
 * many as the server has room for (`lanes.ts`), and everything else - a build above
 * all - still has the server to itself.
 *
 * Order is kept wherever it means something: two deploys of one service, and
 * anything around a database of the same environment, run in the order they were
 * asked for, so a service never comes up before the database deployed ahead of it.
 * Nothing waits forever: what runs alone is never overtaken.
 *
 * In this process, which is where every deploy starts.
 */

/** What a deploy that may run beside others is of. */
export interface Beside {
    /** The service or database: two deploys of one never overlap. */
    readonly id: string;
    readonly environmentId: string;
    readonly database: boolean;
}

interface Job {
    readonly run: () => Promise<void>;
    /** Null for one that has the server to itself. */
    readonly beside: Beside | null;
}

interface Line {
    readonly waiting: Job[];
    readonly running: Set<Job>;
    filling: boolean;
}

/** Whether two deploys may run at the same time. */
export function mayOverlap(one: Beside | null, other: Beside | null): boolean {
    if (!one || !other || one.id === other.id) return false;
    return one.environmentId !== other.environmentId || (!one.database && !other.database);
}

export class TargetQueue {
    private readonly lines = new Map<string, Line>();

    /** `room` says how many may run at once on a server. Asked only when something is
     *  running there and something else could start, so a lone deploy costs nothing. */
    public constructor(private readonly room: (targetId: string) => Promise<number>) {}

    public enqueue(targetId: string, run: () => Promise<void>, beside: Beside | null = null): void {
        let line = this.lines.get(targetId);
        if (!line) {
            line = { waiting: [], running: new Set(), filling: false };
            this.lines.set(targetId, line);
        }
        line.waiting.push({ run, beside });
        void this.fill(targetId, line);
    }

    /** The first one waiting that overlaps with everything running and everything
     *  ahead of it. */
    private next(line: Line): Job | undefined {
        return line.waiting.find(
            (job, at) =>
                [...line.running].every((other) => mayOverlap(job.beside, other.beside)) &&
                line.waiting.slice(0, at).every((other) => mayOverlap(job.beside, other.beside))
        );
    }

    private async fill(targetId: string, line: Line): Promise<void> {
        // Whoever is already filling sees what was just added or finished: it looks
        // at the line again after every wait.
        if (line.filling) return;
        line.filling = true;
        while (this.next(line)) {
            if (line.running.size > 0) {
                const room = await this.room(targetId).catch(() => 1);
                if (line.running.size > 0 && line.running.size >= room) break;
            }
            const job = this.next(line);
            if (!job) break;
            line.waiting.splice(line.waiting.indexOf(job), 1);
            line.running.add(job);
            void Promise.resolve()
                .then(job.run)
                .catch(() => undefined)
                .then(() => {
                    line.running.delete(job);
                    void this.fill(targetId, line);
                });
        }
        line.filling = false;
        if (line.running.size === 0 && line.waiting.length === 0 && this.lines.get(targetId) === line)
            this.lines.delete(targetId);
    }
}
