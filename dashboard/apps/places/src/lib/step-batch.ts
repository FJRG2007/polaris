/**
 * Steps for one device made together where that cannot change what is accepted,
 * so they reach the device as one request (`drivers/write-batch.ts`).
 *
 * Server-only.
 */

import { inOrder } from "./drivers/write-batch";

/** Switching, a light's settings and the indicator: none is checked against what
 *  the step before it changed. A climate's temperature depends on its mode, so
 *  those still wait for each other. */
const TOGETHER: ReadonlySet<string> = new Set([
    "turn-on",
    "turn-off",
    "set-brightness",
    "set-color-temp",
    "set-color"
]);

export function goesTogether(step: { action: string; command?: unknown }): boolean {
    if (TOGETHER.has(step.action)) return true;
    const command = step.command as { setting?: unknown } | undefined;
    return step.action === "set-option" && command?.setting === "indicator";
}

/** Run one device's steps, in order. Throws the first refusal. */
export async function actInOrder<Step extends { action: string; command?: unknown }>(
    steps: readonly Step[],
    act: (step: Step) => Promise<unknown>
): Promise<void> {
    if (!steps.every(goesTogether)) {
        for (const step of steps) await act(step);
        return;
    }
    const results = await inOrder(steps.map((step) => () => act(step)));
    for (const result of results) if (result.status === "rejected") throw result.reason;
}
