/**
 * The problems a person's model sources have right now, read where the
 * pickers are built. A source that is simply not connected is no problem;
 * one that is connected and listed nothing is, with its reason.
 *
 * Server-only.
 */

import { chatgptPlanAccountListings } from "@/lib/agents/plan-models";
import { claudeAccountsServed, claudeProblemsOf } from "@/lib/polar/claude-subscription/accounts";
import type { SourceProblem } from "@/lib/polar/source-problems";

/** The problems of each plan account (ChatGPT and Claude), one per account that
 *  has one, named for the account. Never throws: a failed read is itself a problem of that source. */
export async function planProblemsFor(userId: string): Promise<SourceProblem[]> {
    const [chatgpt, claude] = await Promise.all([chatgptProblemsFor(userId), claudeProblemsFor(userId)]);
    return [...chatgpt, ...claude];
}

/** The problem of each Claude account that has one. Never throws. */
async function claudeProblemsFor(userId: string): Promise<SourceProblem[]> {
    return claudeProblemsOf(await claudeAccountsServed(userId));
}

async function chatgptProblemsFor(userId: string): Promise<SourceProblem[]> {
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
