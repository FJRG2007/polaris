/**
 * What of a Code session is masked before it is drawn or exported: the live
 * view's masker, applied to the transcript, a permission request and the todo
 * list. Never applied to anything sent to the agent.
 *
 * Client-safe: no server imports.
 */

import type { Hunk } from "@/lib/polar/hunks";
import { scrubOutput } from "@/lib/polar/live/shape";
import type { SessionTodo } from "@/lib/agents/session-asks";
import type { PolarCodeEntry, PolarCodeThread } from "@/lib/polar/code";

/** What a masked value reads as. */
export const MASK_MARK = "[redacted]";

/** The same entry when it holds nothing to mask. */
export function maskEntry(entry: PolarCodeEntry): PolarCodeEntry {
    const text = scrubOutput(entry.text);
    const detail = scrubOutput(entry.detail);
    const input = entry.step ? scrubOutput(entry.step.input) : "";
    const output = entry.step ? scrubOutput(entry.step.output) : "";
    const same =
        text === entry.text &&
        detail === entry.detail &&
        (!entry.step || (input === entry.step.input && output === entry.step.output));
    if (same) return entry;
    return { ...entry, text, detail, ...(entry.step ? { step: { ...entry.step, input, output } } : {}) };
}

/** The same list when it holds nothing to mask. */
export function maskEntries(entries: readonly PolarCodeEntry[]): readonly PolarCodeEntry[] {
    const masked = entries.map(maskEntry);
    return masked.every((entry, index) => entry === entries[index]) ? entries : masked;
}

export function maskTodos(todos: readonly SessionTodo[]): readonly SessionTodo[] {
    const masked = todos.map((todo) => {
        const text = scrubOutput(todo.text);
        return text === todo.text ? todo : { ...todo, text };
    });
    return masked.every((todo, index) => todo === todos[index]) ? todos : masked;
}

/** The lines an edit's hunks draw. Split first, masked after: a hunk keeps its
 *  number, so what is kept of an edit is still what the person saw. */
export function maskHunks(hunks: readonly Hunk[]): readonly Hunk[] {
    let changed = false;
    const lines = (list: readonly string[]) =>
        list.map((line) => {
            const masked = scrubOutput(line);
            if (masked !== line) changed = true;
            return masked;
        });
    const masked = hunks.map((hunk) => ({
        ...hunk,
        removed: lines(hunk.removed),
        added: lines(hunk.added),
        before: lines(hunk.before),
        after: lines(hunk.after)
    }));
    return changed ? masked : hunks;
}

/** The thread as somebody who did not start the session receives it: nothing
 *  left to reveal. An edit whose two sides hold a secret is offered whole, with
 *  its masked detail, rather than hunk by hunk. */
export function maskThread(thread: PolarCodeThread): PolarCodeThread {
    const asked = thread.permission;
    const hunks = asked?.hunks ?? null;
    const secretHunks =
        hunks !== null &&
        [hunks.before ?? "", hunks.after].some((side) => scrubOutput(side) !== side);
    return {
        ...thread,
        entries: maskEntries(thread.entries),
        todos: maskTodos(thread.todos),
        permission: asked
            ? { ...asked, detail: scrubOutput(asked.detail), hunks: secretHunks ? null : hunks }
            : null,
        subagents: thread.subagents.map((node) => ({
            ...node,
            description: scrubOutput(node.description)
        }))
    };
}
