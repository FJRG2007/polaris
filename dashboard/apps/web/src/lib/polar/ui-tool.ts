/**
 * The tool Polar lays an answer out with (`ui-tree.ts`). It changes nothing,
 * so it never asks for an approval. Its answer says what was drawn and what
 * was dropped, so a model that wrote a node wrong learns it at once instead of
 * the person seeing a hole.
 *
 * Offered only to a turn whose question reads like one a layout helps
 * (`wantsLayout`), and findable through `find_tools` on any other: its
 * definition is small, but a turn that has no use for it does not pay for it.
 *
 * Server-only by use.
 */

import { tool, type ToolSet } from "ai";
import type { CatalogEntry } from "@/lib/polar/tool-relevance";
import { polarInputSchema } from "@/lib/polar/tool-input";
import { RENDER_UI_TOOL, UI_TREE_GUIDE, readUiTree, renderUiInputSchema } from "@/lib/polar/ui-tree";

/** How it is listed for `find_tools`. */
export const RENDER_UI_ENTRY = {
    name: RENDER_UI_TOOL,
    description:
        "Lay out an answer with Polaris components: cards, lists, tables, charts, key-value pairs, progress, buttons and forms.",
    category: "polaris"
} as const satisfies CatalogEntry;

/** Counts the nodes of a tree as it was written, before any is dropped. */
function written(nodes: readonly unknown[]): number {
    let count = 0;
    for (const node of nodes) {
        count += 1;
        const children = (node as { c?: unknown } | null)?.c;
        if (Array.isArray(children)) count += written(children);
    }
    return count;
}

function drawn(nodes: readonly { c?: readonly unknown[] }[]): number {
    let count = 0;
    for (const node of nodes) count += 1 + (node.c ? drawn(node.c as { c?: unknown[] }[]) : 0);
    return count;
}

export function polarUiTools(): ToolSet {
    return {
        [RENDER_UI_TOOL]: tool({
            description: UI_TREE_GUIDE,
            inputSchema: polarInputSchema(renderUiInputSchema),
            async execute(input) {
                const tree = readUiTree(input);
                if (!tree) {
                    return { ok: false, text: "Nothing could be drawn: every node was malformed or of an unknown kind." };
                }
                const all = written((input as { n: unknown[] }).n);
                const kept = drawn(tree.n as { c?: unknown[] }[]);
                return {
                    ok: true,
                    text:
                        kept < all
                            ? `Shown to the person; ${all - kept} malformed or unknown node(s) were left out.`
                            : "Shown to the person."
                };
            }
        })
    };
}
