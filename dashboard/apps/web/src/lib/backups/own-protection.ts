/**
 * Keeping Polaris's own data off the machine it runs on, with no setup.
 *
 * Gathers the facts `default-protection.ts` decides on and acts on the answer:
 * when an administrator has a NAS connected and nothing copies the Polaris
 * database anywhere but this machine's own disk, a daily plan to that NAS is
 * created and attached. Runs on a timer and again the moment a disk is failing
 * (`copyOwnDataNow`). Never touches a plan that exists, and never throws at its
 * caller: protection that cannot be set up is retried on the next pass.
 *
 * Server-only.
 */

import { ensureDefaultDestinations, runBackup } from "./service";
import { NAS_KINDS } from "./nas-kinds";
import { buildSelector } from "./schemas";
import { prisma, VISIBLE_USER } from "@polaris/db";
import { createDestination, protectResource, savePlan, setResourcePlan } from "./manage";
import {
    OWN_PLAN_NAME,
    decideProtection,
    type OffsiteCandidate,
    type ProtectionDecision
} from "./default-protection";
import { DEFAULT_LOCALE } from "@polaris/core";
import { translatorFor } from "@/lib/i18n/translate";
import { getSetting, setSetting } from "@/lib/setting-store";
import { notifyOperators } from "@/lib/notifications/operators";

const DATABASE = buildSelector("polaris-database");

async function candidatesOf(ownerId: string): Promise<OffsiteCandidate[]> {
    const [connections, destinations] = await Promise.all([
        prisma.storageConnection.findMany({
            where: { ownerId, kind: { in: [...NAS_KINDS] } },
            select: { id: true, name: true, kind: true, status: true },
            orderBy: { createdAt: "asc" },
            take: 50
        }),
        prisma.backupDestination.findMany({
            where: { ownerId, kind: "connection" },
            select: { id: true, connectionId: true },
            take: 200
        })
    ]);
    return connections.map((one) => ({
        connectionId: one.id,
        name: one.name,
        kind: one.kind,
        status: one.status,
        destinationId: destinations.find((d) => d.connectionId === one.id)?.id ?? null
    }));
}

async function factsOf(ownerId: string) {
    const resource = await prisma.protectedResource.findUnique({
        where: { ownerId_selector: { ownerId, selector: DATABASE } },
        select: { planId: true }
    });
    const planned = resource?.planId
        ? await prisma.backupPlanDestination.findMany({
              where: { planId: resource.planId },
              select: { destination: { select: { kind: true } } }
          })
        : [];
    return {
        resource,
        planDestinationKinds: planned.map((row) => row.destination.kind),
        candidates: await candidatesOf(ownerId)
    };
}

/** The destination for a NAS: the one that exists, or a new one in its own folder. */
async function destinationFor(ownerId: string, target: OffsiteCandidate): Promise<string> {
    if (target.destinationId) return target.destinationId;
    const name = `NAS - ${target.name}`.slice(0, 80);
    const existing = await prisma.backupDestination.findFirst({
        where: { ownerId, name },
        select: { id: true }
    });
    if (existing) return existing.id;
    return (
        await createDestination(ownerId, {
            kind: "connection",
            name,
            connectionId: target.connectionId,
            basePath: "polaris-backups"
        })
    ).id;
}

async function plannedOnce(key: string): Promise<boolean> {
    if (await getSetting(key).catch(() => null)) return false;
    await setSetting(key, new Date().toISOString());
    return true;
}

export type OwnProtection = ProtectionDecision & { readonly ownerId?: string };

/**
 * One pass: protect the Polaris database off this machine when a NAS makes that
 * possible and nothing does yet. Returns what it decided.
 */
export async function ensureOwnProtection(): Promise<OwnProtection> {
    const admins = await prisma.user.findMany({
        where: { isAdmin: true, ...VISIBLE_USER },
        orderBy: { createdAt: "asc" },
        select: { id: true },
        take: 20
    });
    for (const admin of admins) {
        const decision = decideProtection(await factsOf(admin.id));
        if (decision.action === "none") {
            if (decision.reason === "offsite") return { ...decision, ownerId: admin.id };
            continue;
        }
        const ownerId = admin.id;
        const t = translatorFor(DEFAULT_LOCALE, "notices");
        if (decision.action === "propose") {
            // Said once: their own plan stays as it is.
            if (await plannedOnce(`backups.ownProposal.${ownerId}`)) {
                await notifyOperators({
                    permission: "system.manage",
                    event: "backups.protected",
                    title: t("ownBackup.proposeTitle"),
                    body: t("ownBackup.proposeBody", { nas: decision.target.name }),
                    href: "/apps/backups"
                }).catch(() => undefined);
            }
            return { ...decision, ownerId };
        }
        await ensureDefaultDestinations(ownerId);
        const destinationId = await destinationFor(ownerId, decision.target);
        const resource = await protectResource(ownerId, { target: { kind: "polaris-database" } });
        // enigma:allow-query-in-loop - runs once: this branch returns, so only the first admin that needs a plan reaches it.
        const known = await prisma.backupPlan.findFirst({
            where: { ownerId, name: OWN_PLAN_NAME },
            select: { id: true }
        });
        const plan = await savePlan(
            ownerId,
            {
                name: OWN_PLAN_NAME,
                every: "daily",
                keepLast: 14,
                keepDays: 0,
                maxBytes: 0,
                notifyOnFailure: true,
                destinationIds: [destinationId]
            },
            known?.id
        );
        await setResourcePlan(ownerId, resource.id, plan.id);
        await notifyOperators({
            permission: "system.manage",
            event: "backups.protected",
            title: t("ownBackup.createdTitle"),
            body: t("ownBackup.createdBody", { nas: decision.target.name }),
            href: "/apps/backups"
        }).catch(() => undefined);
        return { ...decision, ownerId };
    }
    return { action: "none", reason: "no-nas" };
}

/**
 * Take a copy of Polaris's own data now, because a disk is failing: make sure it
 * is protected off the machine first, then run the backup. Resolves to what was
 * started, or why nothing was.
 */
export async function copyOwnDataNow(): Promise<"started" | "no-owner" | "failed"> {
    await ensureOwnProtection().catch(() => undefined);
    const resource = await prisma.protectedResource.findFirst({
        where: { selector: DATABASE, status: "active", owner: { isAdmin: true, ...VISIBLE_USER } },
        // The one with a plan off this machine first, the oldest otherwise.
        orderBy: [{ planId: { sort: "asc", nulls: "last" } }, { createdAt: "asc" }],
        select: { id: true }
    });
    if (!resource) {
        // Nothing was protected yet: the database is protected on demand, to
        // the default destination, which is better than no copy at all.
        const admin = await prisma.user.findFirst({
            where: { isAdmin: true, ...VISIBLE_USER },
            orderBy: { createdAt: "asc" },
            select: { id: true }
        });
        if (!admin) return "no-owner";
        await ensureDefaultDestinations(admin.id);
        const created = await protectResource(admin.id, { target: { kind: "polaris-database" } });
        return runIt(created.id);
    }
    return runIt(resource.id);
}

async function runIt(resourceId: string): Promise<"started" | "failed"> {
    try {
        const outcome = await runBackup(resourceId, { trigger: "manual" });
        return outcome.status === "failed" ? "failed" : "started";
    } catch {
        return "failed";
    }
}
