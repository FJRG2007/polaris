/**
 * A person's workbench - the tabs and panes they left open in Polar - kept on
 * the server so it is there on the next visit and on their other computers.
 * Server-only.
 */

import { prisma, type Prisma } from "@polaris/db";
import { emptyLayout, openTab, parseLayout, type WorkbenchLayout } from "@/lib/polar/workbench/layout";

/** What Polar opens on: what was left open, or a new conversation. */
export async function readWorkbench(userId: string): Promise<WorkbenchLayout> {
    const row = await prisma.polarWorkbench
        .findUnique({ where: { userId }, select: { layout: true } })
        // Nobody is kept out of Polar because their tabs could not be read.
        .catch(() => null);
    const layout = parseLayout(row?.layout) ?? emptyLayout();
    return layout.groups.some((group) => group.tabs.length > 0)
        ? layout
        : openTab(layout, { kind: "new", mode: "chat" });
}

export async function writeWorkbench(userId: string, layout: WorkbenchLayout): Promise<void> {
    const value = layout as unknown as Prisma.InputJsonValue;
    await prisma.polarWorkbench.upsert({
        where: { userId },
        create: { userId, layout: value },
        update: { layout: value }
    });
}
