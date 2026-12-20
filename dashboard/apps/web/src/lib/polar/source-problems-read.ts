/**
 * The problems a person's model sources have right now, read where the
 * pickers are built. A source that is simply not connected is no problem;
 * one that is connected and listed nothing is, with its reason.
 *
 * Server-only.
 */

import { chatgptPlanListing } from "@/lib/agents/plan-models";
import type { SourceProblem } from "@/lib/polar/source-problems";

/** The ChatGPT plan's problem, if it has one. Never throws: a failed read is
 *  itself a problem of that source. */
export async function planProblemsFor(userId: string): Promise<SourceProblem[]> {
    try {
        const { problem } = await chatgptPlanListing(userId);
        return problem ? [{ source: "chatgpt-plan", reason: problem }] : [];
    } catch (error) {
        console.error("polar: the ChatGPT plan could not be read", error);
        return [{ source: "chatgpt-plan", reason: "failed" }];
    }
}
