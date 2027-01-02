/** What goes in front of the branches a person's sessions work on. Server-only. */

import { prisma } from "@polaris/db";

/** Empty, which is the default prefix, when none was chosen or it cannot be read. */
export async function branchPrefixOf(userId: string): Promise<string> {
    try {
        const row = await prisma.polarPreference.findUnique({
            where: { userId },
            select: { branchPrefix: true }
        });
        return row?.branchPrefix ?? "";
    } catch {
        return "";
    }
}

export async function setBranchPrefix(userId: string, branchPrefix: string): Promise<void> {
    await prisma.polarPreference.upsert({
        where: { userId },
        create: { userId, branchPrefix },
        update: { branchPrefix }
    });
}
