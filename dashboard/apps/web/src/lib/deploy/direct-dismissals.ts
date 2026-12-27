/**
 * The ports somebody has read about and hidden from the firewall screen. Only a
 * port the screen cannot close is hidden, and only while it reports the same
 * thing: another port, address or reason brings the row back.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import type { DirectAccess } from "@/lib/deploy/direct-port";
import { getSetting, swapSetting } from "@/lib/setting-store";

const SETTING_KEY = "firewall.direct.dismissed";
const WRITE_ATTEMPTS = 5;

const storedSchema = z.record(z.string(), z.string());

export type ListedDirectAccess = DirectAccess & {
    readonly dismissed?: boolean;
    /** What the service is, in the reader's words. */
    readonly about?: string;
};

/** What a row reports: a dismissal holds only while this stays the same. */
export function directSignature(entry: DirectAccess): string {
    return `${entry.held}|${entry.address}`;
}

function parse(value: string | null): Record<string, string> {
    if (!value) return {};
    try {
        const parsed = storedSchema.safeParse(JSON.parse(value));
        return parsed.success ? parsed.data : {};
    } catch {
        return {};
    }
}

export function withDismissals(
    entries: readonly DirectAccess[],
    stored: Readonly<Record<string, string>>
): ListedDirectAccess[] {
    return entries.map((entry) => ({
        ...entry,
        dismissed: entry.held !== null && stored[entry.applicationId] === directSignature(entry)
    }));
}

export async function listDismissals(
    entries: readonly DirectAccess[]
): Promise<ListedDirectAccess[]> {
    if (entries.length === 0) return [];
    return withDismissals(entries, parse(await getSetting(SETTING_KEY)));
}

/** Hide a row (its signature), or show it again (null). */
export async function storeDismissal(
    applicationId: string,
    signature: string | null
): Promise<void> {
    for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt++) {
        const before = await getSetting(SETTING_KEY);
        const next = parse(before);
        if (signature === null) delete next[applicationId];
        else next[applicationId] = signature;
        // Services since deleted take their dismissal with them.
        const kept = await prisma.application.findMany({
            where: { id: { in: Object.keys(next) } },
            select: { id: true }
        });
        const value = JSON.stringify(
            Object.fromEntries(kept.map(({ id }) => [id, next[id] as string]))
        );
        if (await swapSetting(SETTING_KEY, before, value)) return;
    }
    throw new Error("The dismissal kept changing while it was being saved");
}
