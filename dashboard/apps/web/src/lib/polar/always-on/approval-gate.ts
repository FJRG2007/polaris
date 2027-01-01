/**
 * A turn nobody is watching, under the rules a chat keeps: a call that would
 * show a card in Chat is held for the person instead of run, and the turn goes
 * on without it. Pure but for what `hold` does.
 */

import type { ToolSet } from "ai";

type Verdict = string | { type?: string } | undefined;
type ApprovalRule =
    string | ((input: unknown, options: { messages: [] }) => Verdict | Promise<Verdict>);

export const HELD_TEXT =
    "Not run yet: it waits for the person to approve it. Carry on with everything that does not need it, and say at the end that it is waiting.";

/** Whether the chat's own approval of this call would ask. A rule that cannot
 *  be read counts as asking. */
export async function asksFor(rule: unknown, input: unknown): Promise<boolean> {
    if (rule === undefined) return false;
    try {
        const value = rule as ApprovalRule;
        const verdict = typeof value === "function" ? await value(input, { messages: [] }) : value;
        const kind = typeof verdict === "string" ? verdict : verdict?.type;
        return kind !== "approved" && kind !== "not-applicable" && kind !== undefined;
    } catch {
        return true;
    }
}

export function withHeldApproval(
    tools: ToolSet,
    approvals: Readonly<Record<string, unknown>>,
    hold: (tool: string, input: unknown) => Promise<void>
): ToolSet {
    const out: ToolSet = {};
    for (const [name, entry] of Object.entries(tools)) {
        const run = entry.execute;
        if (!run) {
            out[name] = entry;
            continue;
        }
        out[name] = {
            ...entry,
            execute: async (input: unknown, options: never) => {
                if (await asksFor(approvals[name], input)) {
                    await hold(name, input);
                    return { ok: false, text: HELD_TEXT };
                }
                return run(input as never, options);
            }
        } as ToolSet[string];
    }
    return out;
}
