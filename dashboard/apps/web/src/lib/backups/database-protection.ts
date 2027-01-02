/**
 * A daily copy of every database Polaris runs, with no setup.
 *
 * A database had no copy at all until somebody opened Backups and asked for one, and
 * the person who finds that out is the one who needs the copy. Each database is
 * offered a plan once, the first time it is seen running: one that already has
 * copies, or whose owner takes them away later, is never touched again.
 *
 * Copies go to a NAS the owner connected when there is one, and to Polaris's own
 * machine when there is not - fewer of them, because that disk is shared with
 * everything else. Previews of a pull request are left out, and so is a Redis that
 * only caches.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { usableNas } from "./default-protection";
import { protectResource, savePlan } from "./manage";
import { ensureDefaultDestinations } from "./service";
import { getSetting, setSetting } from "@/lib/setting-store";
import { notify } from "@/lib/notifications/dispatch";
import { buildSelector, type PlanInput } from "./schemas";
import { wordsFor } from "@/lib/notifications/notice-words";
import { candidatesOf, destinationFor } from "./own-protection";

/** What the plan is called: one per owner, and theirs to change from then on. */
export const DATABASE_PLAN_NAME = "Databases - daily";

/** How many databases one pass takes on. The rest go in the next. */
const A_PASS = 50;

/** Which plan was made for an owner. One that is gone was removed on purpose. */
const planKey = (ownerId: string) => `backups.databasePlan.${ownerId}`;

/** The most one database keeps on Polaris's own disk, past its newest copy. */
const LOCAL_BYTES = 5 * 1024 ** 3;

const DUMPABLE = ["postgres", "mysql", "mariadb", "mongo", "redis"];

interface Found {
    readonly id: string;
    readonly name: string;
}

/** The plan these copies follow: the one made before, or a new one. Null when its
 *  owner deleted it, or has no place left to write to. */
async function planFor(ownerId: string): Promise<{ id: string; nas: string | null } | null> {
    const made = await getSetting(planKey(ownerId));
    const existing = await prisma.backupPlan.findFirst({
        where: { ownerId, ...(made ? { id: made } : { name: DATABASE_PLAN_NAME }) },
        select: { id: true }
    });
    if (existing) return { id: existing.id, nas: null };
    if (made) return null;
    await ensureDefaultDestinations(ownerId);
    const [nas] = usableNas(await candidatesOf(ownerId));
    const destinationId = nas
        ? await destinationFor(ownerId, nas)
        : (
              await prisma.backupDestination.findFirst({
                  where: { ownerId, kind: "local" },
                  orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }],
                  select: { id: true }
              })
          )?.id;
    if (!destinationId) return null;
    const plan: PlanInput = {
        name: DATABASE_PLAN_NAME,
        every: "daily",
        keepLast: nas ? 14 : 3,
        keepDays: 0,
        maxBytes: nas ? 0 : LOCAL_BYTES,
        notifyOnFailure: true,
        destinationIds: [destinationId]
    };
    const { id } = await savePlan(ownerId, plan);
    await setSetting(planKey(ownerId), id);
    return { id, nas: nas?.name ?? null };
}

async function protectFor(ownerId: string, databases: readonly Found[]): Promise<number> {
    const taken = new Set(
        (
            await prisma.protectedResource.findMany({
                where: {
                    ownerId,
                    selector: { in: databases.map((one) => buildSelector("managed-database", [one.id])) }
                },
                select: { selector: true }
            })
        ).map((row) => row.selector)
    );
    const bare = databases.filter((one) => !taken.has(buildSelector("managed-database", [one.id])));
    if (bare.length === 0) return 0;
    const plan = await planFor(ownerId);
    if (!plan) return 0;
    for (const one of bare)
        await protectResource(ownerId, {
            target: { kind: "managed-database", databaseId: one.id },
            planId: plan.id
        });
    const t = await wordsFor(ownerId, "notices");
    await notify({
        userId: ownerId,
        event: "backups.protected",
        title: t("databaseBackup.title", { count: bare.length, name: bare[0]!.name }),
        body: plan.nas ? t("databaseBackup.toNas", { nas: plan.nas }) : t("databaseBackup.body"),
        href: "/apps/backups"
    }).catch(() => undefined);
    return bare.length;
}

/** One pass over the databases nobody has looked at yet. Returns how many got a plan. */
export async function protectNewDatabases(): Promise<{ protected: number }> {
    const found = await prisma.managedDatabase.findMany({
        where: {
            copiesOfferedAt: null,
            binnedAt: null,
            provider: "",
            status: "running",
            engine: { in: DUMPABLE },
            mode: { not: "cache" },
            topology: { not: "sharded" },
            OR: [{ parentId: null }, { parent: { topology: { not: "sharded" } } }],
            environment: { pullRequest: null }
        },
        orderBy: { createdAt: "asc" },
        take: A_PASS,
        select: {
            id: true,
            name: true,
            environment: { select: { project: { select: { ownerId: true } } } }
        }
    });
    const byOwner = new Map<string, Found[]>();
    for (const row of found) {
        const ownerId = row.environment.project.ownerId;
        byOwner.set(ownerId, [...(byOwner.get(ownerId) ?? []), { id: row.id, name: row.name }]);
    }
    let count = 0;
    for (const [ownerId, databases] of byOwner) {
        try {
            count += await protectFor(ownerId, databases);
            // Written after, so a pass that died halfway is taken up again: what it
            // did protect is skipped then, having its copies already.
            await prisma.managedDatabase.updateMany({
                where: { id: { in: databases.map((one) => one.id) } },
                data: { copiesOfferedAt: new Date() }
            });
        } catch (error) {
            console.error("polaris: a database could not be given its daily copy:", error);
        }
    }
    return { protected: count };
}
