/**
 * What each turn of a Code conversation changed: the files its edit, write and
 * delete steps name, placed under the turn's last block.
 */

import { verbOfStep, type CodeToolStep } from "@/lib/polar/code-steps";

/** A block of the thread, as much of it as this reads. */
export type TurnBlock =
    | { readonly kind: "message"; readonly entry: { readonly role: string } }
    | {
          readonly kind: "actions";
          readonly entries: readonly { readonly step?: CodeToolStep }[];
      };

const CHANGES = new Set(["edit", "write", "delete"]);

/**
 * The changed files of every finished turn, keyed by the position of its last
 * block. `running` says the last turn is still going, so it has no card yet.
 */
export function turnChanges(
    blocks: readonly TurnBlock[],
    running: boolean
): Map<number, string[]> {
    const found = new Map<number, string[]>();
    let files = new Set<string>();
    const close = (last: number) => {
        if (files.size > 0) found.set(last, [...files]);
        files = new Set();
    };
    blocks.forEach((block, index) => {
        if (block.kind === "message") {
            if (block.entry.role === "user") close(index - 1);
            return;
        }
        for (const { step } of block.entries) {
            if (!step || step.state !== "done" || !CHANGES.has(verbOfStep(step))) continue;
            // Only a path names a file; a patch or JSON input does not.
            const path = step.input.trim();
            if (path && !path.startsWith("{") && !path.startsWith("[") && !path.includes("\n"))
                files.add(path);
        }
    });
    if (!running) close(blocks.length - 1);
    return found;
}
