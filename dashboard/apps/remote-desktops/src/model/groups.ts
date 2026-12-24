/**
 * Groups of computers, as the screens, the server actions and the tests read
 * them. A group sits on one shelf (the personal one or one organization's) and
 * holds computers of that shelf only. They nest one level, as in Remote Desktop
 * Manager, Royal TS and Guacamole's connection groups: a group inside a group
 * is the deepest there is. Client-safe: no import beyond zod.
 */

import { z } from "zod";

/** The deepest a group may sit: inside one top-level group. */
export const MAX_GROUP_DEPTH = 1;
/** The most groups one shelf holds, so the rail is always one bounded read. */
export const MAX_GROUPS = 500;
/** The most computers one bulk action touches. */
export const MAX_BULK = 100;
export const GROUP_NAME_MAX = 60;

/** The list's group filter: every computer, the ones in no group, or one group (and what is inside it). */
export const ALL_GROUPS = "all";
export const NO_GROUP = "none";

export const groupFilterSchema = z.union([z.literal(ALL_GROUPS), z.literal(NO_GROUP), z.string().uuid()]);

/** The one normalizer, on both sides: trimmed, inner runs of spaces collapsed. */
export function normalizeGroupName(raw: unknown): string {
    return String(raw ?? "")
        .trim()
        .replace(/\s+/g, " ");
}

/** The message key of the name's problem, or null. An empty name is only incomplete. */
export function groupNameProblem(name: string): "nameRequired" | "nameTooLong" | null {
    if (name.length === 0) return "nameRequired";
    return name.length > GROUP_NAME_MAX ? "nameTooLong" : null;
}

export const groupNameSchema = z.preprocess(normalizeGroupName, z.string().min(1).max(GROUP_NAME_MAX));

export const createGroupSchema = z.object({ name: groupNameSchema, parentId: z.string().uuid().nullable().default(null) });
export const renameGroupSchema = z.object({ id: z.string().uuid(), name: groupNameSchema });
export const groupIdSchema = z.object({ id: z.string().uuid() });
export const idsSchema = z.array(z.string().uuid()).min(1).max(MAX_BULK);
export const moveComputersSchema = z.object({ ids: idsSchema, groupId: z.string().uuid().nullable() });
export const removeComputersSchema = z.object({ ids: idsSchema });

/** A group as the rail shows it. */
export interface GroupView {
    readonly id: string;
    readonly name: string;
    readonly parentId: string | null;
    /** The computers this reader sees in it, those in its inner groups included. */
    readonly count: number;
}

export interface GroupList {
    readonly groups: GroupView[];
    /** The computers this reader sees in no group. */
    readonly ungrouped: number;
    /** All the computers this reader sees on the shelf. */
    readonly total: number;
}

/** Top-level groups first, each followed by its inner groups, by name. */
export function orderGroups(groups: readonly GroupView[]): GroupView[] {
    const byName = (a: GroupView, b: GroupView) => a.name.localeCompare(b.name);
    const known = new Set(groups.map((group) => group.id));
    const tops = groups.filter((group) => !group.parentId || !known.has(group.parentId)).sort(byName);
    return tops.flatMap((top) => [top, ...groups.filter((group) => group.parentId === top.id).sort(byName)]);
}

/** `Parent / Child` for an inner group, the plain name for a top-level one. */
export function groupPath(groups: readonly GroupView[], id: string | null): string {
    const group = groups.find((one) => one.id === id);
    if (!group) return "";
    const parent = group.parentId ? groups.find((one) => one.id === group.parentId) : null;
    return parent ? `${parent.name} / ${group.name}` : group.name;
}
