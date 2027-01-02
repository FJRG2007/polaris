"use server";

/**
 * Polar's model groups. Every action establishes the signed-in person and their
 * Polar access, and reads or writes only their own groups. Somebody viewing as
 * another account reads, and never writes.
 */

import { z } from "zod";
import { requireUser } from "@/lib/session";
import { polarAccessFor } from "@/lib/polar/access";
import { rateLimit } from "@/lib/rate-limit-service";
import { getTranslations } from "@/lib/i18n/request";
import { routeKeysFor } from "@/lib/polar/routing-screen";
import type { RouteKeyOption } from "@/lib/polar/routing-keys";
import { groupInputSchema, type GroupSpend, type ModelGroup } from "@/lib/polar/groups/shared";
import {
    createModelGroup,
    deleteModelGroup,
    findModelGroup,
    groupSpend,
    listModelGroups,
    updateModelGroup
} from "@/lib/polar/groups/store";

export type ModelGroupRow = ModelGroup & { spend: GroupSpend };

export interface ModelGroupScreen {
    groups: ModelGroupRow[];
    keys: RouteKeyOption[];
}

const WRITES_PER_MINUTE = 60;

async function caller() {
    const user = await requireUser();
    const access = await polarAccessFor(user.id);
    return access.use ? { user, access } : null;
}

/** The person allowed to write, or the words saying why not. */
async function writer() {
    const t = await getTranslations("polar");
    const found = await caller();
    if (!found) return { error: t("routing.errors.noAccess") };
    if (found.user.viewingAs) return { error: t("routing.errors.viewingAs") };
    const limited = await rateLimit(`polar:groups:${found.user.id}`, WRITES_PER_MINUTE, 60_000);
    if (!limited.ok) return { error: t("modelGroups.errors.failed") };
    return { found };
}

export async function loadModelGroupsAction(): Promise<{ screen?: ModelGroupScreen; error?: string }> {
    const found = await caller();
    if (!found) return { error: (await getTranslations("polar"))("routing.errors.noAccess") };
    const [groups, keys] = await Promise.all([
        listModelGroups(found.user.id),
        routeKeysFor(found.user.id, found.access)
    ]);
    const rows = await Promise.all(groups.map(async (group) => ({ ...group, spend: await groupSpend(group.id) })));
    return { screen: { groups: rows, keys } };
}

/** Create a group (`id` null) or replace one of this person's. */
export async function saveModelGroupAction(id: unknown, input: unknown): Promise<{ error?: string }> {
    const gate = await writer();
    if (!gate.found) return { error: gate.error };
    const { user, access } = gate.found;
    const t = await getTranslations("polar");
    const groupId = z.string().uuid().nullable().safeParse(id);
    const parsed = groupInputSchema.safeParse(input);
    if (!groupId.success || !parsed.success) return { error: t("modelGroups.errors.invalid") };
    // A pinned key must be one this person may spend, for that provider; one
    // the group already held and that is gone since is let through as it was.
    const [keys, before] = await Promise.all([
        routeKeysFor(user.id, access),
        groupId.data ? findModelGroup(user.id, groupId.data) : null
    ]);
    const kept = new Set(before?.members.map((member) => member.keyId));
    const foreign = parsed.data.members.some(
        (member) =>
            member.keyId !== null &&
            !kept.has(member.keyId) &&
            !keys.some((key) => key.id === member.keyId && key.provider === member.provider)
    );
    if (foreign) return { error: t("routing.errors.key") };
    if (groupId.data) {
        return (await updateModelGroup(user.id, groupId.data, parsed.data))
            ? {}
            : { error: t("modelGroups.errors.gone") };
    }
    return (await createModelGroup(user.id, parsed.data)) ? {} : { error: t("modelGroups.errors.tooMany") };
}

export async function deleteModelGroupAction(id: unknown): Promise<{ error?: string }> {
    const gate = await writer();
    if (!gate.found) return { error: gate.error };
    const groupId = z.string().uuid().safeParse(id);
    if (!groupId.success || !(await deleteModelGroup(gate.found.user.id, groupId.data))) {
        return { error: (await getTranslations("polar"))("modelGroups.errors.gone") };
    }
    return {};
}
