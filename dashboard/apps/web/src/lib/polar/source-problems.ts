/**
 * Why a source of models showed none, in a shape the screens can word: a
 * list that comes back empty because the provider said no is not the same as
 * a list that is empty because nothing is connected, and the reader is told
 * which. Pure: shared by the server (which finds them) and the pickers.
 */

import { z } from "zod";

export const PROBLEM_SOURCES = ["chatgpt-plan", "provider-keys", "agent-models"] as const;
export type ProblemSource = (typeof PROBLEM_SOURCES)[number];

/** `signed-out`: nothing usable stored, `expired`: the provider refused the
 *  sign-in, `unreachable`: the provider could not be reached, `failed`: it
 *  answered something that is not a list of models. */
export const PROBLEM_REASONS = ["signed-out", "expired", "unreachable", "failed"] as const;
export type ProblemReason = (typeof PROBLEM_REASONS)[number];

export const sourceProblemSchema = z.object({
    source: z.enum(PROBLEM_SOURCES),
    reason: z.enum(PROBLEM_REASONS),
    /** The account the problem is of, named as the pickers name it ("ChatGPT Team - name"). */
    account: z.string().optional(),
    /** The stored sign-in the problem is of, when it is of one. */
    accountId: z.string().optional()
});
export type SourceProblem = z.infer<typeof sourceProblemSchema>;

/** Whether signing in again is what fixes it. */
export function needsReconnect(problem: Pick<SourceProblem, "reason">): boolean {
    return problem.reason === "expired" || problem.reason === "signed-out";
}

/** Where "Reconnect" goes: the providers screen, opened on the sign-in of the
 *  login that expired when the source is one (the ChatGPT plan's Codex login). */
export function reconnectHref(problem: Pick<SourceProblem, "source">): string {
    const base = "/polar/settings/providers";
    return problem.source === "chatgpt-plan" ? `${base}?reconnect=CODEX_CHATGPT_AUTH` : base;
}

/** The problems a response carries, tolerating an answer from before they existed. Pure. */
export function readProblems(value: unknown): SourceProblem[] {
    const parsed = z.array(sourceProblemSchema).safeParse(value);
    return parsed.success ? parsed.data : [];
}
