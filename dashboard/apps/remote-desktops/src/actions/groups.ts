"use server";

/**
 * What the groups of computers ask the server. Reading the rail needs
 * `remote-desktops.use` (it answers with what the caller may open); making,
 * renaming and deleting groups, filing computers in one and removing a selection
 * need `remote-desktops.manage` on the shelf. Every input is checked against its
 * schema before any work.
 */

import { z } from "zod";
import * as groups from "../lib/groups";
import * as computers from "../lib/computers";
import { outcome, RemoteRefusal, type Outcome } from "../lib/outcome";
import {
    createGroupSchema,
    groupIdSchema,
    moveComputersSchema,
    removeComputersSchema,
    renameGroupSchema,
    type GroupList,
    type GroupView
} from "../model/groups";

/** The schema's output, defaults filled in. */
function parse<S extends z.ZodTypeAny>(schema: S, raw: unknown): z.output<S> {
    const parsed = schema.safeParse(raw);
    if (!parsed.success) throw new RemoteRefusal("errors.checkInput");
    return parsed.data;
}

export async function listGroupsAction(): Promise<Outcome<GroupList>> {
    return outcome("remote-desktops.use", (user) => groups.listGroups(user));
}

export async function createGroupAction(raw: unknown): Promise<Outcome<{ group: GroupView }>> {
    return outcome("remote-desktops.manage", async (user) => ({ group: await groups.createGroup(user, parse(createGroupSchema, raw)) }));
}

export async function renameGroupAction(raw: unknown): Promise<Outcome<{ renamed: true }>> {
    return outcome("remote-desktops.manage", async (user) => {
        await groups.renameGroup(user, parse(renameGroupSchema, raw));
        return { renamed: true as const };
    });
}

export async function deleteGroupAction(raw: unknown): Promise<Outcome<{ removed: true }>> {
    return outcome("remote-desktops.manage", async (user) => {
        await groups.deleteGroup(user, parse(groupIdSchema, raw).id);
        return { removed: true as const };
    });
}

/** File these computers in a group, or in none when `groupId` is null. */
export async function moveComputersAction(raw: unknown): Promise<Outcome<{ moved: number }>> {
    return outcome("remote-desktops.manage", async (user) => {
        const input = parse(moveComputersSchema, raw);
        return { moved: await groups.moveComputers(user, input.ids, input.groupId) };
    });
}

export async function removeComputersAction(raw: unknown): Promise<Outcome<{ removed: number }>> {
    return outcome("remote-desktops.manage", async (user) => ({ removed: await computers.removeComputers(user, parse(removeComputersSchema, raw).ids) }));
}
