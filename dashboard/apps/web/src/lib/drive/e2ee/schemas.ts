/**
 * The body of `/api/drive/e2ee`, checked before anything reads it. Every
 * binary value is base64url of an exact or bounded length, so a body can never
 * carry more than the envelope it claims to be.
 */

import { z } from "zod";

const BASE64URL = /^[A-Za-z0-9_-]+$/;

/** base64url of exactly `bytes` bytes, unpadded. */
const exactBytes = (bytes: number) => z.string().length(Math.ceil((bytes * 4) / 3)).regex(BASE64URL);

/** Ed25519 public key. */
const signPublicKey = exactBytes(32);
/** X-Wing public key (ML-KEM-768 1184 + X25519 32). */
const hpkePublicKey = exactBytes(1216);
/** The Drive key wrapped under the account key: version, nonce, 32-byte key, tag. */
const driveKeyEnvelope = exactBytes(1 + 12 + 32 + 16);
/** A 32-byte key sealed with the hybrid envelope: header, X-Wing encapsulation, key, tag. */
const hybridKeyEnvelope = exactBytes(7 + 1120 + 32 + 16);
const version = z.number().int().min(1).max(0x7fffffff);
const grantId = z.string().uuid();

export const driveE2eeBody = z.discriminatedUnion("op", [
    z.object({ op: z.literal("state") }),
    z.object({
        op: z.literal("create-drive-key"),
        dkVersion: version,
        akVersion: version,
        signPublicKey,
        hpkePublicKey,
        envelope: driveKeyEnvelope,
        rootEnvelope: hybridKeyEnvelope
    }),
    z.object({ op: z.literal("turn-on") }),
    z.object({ op: z.literal("turn-off") }),
    z.object({ op: z.literal("set-padding"), padding: z.boolean() }),
    z.object({ op: z.literal("grants") }),
    z.object({ op: z.literal("approve-grant"), grantId, sealedKey: hybridKeyEnvelope }),
    z.object({ op: z.literal("refuse-grant"), grantId }),
    z.object({ op: z.literal("revoke-grant"), grantId })
]);

export type DriveE2eeBody = z.infer<typeof driveE2eeBody>;
