/**
 * One person's Polar permissions as stored (`permission-mode.ts` for what
 * they mean): the mode, the kinds of step auto-approved, and the sites
 * trusted or blocked. The mode is always read under the cap - the
 * administrator's for the deployment (`maxPermissionMode` in Polar's policy) -
 * so a stored or requested mode above it never applies. Server-only.
 */

import { prisma } from "@polaris/db";
import { readPolarPolicy } from "@/lib/polar/access";
import * as perm from "@/lib/polar/permission-mode";

export interface StoredDomainRule extends perm.DomainRule {
    id: string;
    createdAt: Date;
}

export interface PermissionView {
    /** The mode that applies: the stored one held under the cap. */
    mode: perm.PermissionMode;
    cap: perm.PermissionMode;
    categories: perm.AutoCategory[];
    rules: StoredDomainRule[];
}

/** The most this person's mode may reach. A store that cannot be read answers "ask". */
export async function permissionCap(_userId: string): Promise<perm.PermissionMode> {
    try {
        return (await readPolarPolicy()).maxPermissionMode;
    } catch (error) {
        console.error("polar: could not read the permission cap", error);
        return "ask";
    }
}

function categoriesOf(stored: readonly string[]): perm.AutoCategory[] {
    return perm.AUTO_CATEGORIES.filter((category) => stored.includes(category));
}

function ruleOf(row: {
    id: string;
    pattern: string;
    effect: string;
    createdAt: Date;
}): StoredDomainRule {
    const effect: perm.StoredEffect =
        row.effect === "deny" || row.effect === "read" ? row.effect : "allow";
    return { id: row.id, pattern: row.pattern, effect, createdAt: row.createdAt };
}

export async function permissionView(userId: string): Promise<PermissionView> {
    const [cap, preference, rows] = await Promise.all([
        permissionCap(userId),
        prisma.polarPreference.findUnique({
            where: { userId },
            select: { permissionMode: true, autoApprove: true }
        }),
        prisma.polarDomainRule.findMany({
            where: { ownerId: userId },
            select: { id: true, pattern: true, effect: true, createdAt: true },
            orderBy: { createdAt: "desc" },
            take: perm.DOMAIN_RULE_MOST
        })
    ]);
    const stored = perm.permissionModeSchema.safeParse(
        preference?.permissionMode ?? perm.DEFAULT_PERMISSION_MODE
    );
    return {
        mode: perm.clampMode(stored.success ? stored.data : perm.DEFAULT_PERMISSION_MODE, cap),
        cap,
        categories: categoriesOf(preference?.autoApprove ?? []),
        rules: rows.map(ruleOf)
    };
}

/** What the chat's gate reads on one turn. */
export async function permissionState(userId: string): Promise<perm.PermissionState> {
    const view = await permissionView(userId);
    return perm.underCap(
        { mode: view.mode, categories: view.categories, rules: view.rules },
        view.cap
    );
}

export type PermissionRefusal = "above_cap";

/**
 * Changes the mode and/or the auto-approved kinds; refuses a mode above the
 * cap, and auto-approved kinds under a cap that does not let them apply.
 */
export async function setPermissions(
    userId: string,
    change: { mode?: perm.PermissionMode; categories?: perm.AutoCategory[] }
): Promise<PermissionView | PermissionRefusal> {
    const widens = Boolean(change.categories && change.categories.length > 0);
    if (change.mode || widens) {
        const cap = await permissionCap(userId);
        if (change.mode && perm.clampMode(change.mode, cap) !== change.mode) return "above_cap";
        if (widens && !perm.trustAllowed(cap)) return "above_cap";
    }
    const data = {
        ...(change.mode ? { permissionMode: change.mode } : {}),
        ...(change.categories ? { autoApprove: categoriesOf(change.categories) } : {})
    };
    if (Object.keys(data).length > 0) {
        await prisma.polarPreference.upsert({
            where: { userId },
            create: { userId, ...data },
            update: data
        });
    }
    return permissionView(userId);
}

export type DomainRefusal = "invalid" | "limit" | "above_cap";

/**
 * Stores a rule, or changes the effect of the one already there. Idempotent.
 * A trusted site is refused under a cap that does not let trust apply; a
 * block always goes through. Trust for reading never narrows a rule already
 * there: the site stays trusted, or blocked.
 */
export async function saveDomainRule(
    userId: string,
    raw: string,
    effect: perm.StoredEffect
): Promise<StoredDomainRule | DomainRefusal> {
    const pattern = perm.normalizeDomainPattern(raw);
    if (!pattern) return "invalid";
    if (effect !== "deny" && !perm.trustAllowed(await permissionCap(userId))) return "above_cap";
    const existing = await prisma.polarDomainRule.findUnique({
        where: { ownerId_pattern: { ownerId: userId, pattern } },
        select: { id: true, pattern: true, effect: true, createdAt: true }
    });
    if (existing && effect === "read") return ruleOf(existing);
    if (!existing) {
        const count = await prisma.polarDomainRule.count({ where: { ownerId: userId } });
        if (count >= perm.DOMAIN_RULE_MOST) return "limit";
    }
    const row = await prisma.polarDomainRule.upsert({
        where: { ownerId_pattern: { ownerId: userId, pattern } },
        create: { ownerId: userId, pattern, effect },
        update: { effect },
        select: { id: true, pattern: true, effect: true, createdAt: true }
    });
    return ruleOf(row);
}

export async function removeDomainRule(userId: string, id: string): Promise<boolean> {
    const { count } = await prisma.polarDomainRule.deleteMany({ where: { id, ownerId: userId } });
    return count > 0;
}
