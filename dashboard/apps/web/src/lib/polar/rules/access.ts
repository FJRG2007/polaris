/**
 * Who may read and change which list: the whole Polaris is an administrator's,
 * an organization's is for whoever holds its `polar.manage`, and a person's own
 * is theirs. Writing while viewing as somebody else is refused.
 *
 * Server-only.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import type { SessionUser } from "@/lib/session";
import { polarAccessFor } from "@/lib/polar/access";
import type { Scope } from "@/lib/polar/rules/store";
import { requireOrgPermission } from "@/lib/orgs/org-service";

export const scopeSchema = z.discriminatedUnion("level", [
    z.object({ level: z.literal("instance") }),
    z.object({ level: z.literal("org"), ownerId: z.string().uuid() }),
    z.object({ level: z.literal("user") })
]);
export type ScopeInput = z.infer<typeof scopeSchema>;

export class RulesAccessError extends Error {}

/** The list asked for, or a refusal. */
export async function rulesScope(
    user: SessionUser,
    input: unknown,
    write: boolean
): Promise<Scope> {
    const parsed = scopeSchema.safeParse(input);
    if (!parsed.success || !(await polarAccessFor(user.id)).use) throw new RulesAccessError();
    if (write && user.viewingAs) throw new RulesAccessError();
    const scope = parsed.data;
    if (scope.level === "user") return { level: "user", ownerId: user.id };
    if (scope.level === "instance") {
        if (!user.isAdmin) throw new RulesAccessError();
        return { level: "instance", ownerId: "" };
    }
    await requireOrgPermission(user, scope.ownerId, "polar.manage").catch(() => {
        throw new RulesAccessError();
    });
    return { level: "org", ownerId: scope.ownerId };
}

export interface ScopeChoice {
    level: Scope["level"];
    ownerId: string;
    /** The organization's name; "" for the other two. */
    name: string;
}

/** The lists this person may open, their own first. */
export async function scopeChoices(user: SessionUser): Promise<ScopeChoice[]> {
    const [memberships, owned] = await Promise.all([
        prisma.organizationMember.findMany({
            where: { userId: user.id },
            select: { orgId: true },
            take: 50
        }),
        prisma.organization.findMany({
            where: { ownerId: user.id },
            select: { id: true },
            take: 50
        })
    ]);
    const ids = [
        ...new Set([...memberships.map((row) => row.orgId), ...owned.map((row) => row.id)])
    ];
    const managed: ScopeChoice[] = [];
    for (const id of ids) {
        const allowed = await requireOrgPermission(user, id, "polar.manage").then(
            () => true,
            () => false
        );
        if (!allowed) continue;
        const org = await prisma.organization.findUnique({ where: { id }, select: { name: true } });
        managed.push({ level: "org", ownerId: id, name: org?.name ?? "" });
    }
    return [
        { level: "user", ownerId: user.id, name: "" },
        ...managed,
        ...(user.isAdmin ? [{ level: "instance" as const, ownerId: "", name: "" }] : [])
    ];
}
