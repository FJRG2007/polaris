/** Commands somebody saved to run again: for every repository, or for one.
 *  Kept with the
 *  workbench's layout, so they follow the person between devices. */

import { z } from "zod";

export const QUICK_MAX = 50;
export const QUICK_LENGTH = 2000;

export const commandSchema = z.object({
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

/** Something that keeps saved commands: the workbench's layout. */
interface Keeps {
    readonly commands?: readonly QuickCommand[];
}

/** The same object when nothing is added, so nothing is stored for it. */
export function withCommand<T extends Keeps>(
    kept: T,
    id: string,
    command: string,
    repo: string | null
): T {
    const list = kept.commands ?? [];
    const next = addCommand(list, id, command, repo);
    return next === list ? kept : { ...kept, commands: [...next] };
}

export function withoutCommand<T extends Keeps>(kept: T, id: string): T {
    const list = kept.commands ?? [];
    const next = list.filter((entry) => entry.id !== id);
    return next.length === list.length ? kept : { ...kept, commands: next };
}

/** What a device kept by itself, added after what is already there. */
export function withDeviceCommands<T extends Keeps>(kept: T, device: readonly QuickCommand[]): T {
    const list = kept.commands ?? [];
    const more = device.filter(
        (one) =>
            !list.some(
                (entry) =>
                    entry.id === one.id || (entry.command === one.command && entry.repo === one.repo)
            )
    );
    const next = [...list, ...more].slice(0, QUICK_MAX);
    return next.length === list.length ? kept : { ...kept, commands: next };
}
