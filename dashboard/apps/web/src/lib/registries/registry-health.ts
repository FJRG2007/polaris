/**
 * Notices a registry login that stopped working before a deploy finds out.
 *
 * Each login is signed in with once a day, the way the "Test connection" button
 * does, and its owner is told the first time it is refused. A token given an
 * expiry day is also announced two weeks ahead. A registry that did not answer
 * says nothing about the login, so it changes nothing.
 */

import { prisma } from "@polaris/db";
import { REGISTRY_EXPIRY_NOTICE_DAYS, daysUntil } from "./registry-form";
import { opened, probeRegistryLogin } from "@/lib/registry-credential-service";

const DAY_MS = 24 * 3_600_000;
/** How many logins one pass signs in with; the rest wait for the next hour. */
const BATCH = 100;
/** How many registries are asked at once. */
const AT_ONCE = 5;

const SELECT = {
    id: true,
    name: true,
    registry: true,
    ownerId: true,
    orgId: true,
    lastTestOk: true,
    expiresAt: true
} as const;

interface Login {
    readonly id: string;
    readonly name: string;
    readonly registry: string;
    readonly ownerId: string;
    readonly orgId: string | null;
}

/** Who is told: whoever added it, or the organization's owner once they left. */
async function toldAbout(login: Login): Promise<string> {
    if (!login.orgId) return login.ownerId;
    const org = await prisma.organization.findUnique({
        where: { id: login.orgId },
        select: {
            ownerId: true,
            members: { where: { userId: login.ownerId }, select: { userId: true }, take: 1 }
        }
    });
    return !org || org.members.length > 0 ? login.ownerId : org.ownerId;
}

async function tell(login: Login, kind: "refused" | "expiring", days: number): Promise<void> {
    const [{ notify }, { wordsFor }] = await Promise.all([
        import("@/lib/notifications/dispatch"),
        import("@/lib/notifications/notice-words")
    ]);
    const userId = await toldAbout(login);
    const t = await wordsFor(userId, "notices");
    const name = login.name || login.registry;
    await notify({
        userId,
        event: "deploy.registry",
        title:
            kind === "refused"
                ? t("registries.refusedTitle", { name })
                : t("registries.expiringTitle", { name, days }),
        body: t(kind === "refused" ? "registries.refusedBody" : "registries.expiringBody"),
        href: "/apps/deploy/registries",
        shelf: { orgId: login.orgId },
        actionRequired: true,
        metadata: { registryId: login.id }
    });
}

export async function sweepRegistryLogins(
    now = new Date()
): Promise<{ tested: number; refused: number; expiring: number }> {
    const due = await prisma.registryCredential.findMany({
        where: {
            OR: [
                { lastTestedAt: null },
                { lastTestedAt: { lt: new Date(now.getTime() - DAY_MS) } }
            ]
        },
        orderBy: { lastTestedAt: { sort: "asc", nulls: "first" } },
        take: BATCH,
        select: {
            ...SELECT,
            username: true,
            updatedAt: true,
            encryptedPassword: true,
            passwordNonce: true,
            passwordKeyId: true
        }
    });
    const admins = new Set(
        (
            await prisma.user.findMany({
                where: { id: { in: due.map((login) => login.ownerId) }, isAdmin: true },
                select: { id: true }
            })
        ).map((user) => user.id)
    );
    let refused = 0;
    for (let at = 0; at < due.length; at += AT_ONCE) {
        await Promise.all(
            due.slice(at, at + AT_ONCE).map(async (login) => {
                const password = opened(login);
                // The same reach as testing it by hand: for anybody but an
                // administrator, a private address would be a way to look around
                // the network Polaris sits on.
                const result =
                    password === null
                        ? "denied"
                        : await probeRegistryLogin(login.registry, login.username, password, {
                              allowPrivate: admins.has(login.ownerId)
                          }).catch(() => "unreachable" as const);
                const answered = result === "ok" || result === "denied";
                // Only if nobody changed it meanwhile: the answer is about the old one.
                const written = await prisma.registryCredential.updateMany({
                    where: { id: login.id, updatedAt: login.updatedAt },
                    data: {
                        lastTestedAt: now,
                        ...(answered ? { lastTestOk: result === "ok" } : {})
                    }
                });
                if (written.count === 0 || result !== "denied" || login.lastTestOk === false)
                    return;
                refused += 1;
                await tell(login, "refused", 0).catch((error: unknown) =>
                    console.error("[registries] telling about a refused login failed", error)
                );
            })
        );
    }

    const near = await prisma.registryCredential.findMany({
        where: {
            expiryWarnedAt: null,
            expiresAt: { lte: new Date(now.getTime() + REGISTRY_EXPIRY_NOTICE_DAYS * DAY_MS) }
        },
        orderBy: { expiresAt: "asc" },
        take: BATCH,
        select: SELECT
    });
    let expiring = 0;
    for (const login of near) {
        if (!login.expiresAt) continue;
        const claimed = await prisma.registryCredential.updateMany({
            where: { id: login.id, expiryWarnedAt: null, expiresAt: login.expiresAt },
            data: { expiryWarnedAt: now }
        });
        if (claimed.count === 0) continue;
        expiring += 1;
        const days = daysUntil(login.expiresAt.toISOString().slice(0, 10), now);
        await tell(login, "expiring", Math.max(0, days)).catch((error: unknown) =>
            console.error("[registries] telling about an expiring login failed", error)
        );
    }
    return { tested: due.length, refused, expiring };
}
