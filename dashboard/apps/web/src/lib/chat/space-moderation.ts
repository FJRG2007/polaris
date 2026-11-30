/**
 * Where a space's signed moderation rules are kept and served
 * (docs/chat-e2ee-moderation.md). Server-only.
 *
 * The server stores the record and hands it to the space's members; it does
 * not enforce it on sealed messages, which it cannot read. It does check what
 * it is given, so nothing malformed reaches a member: the writer runs the
 * space, signed it with the account key it published, for this space, at a
 * version past the one held. A member's device checks the signature again
 * against the key log before applying a single rule, so a server that forged
 * or swapped a record would be refused there.
 *
 * One setting row per space, written compare-and-swap so two admins saving at
 * once cannot both win, and removed with the space (`forgetSpaceModeration`).
 * No row is the default: no rules, nothing changes for anybody.
 */

import { prisma } from "@polaris/db";
import * as rules from "./space-moderation-rules";
import { createPublicKey, verify } from "node:crypto";
import { getSetting, setSetting, swapSetting } from "@/lib/setting-store";
import { ChatAccessError, requireSpace, spaceAccess, type ChatActor } from "./access";

const keyFor = (spaceId: string) => `chat.spaceModeration.${spaceId}`;

/** What a member is handed: the signed record, and who signed it as the server knows them. */
export interface ServedPolicy extends rules.SignedPolicy {
    readonly signerName: string | null;
    /** Whether the signer runs the space today; a device stops applying a record whose signer no longer does. */
    readonly signerRunsSpace: boolean;
}

function readStored(raw: string | null): rules.SignedPolicy | null {
    if (!raw) return null;
    try {
        const parsed = rules.signedPolicySchema.safeParse(JSON.parse(raw));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

/** The space's record for one of its members; null when it has none. */
export async function spaceModeration(actor: ChatActor, spaceId: string): Promise<ServedPolicy | null> {
    await requireSpace(actor, spaceId);
    const stored = readStored(await getSetting(keyFor(spaceId)));
    if (!stored) return null;
    const [signer, standing] = await Promise.all([
        prisma.user.findUnique({ where: { id: stored.signerId }, select: { name: true } }),
        spaceAccess({ id: stored.signerId }, spaceId)
    ]);
    return { ...stored, signerName: signer?.name ?? null, signerRunsSpace: standing === "owner" || standing === "admin" };
}

/** Whether `signature` is the account's over `payload`, under its published Ed25519 key. */
export function verifySigned(signPublicKey: Uint8Array, payload: string, signature: string): boolean {
    try {
        const key = createPublicKey({
            key: { kty: "OKP", crv: "Ed25519", x: Buffer.from(signPublicKey).toString("base64url") },
            format: "jwk"
        });
        return verify(null, rules.signedBytes(payload), key, Buffer.from(signature, "base64url"));
    } catch {
        return false;
    }
}

/**
 * Store a new record for a space its writer runs. Refused when it does not
 * parse, is for another space, is not signed by the writer's published key,
 * or is not newer than the one held.
 */
export async function setSpaceModeration(actor: ChatActor, spaceId: string, input: rules.SignedPolicy): Promise<void> {
    await requireSpace(actor, spaceId, "admin");
    const signed = rules.signedPolicySchema.parse(input);
    const policy = rules.decodePolicy(signed.payload);
    if (!policy || policy.spaceId !== spaceId || signed.signerId !== actor.id) {
        throw new ChatAccessError({ key: "errors.moderationRulesRefused" });
    }
    const key = await prisma.chatAccountKey.findUnique({
        where: { userId: actor.id },
        select: { akVersion: true, signPublicKey: true }
    });
    if (!key || key.akVersion !== signed.akVersion || !verifySigned(new Uint8Array(key.signPublicKey), signed.payload, signed.signature)) {
        throw new ChatAccessError({ key: "errors.moderationRulesUnsigned" });
    }
    const raw = await getSetting(keyFor(spaceId));
    const held = readStored(raw);
    const heldVersion = held ? (rules.decodePolicy(held.payload)?.version ?? 0) : 0;
    if (policy.version <= heldVersion) throw new ChatAccessError({ key: "errors.moderationRulesStale" });
    if (!(await swapSetting(keyFor(spaceId), raw, JSON.stringify(signed)))) {
        throw new ChatAccessError({ key: "errors.moderationRulesStale" });
    }
}

/** Drop a deleted space's record. */
export async function forgetSpaceModeration(spaceId: string): Promise<void> {
    await setSetting(keyFor(spaceId), null);
}
