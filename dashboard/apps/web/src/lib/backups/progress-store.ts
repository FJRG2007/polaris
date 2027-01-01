/**
 * Writes a running backup's progress onto its job.
 *
 * Bytes arrive many times a second; the job is written at most once per
 * `WRITE_EVERY_MS`, and a step is written at once. A failed write is dropped:
 * progress is a courtesy, and a backup must never fail because of how it was
 * reported.
 */

import { prisma } from "@polaris/db";
import { withStep, type ProgressStep, type Restored, type StepCode } from "./progress";

const WRITE_EVERY_MS = 1_500;

/** The size of the last copy that landed for a resource: what this one should weigh. */
export async function previousSize(resourceId: string): Promise<number | null> {
    const last = await prisma.backupJob
        .findFirst({
            where: { resourceId, type: "backup", status: "succeeded", bytes: { gt: 0 } },
            orderBy: { startedAt: "desc" },
            select: { bytes: true }
        })
        .catch(() => null);
    return last ? Number(last.bytes) : null;
}

export interface RunReporter {
    /** Something that happened, said as a code and the names it mentions. */
    step(code: StepCode, params?: Record<string, string | number>): void;
    /** Bytes the stage in progress has moved so far. */
    bytes(done: number): void;
    /** The stage is over: what it moved counts for good. */
    endStage(moved: number): void;
    /** What the whole run is now expected to move. */
    total(bytes: number | null): void;
    /** What a restore put back. */
    restored(report: Restored): void;
    /** Everything reported so far is written before this resolves. */
    flush(): Promise<void>;
}

export function reporterFor(jobId: string, expected: number | null): RunReporter {
    let steps: ProgressStep[] = [];
    let finished = 0;
    let current = 0;
    let totalBytes = expected;
    let restored: Restored | undefined;
    let lastWrite = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let chain: Promise<void> = Promise.resolve();

    const write = (): Promise<void> => {
        lastWrite = Date.now();
        const body = JSON.stringify({
            doneBytes: finished + current,
            totalBytes,
            steps,
            updatedAt: lastWrite,
            ...(restored ? { restored } : {})
        });
        chain = chain.then(() =>
            prisma.backupJob
                .update({ where: { id: jobId }, data: { progress: body }, select: { id: true } })
                .then(
                    () => undefined,
                    () => undefined
                )
        );
        return chain;
    };

    const soon = (): void => {
        if (timer) return;
        const wait = Math.max(0, WRITE_EVERY_MS - (Date.now() - lastWrite));
        timer = setTimeout(() => {
            timer = null;
            void write();
        }, wait);
        timer.unref?.();
    };

    return {
        step(code, params) {
            steps = withStep(steps, code, Date.now(), params);
            void write();
        },
        bytes(done) {
            current = done;
            soon();
        },
        endStage(moved) {
            finished += moved;
            current = 0;
            soon();
        },
        total(bytes) {
            totalBytes = bytes;
            soon();
        },
        restored(report) {
            restored = report;
            soon();
        },
        async flush() {
            if (timer) {
                clearTimeout(timer);
                timer = null;
            }
            await write();
        }
    };
}
