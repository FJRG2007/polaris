/** Commands somebody saved to run again: for every repository, or for one.
 *  Kept on this device. */

import { z } from "zod";

export const QUICK_MAX = 50;
export const QUICK_LENGTH = 2000;

const commandSchema = z.object({
    id: z.string().min(1).max(100),
    command: z.string().trim().min(1).max(QUICK_LENGTH),
    /** `owner/name`, or null for every repository. */
    repo: z.string().max(200).nullable()
});
export type QuickCommand = z.infer<typeof commandSchema>;

const listSchema = z.array(commandSchema).max(QUICK_MAX);

export function parseCommands(kept: string | null): readonly QuickCommand[] {
    try {
        const read = listSchema.safeParse(JSON.parse(kept ?? "[]"));
        return read.success ? read.data : [];
    } catch {
        return [];
    }
}

/** With the new one first; the same line for the same place is not kept twice. */
export function addCommand(
    list: readonly QuickCommand[],
    id: string,
    command: string,
    repo: string | null
): readonly QuickCommand[] {
    const added = commandSchema.safeParse({ id, command, repo });
    if (!added.success || list.length >= QUICK_MAX) return list;
    const { data } = added;
    return [
        data,
        ...list.filter((entry) => entry.command !== data.command || entry.repo !== data.repo)
    ];
}

/** Those offered on a task of `repo`: its own first, then the ones for all. */
export function commandsFor(
    list: readonly QuickCommand[],
    repo: string | null
): readonly QuickCommand[] {
    return [
        ...list.filter((entry) => repo !== null && entry.repo === repo),
        ...list.filter((entry) => entry.repo === null)
    ];
}
