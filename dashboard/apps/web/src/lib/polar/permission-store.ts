/**
 * One person's Polar permissions as stored (`permission-mode.ts` for what
 * they mean): the mode, the kinds of step auto-approved, and the sites
 * trusted or blocked. The mode is always read under the cap - the
 * administrator's for the deployment, lowered by any role or group policy
 * that denies `polar.permissions.bypass` or `polar.permissions.auto` - so a
 * stored or requested mode above it never applies. Server-only.
 */

import { prisma } from "@polaris/db";
import { evaluateStatements } from "@polaris/core";
import { readPolarPolicy } from "@/lib/polar/access";
import { resolveGlobalStatements } from "@polaris/auth";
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
export async function permissionCap(userId: string): Promise<perm.PermissionMode> {
    try {
        const [policy, statements] = await Promise.all([
            readPolarPolicy(),
            resolveGlobalStatements(userId)
        ]);
        let cap = policy.maxPermissionMode;
        if (evaluateStatements(statements, "polar.permissions.bypass", "*") === "deny")
            cap = perm.lowerCap(cap, "auto");
        if (evaluateStatements(statements, "polar.permissions.auto", "*") === "deny")
            cap = perm.lowerCap(cap, "ask");
        return cap;
    } catch (error) {
        console.error("polar: could not read the permission cap", error);
        return "ask";
    }
}

function categoriesOf(stored: readonly string[]): perm.AutoCategory[] {
    return perm.AUTO_CATEGORIES.filter((category) => stored.includes(category));
}

function ruleOf(row: { id: string; pattern: string; effect: string; createdAt: Date }): StoredDomainRule {
    return {
        id: row.id,
        pattern: row.pattern,
        effect: row.effect === "deny" ? "deny" : "allow",
        createdAt: row.createdAt
    };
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
    const stored = perm.permissionModeSchema.safeParse(preference?.permissionMode ?? perm.DEFAULT_PERMISSION_MODE);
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
    return { mode: view.mode, categories: view.categories, rules: view.rules };
}

export type PermissionRefusal = "above_cap";

/** Changes the mode and/or the auto-approved kinds; refuses a mode above the cap. */
export async function setPermissions(
    userId: string,
    change: { mode?: perm.PermissionMode; categories?: perm.AutoCategory[] }
): Promise<PermissionView | PermissionRefusal> {
    if (change.mode) {
        const cap = await permissionCap(userId);
        if (perm.clampMode(change.mode, cap) !== change.mode) return "above_cap";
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

export type DomainRefusal = "invalid" | "limit";

/** Stores a rule, or changes the effect of the one already there. Idempotent. */
export async function saveDomainRule(
    userId: string,
    raw: string,
    effect: perm.DomainEffect
): Promise<StoredDomainRule | DomainRefusal> {
    const pattern = perm.normalizeDomainPattern(raw);
    if (!pattern) return "invalid";
    const existing = await prisma.polarDomainRule.findUnique({
        where: { ownerId_pattern: { ownerId: userId, pattern } },
        select: { id: true }
    });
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
