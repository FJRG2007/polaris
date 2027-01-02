/**
 * Keeping Polaris's own data off the machine it runs on, with no setup.
 *
 * Gathers the facts `default-protection.ts` decides on and acts on the answer:
 * when an administrator has a NAS connected and nothing copies the Polaris
 * database anywhere but this machine's own disk, a daily plan to that NAS is
 * created and attached. Runs on a timer and again the moment a disk is failing
 * (`copyOwnDataNow`). Never touches a plan that exists, never brings back one
 * of its own the operator removed, and never throws at its caller: protection
 * that cannot be set up is retried on the next pass.
 *
 * Server-only.
 */

import { ensureDefaultDestinations, runBackup } from "./service";
import { BackupRunningError } from "./runs";
import { NAS_KINDS } from "./nas-kinds";
import { buildSelector } from "./schemas";
import { prisma, VISIBLE_USER } from "@polaris/db";
import { createDestination, protectResource, savePlan, setResourcePlan } from "./manage";
import {
    OWN_PLAN_NAME,
    decideProtection,
    isOffsite,
    type OffsiteCandidate,
    type ProtectionDecision,
    type ProtectionFacts
} from "./default-protection";
import { DEFAULT_LOCALE } from "@polaris/core";
import { inBatches } from "@/lib/chat/bounded";
import { translatorFor } from "@/lib/i18n/translate";
import { getSetting, setSetting } from "@/lib/setting-store";
import { notifyOperators } from "@/lib/notifications/operators";

const DATABASE = buildSelector("polaris-database");

/** Set once Polaris made its own plan for an owner, so removing it sticks. */
const ownPlanKey = (ownerId: string) => `backups.ownPlan.${ownerId}`;

const PLAN_KINDS = {
    plan: { select: { destinations: { select: { destination: { select: { kind: true } } } } } }
} as const;

type WithPlanKinds = { plan: { destinations: { destination: { kind: string } }[] } | null };

const planKindsOf = (row: WithPlanKinds): string[] =>
    row.plan?.destinations.map((one) => one.destination.kind) ?? [];

export async function candidatesOf(ownerId: string): Promise<OffsiteCandidate[]> {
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

async function factsOf(ownerId: string): Promise<ProtectionFacts> {
    const [resource, candidates, named, created] = await Promise.all([
        prisma.protectedResource.findUnique({
            where: { ownerId_selector: { ownerId, selector: DATABASE } },
            select: { planId: true, ...PLAN_KINDS }
        }),
        candidatesOf(ownerId),
        prisma.backupPlan.count({ where: { ownerId, name: OWN_PLAN_NAME } }),
        getSetting(ownPlanKey(ownerId)).catch(() => null)
    ]);
    return {
        resource: resource ? { planId: resource.planId } : null,
        planDestinationKinds: resource ? planKindsOf(resource) : [],
        candidates,
        createdBefore: Boolean(created),
        namedPlanExists: named > 0
    };
}

/** The destination for a NAS: the one that exists, or a new one in its own folder. */
export async function destinationFor(ownerId: string, target: OffsiteCandidate): Promise<string> {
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
    const decided = await inBatches(admins, 4, async (admin) => ({
        ownerId: admin.id,
        decision: decideProtection(await factsOf(admin.id))
    }));
    // Any administrator's plan that already copies it off this machine is enough.
    const covered = decided.find(
        (one) => one.decision.action === "none" && one.decision.reason === "offsite"
    );
    if (covered) return { ...covered.decision, ownerId: covered.ownerId };
    const acting = decided.find((one) => one.decision.action !== "none");
    if (!acting) {
        const removed = decided.find(
            (one) => one.decision.action === "none" && one.decision.reason === "removed"
        );
        return removed
            ? { ...removed.decision, ownerId: removed.ownerId }
            : { action: "none", reason: "no-nas" };
    }
    const { ownerId, decision } = acting;
    if (decision.action === "none") return { ...decision, ownerId };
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
    const plan = await savePlan(ownerId, {
        name: OWN_PLAN_NAME,
        every: "daily",
        keepLast: 14,
        keepDays: 0,
        maxBytes: 0,
        notifyOnFailure: true,
        destinationIds: [destinationId]
    });
    await setResourcePlan(ownerId, resource.id, plan.id);
    await setSetting(ownPlanKey(ownerId), plan.id);
    await notifyOperators({
        permission: "system.manage",
        event: "backups.protected",
        title: t("ownBackup.createdTitle"),
        body: t("ownBackup.createdBody", { nas: decision.target.name }),
        href: "/apps/backups"
    }).catch(() => undefined);
    return { ...decision, ownerId };
}

const ownResources = () =>
    ({
        selector: DATABASE,
        status: "active",
        owner: { isAdmin: true, ...VISIBLE_USER }
    }) as const;

/** Whether a plan already copies Polaris's own data to another machine. */
export async function ownDataOffsite(): Promise<boolean> {
    const rows = await prisma.protectedResource.findMany({
        where: ownResources(),
        select: PLAN_KINDS,
        take: 20
    });
    return rows.some((row) => isOffsite(planKindsOf(row)));
}

/** Which copy of Polaris's own data an emergency backup runs, and whether it lands off this machine. */
export interface OwnCopyTarget {
    readonly resourceId: string;
    readonly offsite: boolean;
}

/**
 * Make sure Polaris's own data is protected (off the machine when a NAS makes
 * that possible) and say which copy to run: one whose plan lands on another
 * machine first, the oldest otherwise. Null with no administrator to own it.
 */
export async function prepareOwnCopy(): Promise<OwnCopyTarget | null> {
    await ensureOwnProtection().catch(() => undefined);
    const rows = await prisma.protectedResource.findMany({
        where: ownResources(),
        orderBy: { createdAt: "asc" },
        select: { id: true, ...PLAN_KINDS },
        take: 20
    });
    const chosen = rows.find((row) => isOffsite(planKindsOf(row))) ?? rows[0];
    if (chosen) return { resourceId: chosen.id, offsite: isOffsite(planKindsOf(chosen)) };
    // Nothing was protected yet: the database is protected on demand, to the
    // default destination on this machine, which is better than no copy at all.
    const admin = await prisma.user.findFirst({
        where: { isAdmin: true, ...VISIBLE_USER },
        orderBy: { createdAt: "asc" },
        select: { id: true }
    });
    if (!admin) return null;
    await ensureDefaultDestinations(admin.id);
    const created = await protectResource(admin.id, { target: { kind: "polaris-database" } });
    return { resourceId: created.id, offsite: false };
}

export interface OwnCopyResult {
    readonly status: "started" | "no-owner" | "failed";
    /** Whether the copy lands on another machine, not this one's own disk. */
    readonly offsite: boolean;
}

/**
 * Take a copy of Polaris's own data now, because a disk is failing: make sure it
 * is protected off the machine first, then run the backup. Resolves to what was
 * started and where it lands, or why nothing was.
 */
export async function copyOwnDataNow(): Promise<OwnCopyResult> {
    const target = await prepareOwnCopy();
    if (!target) return { status: "no-owner", offsite: false };
    return { status: await runOwnCopy(target.resourceId), offsite: target.offsite };
}

export async function runOwnCopy(resourceId: string): Promise<"started" | "failed"> {
    try {
        const outcome = await runBackup(resourceId, { trigger: "manual" });
        return outcome.status === "failed" ? "failed" : "started";
    } catch (error) {
        return error instanceof BackupRunningError ? "started" : "failed";
    }
}
