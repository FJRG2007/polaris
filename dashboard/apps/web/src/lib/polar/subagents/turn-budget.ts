/**
 * The subagent budget of one chat turn: the person's prompt read for a
 * ceiling, their size guideline, how many may run at once, and when that
 * prompt was sent - starts from then on count against its ceiling, so the
 * turns a `/goal` sends itself keep the budget of the prompt that set it. Any
 * other turn (a new prompt, an answer asked for again) counts from now.
 *
 * Server-only.
 */

import type { UIMessage, UIMessageChunk } from "ai";
import { prisma } from "@polaris/db";
import { goalTurnOf } from "@/lib/polar/goals";
import { polarPreferences } from "@/lib/polar/preferences";
import {
    AGENTS_AT_ONCE_DEFAULT,
    BUDGET_PART,
    effectiveBudget,
    type AgentBudget,
    type BudgetPart
} from "@/lib/polar/subagents/sizing";

export interface TurnBudget {
    budget: AgentBudget;
    since: Date;
    maxAgents: number;
}

/** The newest message the person typed: a turn a goal sent itself is not one. */
export function personPrompt(messages: readonly UIMessage[]): UIMessage | null {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
        const message = messages[index]!;
        if (message.role !== "user" || goalTurnOf(message) === "continue") continue;
        return message;
    }
    return null;
}

/** All the text parts of a message, joined. */
export function messageText(message: UIMessage | null): string {
    if (!message) return "";
    return message.parts
        .flatMap((part) => (part.type === "text" && "text" in part ? [part.text] : []))
        .join("\n");
}

export async function turnBudget(
    userId: string,
    threadId: string,
    messages: readonly UIMessage[],
    now: Date = new Date()
): Promise<TurnBudget> {
    const prompt = personPrompt(messages);
    const continues = goalTurnOf(messages.at(-1)) === "continue";
    const [settings, stored] = await Promise.all([
        polarPreferences(userId).catch(() => null),
        continues && prompt?.id
            ? prisma.polarMessage
                  .findFirst({ where: { id: prompt.id, threadId }, select: { createdAt: true } })
                  .catch(() => null)
            : Promise.resolve(null)
    ]);
    return {
        budget: effectiveBudget({ prompt: messageText(prompt), setting: settings?.workflowSize ?? null }),
        since: stored?.createdAt ?? now,
        maxAgents: settings?.maxConcurrentAgents ?? AGENTS_AT_ONCE_DEFAULT
    };
}

/** The answer's stream with the budget part right after its start, so the
 *  counter over the composer knows the budget while the answer streams. */
export function withBudgetPart(turn: TurnBudget): TransformStream<UIMessageChunk, UIMessageChunk> {
    let sent = false;
    const part: BudgetPart = { ...turn.budget, since: turn.since.getTime() };
    return new TransformStream({
        transform(chunk, controller) {
            controller.enqueue(chunk);
            if (!sent && chunk.type === "start") {
                sent = true;
                controller.enqueue({ type: BUDGET_PART, data: part } as UIMessageChunk);
            }
        }
    });
}
