/**
 * The problems a person's model sources have right now, read where the
 * pickers are built. A source that is simply not connected is no problem;
 * one that is connected and listed nothing is, with its reason.
 *
 * Server-only.
 */

import { chatgptPlanAccountListings } from "@/lib/agents/plan-models";
import type { SourceProblem } from "@/lib/polar/source-problems";

/** The problems of each ChatGPT account, one per account that has one, named
 *  for the account. Never throws: a failed read is itself a problem of that source. */
export async function planProblemsFor(userId: string): Promise<SourceProblem[]> {
    try {
        return (await chatgptPlanAccountListings(userId)).flatMap((listing) =>
            listing.problem
                ? [{ source: "chatgpt-plan" as const, reason: listing.problem, account: listing.account.label, accountId: listing.account.id }]
                : []
        );
    } catch (error) {
        console.error("polar: the ChatGPT plan could not be read", error);
        return [{ source: "chatgpt-plan", reason: "failed" }];
    }
}
