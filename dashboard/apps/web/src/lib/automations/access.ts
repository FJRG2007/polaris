/**
 * Who may open the automations editor, and which automations.
 *
 * `automations.use` held globally opens all of one's own shelf. Somebody who
 * does not hold it is not locked out of what an app made for them: that
 * automation carries a grant of the permission scoped to it (a `ResourceGrant`
 * on `automation:<id>`, the one model every scoped permission here uses), so
 * they open, change and run exactly those and nothing else - no new
 * automation, no secrets, no other app's.
 *
 * The grant is written when an app's automation is imported for its owner, and
 * backfilled for the ones imported before it existed.
 */

import type { RunActor } from "./types";

const PERMISSION = "automations.use";

/** Loaded when first asked, so a module that only names an automation does not pull the auth graph in. */
const authority = () => import("@polaris/auth");

/** The id a grant names the automation by. */
export function automationRef(id: string) {
    return { kind: "automation", id } as const;
}

/** Whether the account holds `automations.use` for everything it owns. */
export async function mayUseAll(actor: RunActor): Promise<boolean> {
    return actor.isAdmin || (await (await authority()).can(actor.id, PERMISSION));
}

/** Whether it may open this automation: everything, or this one by a grant. */
export async function mayUseOne(actor: RunActor, id: string): Promise<boolean> {
    if (await mayUseAll(actor)) return true;
    return (await authority()).canOn(actor.id, PERMISSION, automationRef(id));
}

/** Whether it may open the automations area at all: everything, or at least one. */
export async function mayUseAny(actor: RunActor): Promise<boolean> {
    return actor.isAdmin || (await (await authority()).canAny(actor.id, PERMISSION));
}

/** The automations this account holds a grant on, for the ones it may open. */
export async function grantedAutomationIds(actor: RunActor): Promise<string[]> {
    const grants = await (await authority()).grantsForUser(actor.id);
    const ids = grants
        .filter((grant) => grant.kind === "automation" && grant.effect === "allow")
        .filter((grant) => grant.actions.includes(PERMISSION))
        .map((grant) => grant.resourceId);
    const open = await Promise.all([...new Set(ids)].map((id) => mayUseOne(actor, id)));
    return [...new Set(ids)].filter((_, at) => open[at]);
}

/**
 * Give an automation's owner the scoped permission when they do not hold it
 * globally. Idempotent: the grant is one row per (owner, automation), replaced
 * rather than stacked, so it can run on every pass.
 */
export async function ensureOwnerAccess(automationId: string, ownerId: string): Promise<boolean> {
    if (await (await authority()).can(ownerId, PERMISSION)) return false;
    await (await authority()).setResourceGrant({
        principalType: "user",
        principalId: ownerId,
        ref: automationRef(automationId),
        actions: [PERMISSION],
        note: "Made by an app the owner uses; opened in the automations editor",
        grantedById: ownerId
    });
    return true;
}

/** The grants on an automation go with it. */
export async function clearAutomationAccess(automationId: string): Promise<void> {
    await (await authority()).clearResourceGrants(automationRef(automationId));
}
