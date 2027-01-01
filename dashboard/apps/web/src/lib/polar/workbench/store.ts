/**
 * A person's workbench - the tabs and panes they left open in Polar - kept on
 * the server so it is there on the next visit and on their other computers.
 * Server-only.
 */

import { prisma, type Prisma } from "@polaris/db";
import type { StoredLayout } from "@/lib/polar/workbench/layout-keeper";
import {
    emptyLayout,
    openTab,
    parseLayout,
    type WorkbenchLayout
} from "@/lib/polar/workbench/layout";

/** What Polar opens on: what was left open, or a new conversation. */
export async function readWorkbench(userId: string): Promise<StoredLayout> {
    const row = await prisma.polarWorkbench
        .findUnique({ where: { userId }, select: { layout: true, revision: true } })
        // Nobody is kept out of Polar because their tabs could not be read.
        .catch(() => null);
    const layout = parseLayout(row?.layout) ?? emptyLayout();
    return {
        layout: layout.groups.some((group) => group.tabs.length > 0)
            ? layout
            : openTab(layout, { kind: "new", mode: "chat" }),
        revision: row?.revision ?? 0
    };
}

/**
 * Stores a layout made from `revision`. When another device stored one since,
 * nothing is written and the stored one comes back instead.
 */
export async function writeWorkbench(
    userId: string,
    layout: WorkbenchLayout,
    revision: number
): Promise<{ saved: true; revision: number } | { saved: false; stored: StoredLayout }> {
    const value = layout as unknown as Prisma.InputJsonValue;
    const { count } = await prisma.polarWorkbench.updateMany({
        where: { userId, revision },
        data: { layout: value, revision: { increment: 1 } }
    });
    if (count > 0) return { saved: true, revision: revision + 1 };
    // Nothing stored yet. Of two first saves at once, the later one is told.
    const first = await prisma.polarWorkbench.createMany({
        data: [{ userId, layout: value, revision: 1 }],
        skipDuplicates: true
    });
    if (first.count > 0) return { saved: true, revision: 1 };
    const row = await prisma.polarWorkbench.findUniqueOrThrow({
        where: { userId },
        select: { layout: true, revision: true }
    });
    return {
        saved: false,
        stored: { layout: parseLayout(row.layout) ?? emptyLayout(), revision: row.revision }
    };
}
