/**
 * Which organisation recovery key (`ORK`, docs/chat-e2ee-mls.md "Recovery")
 * an account's history falls back to, for the legacy migration. Kept apart
 * from `recovery-service.ts` so the migrator needs nothing but the database.
 */

import { prisma } from "@polaris/db";
import * as policy from "./recovery-policy";
import { conversationAudiencePage } from "@/lib/chat/access";

/** How an `ORK` is named as a `ChatHistoryKey` recipient. */
export function recoveryRecipient(keyId: string): string {
    return `ork:${keyId}`;
}

/**
 * The live `ORK` of each scope these accounts belong to, by the same rule as an
 * account's own shares (the organisation joined or created first, else the
 * instance). Scopes with no key yet are left out; one key per scope, the oldest.
 */
export async function liveRecoveryKeysFor(userIds: readonly string[]): Promise<Array<{ id: string; hpkePublicKey: Uint8Array }>> {
    if (userIds.length === 0) return [];
    const ids = [...userIds];
    const [memberships, owned] = await Promise.all([
        prisma.organizationMember.findMany({
            where: { userId: { in: ids } },
            orderBy: { createdAt: "asc" },
            select: { userId: true, orgId: true, createdAt: true }
        }),
        prisma.organization.findMany({
            where: { ownerId: { in: ids } },
            orderBy: { createdAt: "asc" },
            select: { id: true, ownerId: true, createdAt: true }
        })
    ]);
    // Rows come oldest first, so the first one seen per account is its earliest.
    const firstMembership = new Map<string, { orgId: string; createdAt: Date }>();
    for (const row of memberships) if (!firstMembership.has(row.userId)) firstMembership.set(row.userId, row);
    const firstOwned = new Map<string, { id: string; createdAt: Date }>();
    for (const row of owned) if (!firstOwned.has(row.ownerId)) firstOwned.set(row.ownerId, row);
    const scopes = new Set<string>();
    for (const userId of ids) {
        const orgId = policy.firstOrg(firstMembership.get(userId), firstOwned.get(userId));
        scopes.add(orgId ? `org:${orgId}` : "instance");
    }
    const keys = await prisma.chatRecoveryKey.findMany({
        // A key a signed one superseded is sealed to no more.
        where: { scope: { in: [...scopes] }, retiredAt: null, supersededAt: null },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { id: true, scope: true, hpkePublicKey: true },
        take: 200
    });
    const seen = new Set<string>();
    return keys.flatMap((key) => {
        if (seen.has(key.scope)) return [];
        seen.add(key.scope);
        return [{ id: key.id, hpkePublicKey: new Uint8Array(key.hpkePublicKey) }];
    });
}
/** A live `ORK` its creator signed, with the creator's logged public keys to check the statement against. */
export interface SignedRecoveryKey {
    id: string;
    scope: string;
    hpkePublicKey: Uint8Array;
    threshold: number;
    signature: Uint8Array;
    signer: { userId: string; akVersion: number; signPublicKey: Uint8Array; hpkePublicKey: Uint8Array; };
}

/** Accounts `signedRecoveryKeysFor` reads the scopes of per query. */
const SCOPE_PAGE = 1000;
/** Scopes one conversation's members span that get an `ork:` envelope at most. */
export const MAX_CONVERSATION_RECOVERY_KEYS = 20;
/** People per audience page, and pages read: the 10,000 members a committer seals to. */
const AUDIENCE_PAGE = 100;
const AUDIENCE_PAGES = 100;

/**
 * The live, signed `ORK` of every scope these accounts belong to - what a
 * committing device seals each epoch's history key to besides the members
 * (the `org` envelope of the proposal), so a member who loses every device and
 * factor gets the history back through their scope's custodians. A key with no
 * signature (created before statements existed) or whose creator has no
 * account key any more is left out: nothing a device could check.
 */
export async function signedRecoveryKeysFor(userIds: readonly string[]): Promise<SignedRecoveryKey[]> {
    const live = new Map<string, Uint8Array>();
    for (let at = 0; at < userIds.length && live.size < MAX_CONVERSATION_RECOVERY_KEYS; at += SCOPE_PAGE)
        for (const key of await liveRecoveryKeysFor(userIds.slice(at, at + SCOPE_PAGE))) live.set(key.id, key.hpkePublicKey);
    if (!live.size) return [];
    const rows = await prisma.chatRecoveryKey.findMany({
        where: { id: { in: [...live.keys()].slice(0, MAX_CONVERSATION_RECOVERY_KEYS) }, retiredAt: null, supersededAt: null, signature: { not: null } },
        select: { id: true, scope: true, hpkePublicKey: true, threshold: true, signature: true, createdById: true }
    });
    const signers = await prisma.chatAccountKey.findMany({
        where: { userId: { in: [...new Set(rows.map((row) => row.createdById))] } },
        select: { userId: true, akVersion: true, signPublicKey: true, hpkePublicKey: true }
    });
    const byId = new Map(signers.map((signer) => [signer.userId, signer]));
    return rows.flatMap((row) => {
        const signer = byId.get(row.createdById);
        if (!signer || !row.signature) return [];
        return [
            {
                id: row.id,
                scope: row.scope,
                hpkePublicKey: new Uint8Array(row.hpkePublicKey),
                threshold: row.threshold,
                signature: new Uint8Array(row.signature),
                signer: {
                    userId: signer.userId,
                    akVersion: signer.akVersion,
                    signPublicKey: new Uint8Array(signer.signPublicKey),
                    hpkePublicKey: new Uint8Array(signer.hpkePublicKey)
                }
            }
        ];
    });
}

/** The signed recovery keys of the scopes the conversation's members (the `@` list, as `userId` reaches it) belong to. */
export async function conversationRecoveryKeys(userId: string, channelId: string): Promise<SignedRecoveryKey[]> {
    const audience: string[] = [];
    for (let after: string | undefined, pages = 0; pages < AUDIENCE_PAGES; pages++) {
        const page = (await conversationAudiencePage({ id: userId }, channelId, after, AUDIENCE_PAGE)) ?? [];
        audience.push(...page);
        if (page.length < AUDIENCE_PAGE) break;
        after = page[page.length - 1];
    }
    return signedRecoveryKeysFor(audience);
}
