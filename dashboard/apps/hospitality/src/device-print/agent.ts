/**
 * The loop that prints this device's tickets: ask the server for the jobs of
 * the printers plugged in here, send each, say how it went.
 *
 * Jobs go one at a time, in the order they were queued, so a kitchen ticket
 * never overtakes the one fired before it. A job is settled as printed only
 * after its last byte was accepted, as not-sent only when nothing left (the
 * queue retries it, or hands it to the backup printer), and as unknown when a
 * write broke halfway - the one case nobody may retry on their own.
 */

import type { Pairings } from "./pairings";
import { SendFailure, type FailReason } from "./transports";
import { fromBase64, sendToPrinter, type Environment } from "./send";

export type PrinterProblem = "paper-out" | "cover-open" | "error" | "offline" | "unreachable" | "not-a-printer";

export type SettleOutcome = { kind: "printed" } | { kind: "not-sent"; problem: PrinterProblem } | { kind: "unknown" };

export interface ClaimedJob {
    readonly id: string;
    readonly printerId: string;
    readonly payload: string;
}

export interface AgentDeps {
    claim(holder: string): Promise<ClaimedJob[]>;
    settle(holder: string, jobId: string, outcome: SettleOutcome): Promise<void>;
    pairings(): Pairings;
    env(): Environment;
}

/** How one job went, for the screen: printed, or the reason it did not. */
export type JobReport = { readonly printerId: string; readonly jobId: string } & ({ readonly ok: true } | { readonly ok: false; readonly reason: FailReason | "not-paired"; readonly outcome: "not-sent" | "unknown" });

/** The problem the server keeps for a printer that failed this way. */
export function problemFor(reason: FailReason | "not-paired"): PrinterProblem {
    return reason === "no-endpoint" ? "not-a-printer" : "unreachable";
}

/** One round: claim, send in order, settle each. Never throws for a printer's failure. */
export async function printRound(holder: string, deps: AgentDeps): Promise<JobReport[]> {
    const jobs = await deps.claim(holder);
    if (jobs.length === 0) return [];
    const pairings = deps.pairings();
    const env = deps.env();
    const reports: JobReport[] = [];
    for (const job of jobs) {
        const pairing = pairings[job.printerId];
        if (!pairing) {
            // This browser forgot the printer (storage cleared): nothing was sent.
            await deps.settle(holder, job.id, { kind: "not-sent", problem: "unreachable" }).catch(() => undefined);
            reports.push({ printerId: job.printerId, jobId: job.id, ok: false, reason: "not-paired", outcome: "not-sent" });
            continue;
        }
        try {
            await sendToPrinter(pairing, fromBase64(job.payload), env);
            await deps.settle(holder, job.id, { kind: "printed" }).catch(() => undefined);
            reports.push({ printerId: job.printerId, jobId: job.id, ok: true });
        } catch (caught) {
            // Anything that is not a SendFailure is unexpected: the ticket may be out, so it is never retried blind.
            const failure = caught instanceof SendFailure ? caught : new SendFailure("unknown", "disconnected");
            const outcome: SettleOutcome = failure.outcome === "unknown" ? { kind: "unknown" } : { kind: "not-sent", problem: problemFor(failure.reason) };
            await deps.settle(holder, job.id, outcome).catch(() => undefined);
            reports.push({ printerId: job.printerId, jobId: job.id, ok: false, reason: failure.reason, outcome: failure.outcome });
        }
    }
    return reports;
}
