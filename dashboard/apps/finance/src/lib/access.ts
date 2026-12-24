/**
 * Who is acting in Finance and on which shelf.
 *
 * The shelf is Polaris's workspace scope: the reader's own (personal finances)
 * or one organization's (a business). What somebody may do is decided twice,
 * both on the server: the Polaris permission (`finance.view`, `finance.manage`,
 * `finance.purchases`, from roles and Users > Capabilities) and, on an
 * organization's shelf, what their role in that organization holds - the
 * owner and a full-access role hold everything, a member reads, and changing
 * the books needs the organization permission of the same name.
 *
 * Server-only.
 */

import { host } from "@polaris/app-host";
import { FinanceRefusal } from "./errors";
import { hasOrgPermission } from "@polaris/core";
import type { AppHostTypes } from "@polaris/app-host";
import { shelfKey, type Shelf } from "../model/shelf";
import { own, type FinancePermission } from "./own-permission";

export type SessionUser = AppHostTypes["SessionUser"];

export interface FinanceAbilities {
    readonly view: boolean;
    readonly manage: boolean;
    readonly purchases: boolean;
}

export interface FinanceActor {
    readonly user: SessionUser;
    readonly shelf: Shelf;
    readonly can: FinanceAbilities;
}

/** What an organization's role lets somebody do with its books, before the Polaris permissions. */
export function orgAbilities(permissions: readonly string[]): FinanceAbilities {
    const manage = hasOrgPermission(permissions, "finance.manage");
    return {
        view: manage || hasOrgPermission(permissions, "org.read") || hasOrgPermission(permissions, "finance.purchases"),
        manage,
        purchases: manage || hasOrgPermission(permissions, "finance.purchases")
    };
}

/** Both decisions together: neither one alone lets anybody write. */
export function combine(global: FinanceAbilities, shelf: FinanceAbilities): FinanceAbilities {
    return {
        view: global.view && shelf.view,
        manage: global.manage && shelf.manage,
        purchases: (global.purchases || global.manage) && shelf.purchases
    };
}

const EVERYTHING: FinanceAbilities = { view: true, manage: true, purchases: true };

/** The actor for a user already known to hold `finance.view`. */
export async function actorFor(user: SessionUser): Promise<FinanceActor> {
    const [opened, manage, purchases] = await Promise.all([
        host.workspaceScope.currentShelf(user.id),
        host.session.sessionCan(user, own("finance.manage")),
        host.session.sessionCan(user, own("finance.purchases"))
    ]);
    const global: FinanceAbilities = { view: true, manage, purchases };
    if (!opened.orgId) {
        const shelf: Shelf = { orgId: null, userId: user.id, orgName: null, key: shelfKey({ orgId: null, userId: user.id }) };
        return { user, shelf, can: combine(global, EVERYTHING) };
    }
    const access = await host.workspaceScope.orgAccess({ id: user.id, isAdmin: user.isAdmin }, opened.orgId);
    if (!access) throw new FinanceRefusal("errors.notMember");
    const shelf: Shelf = { orgId: opened.orgId, userId: null, orgName: opened.orgName, key: shelfKey({ orgId: opened.orgId, userId: null }) };
    return { user, shelf, can: combine(global, orgAbilities(access.permissions)) };
}

/** Whoever is calling, refused unless they may do `need` on the shelf they have open. */
export async function requireActor(need: FinancePermission = "finance.view"): Promise<FinanceActor> {
    const actor = await actorFor(await host.session.requirePermission(own("finance.view")));
    const allowed = need === "finance.view" ? actor.can.view : need === "finance.manage" ? actor.can.manage : actor.can.purchases;
    if (!allowed) throw new FinanceRefusal(need === "finance.view" ? "errors.notMember" : "errors.forbidden");
    return actor;
}

/**
 * The actor an automation step runs as, on the shelf `key` names: the shelf's
 * own person, or a member of its organization whose role there allows the
 * work. The run-as account's Polaris permission was checked by the engine
 * before the step was asked; this only decides the shelf. Null when the
 * account has no business on it.
 */
export async function actorOnShelf(userId: string, key: string): Promise<FinanceActor | null> {
    const user = { id: userId, isAdmin: false } as SessionUser;
    if (key === shelfKey({ orgId: null, userId })) {
        return { user, shelf: { orgId: null, userId, orgName: null, key }, can: EVERYTHING };
    }
    const orgId = key.startsWith("org:") ? key.slice(4) : null;
    if (!orgId) return null;
    const access = await host.workspaceScope.orgAccess({ id: userId, isAdmin: false }, orgId);
    if (!access) return null;
    return { user, shelf: { orgId, userId: null, orgName: null, key }, can: combine(EVERYTHING, orgAbilities(access.permissions)) };
}
