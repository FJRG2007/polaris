/**
 * Why a source of models showed none, in a shape the screens can word: a
 * list that comes back empty because the provider said no is not the same as
 * a list that is empty because nothing is connected, and the reader is told
 * which. Pure: shared by the server (which finds them) and the pickers.
 */

import { z } from "zod";

export const PROBLEM_SOURCES = ["chatgpt-plan", "claude-subscription", "provider-keys", "agent-models"] as const;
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

/** The agent variable of the stored login a source's problem is about. */
const SIGNIN_OF_SOURCE: Readonly<Partial<Record<ProblemSource, string>>> = {
    "chatgpt-plan": "CODEX_CHATGPT_AUTH",
    "claude-subscription": "CLAUDE_CODE_OAUTH_TOKEN"
};

/** Where "Reconnect" goes: the providers screen, opened on the sign-in of the
 *  login that expired when the source is one (the ChatGPT plan's Codex login,
 *  the Claude subscription's token), on the very account's row when the problem
 *  names one. */
export function reconnectHref(problem: Pick<SourceProblem, "source"> & { accountId?: string }): string {
    const base = "/polar/settings/providers";
    const env = SIGNIN_OF_SOURCE[problem.source];
    if (!env) return base;
    return `${base}?reconnect=${env}${problem.accountId ? `&account=${encodeURIComponent(problem.accountId)}` : ""}`;
}

/** The stored sign-in row a Reconnect link opens: the very account's row when the
 *  link names one that still exists (of that sign-in), else the first row of the
 *  sign-in. Pure. */
export function reconnectRowFor<Row extends { id: string; provider: string }>(
    rows: readonly Row[],
    slug: string | undefined,
    account: string | null | undefined
): Row | undefined {
    if (!slug) return undefined;
    const ofSignin = rows.filter((row) => row.provider === slug);
    return (account ? ofSignin.find((row) => row.id === account) : undefined) ?? ofSignin[0];
}

/** The problems a response carries, tolerating an answer from before they existed. Pure. */
export function readProblems(value: unknown): SourceProblem[] {
    const parsed = z.array(sourceProblemSchema).safeParse(value);
    return parsed.success ? parsed.data : [];
}
