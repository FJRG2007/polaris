/**
 * The body of `/api/drive/e2ee`, checked before anything reads it. Every
 * binary value is base64url of an exact or bounded length, so a body can never
 * carry more than the envelope it claims to be.
 */

import { z } from "zod";

const BASE64URL = /^[A-Za-z0-9_-]+$/;

/** base64url of exactly `bytes` bytes, unpadded. */
const exactBytes = (bytes: number) =>
    z
        .string()
        .length(Math.ceil((bytes * 4) / 3))
        .regex(BASE64URL);

/** Ed25519 public key. */
const signPublicKey = exactBytes(32);
/** X-Wing public key (ML-KEM-768 1184 + X25519 32). */
const hpkePublicKey = exactBytes(1216);
/** The Drive key wrapped under the account key: version, nonce, 32-byte key, tag. */
const driveKeyEnvelope = exactBytes(1 + 12 + 32 + 16);
/** A 32-byte key sealed with the hybrid envelope: header, X-Wing encapsulation, key, tag. */
const hybridKeyEnvelope = exactBytes(7 + 1120 + 32 + 16);
const version = z.number().int().min(1).max(0x7fffffff);
/**
 * A UUID, lowercased before anything uses it: ids reach storage paths and the
 * browser's key bindings, and one id in two spellings would be two names on
 * a case-sensitive storage and two different bindings.
 */
export const lowerUuid = z
    .string()
    .uuid()
    .transform((value) => value.toLowerCase());
const grantId = lowerUuid;

/** Bytes a node's sealed name and listing facts may take: version, nonce, padded JSON, tag. */
export const METADATA_MAX_BYTES = 4096;
/** Children one listing page answers. */
export const NODES_PAGE = 1000;
/** A folder key or content key wrapped under the parent folder key: version, nonce, key, tag. */
const wrappedKey = exactBytes(1 + 12 + 32 + 16);
const metadata = z
    .string()
    .min(Math.ceil(((1 + 12 + 64 + 16) * 4) / 3))
    .max(Math.ceil((METADATA_MAX_BYTES * 4) / 3))
    .regex(BASE64URL);
const nameTag = exactBytes(32);
const signature = exactBytes(64);
const nodeId = lowerUuid;
/** The root, or a node of this account's tree. */
const parentId = z.union([z.literal("root"), lowerUuid]);
/** The size of a sealed blob: at least its header and one sealed chunk, at most 1 TiB. */
export const SEALED_MAX_BYTES = 2 ** 40;
const sealedSize = z
    .number()
    .int()
    .min(1 + 32 + 16)
    .max(SEALED_MAX_BYTES);
const nodeFields = { parentId, keyVersion: version, wrappedKey, metadata, nameTag, signature };

/** A sealed thumbnail: header, a padded WebP of at most 256 px and its tags. */
export const THUMBNAIL_MAX_BYTES = 64 * 1024;
/** Thumbnails one request may ask for: about one screen of rows. */
export const THUMBNAILS_PAGE = 100;
const thumbnail = z
    .string()
    .min(66)
    .max(Math.ceil((THUMBNAIL_MAX_BYTES * 4) / 3))
    .regex(BASE64URL);

export const driveE2eeBody = z.discriminatedUnion("op", [
    z.object({ op: z.literal("state") }),
    z.object({
        op: z.literal("create-drive-key"),
        dkVersion: version,
        akVersion: version,
        signPublicKey,
        hpkePublicKey,
        envelope: driveKeyEnvelope,
        rootEnvelope: hybridKeyEnvelope,
        // Optional only for a tab opened before it was sent: a root left unsigned is made again on the next open.
        rootSignature: signature.optional()
    }),
    z.object({ op: z.literal("sign-root"), dkVersion: version, rootSignature: signature }),
    z.object({
        op: z.literal("replace-root"),
        dkVersion: version,
        rootEnvelope: hybridKeyEnvelope,
        rootSignature: signature
    }),
    z.object({ op: z.literal("turn-on") }),
    z.object({ op: z.literal("turn-off") }),
    z.object({ op: z.literal("set-padding"), padding: z.boolean() }),
    z.object({ op: z.literal("grants") }),
    z.object({ op: z.literal("approve-grant"), grantId, sealedKey: hybridKeyEnvelope }),
    z.object({ op: z.literal("refuse-grant"), grantId }),
    z.object({ op: z.literal("revoke-grant"), grantId }),
    z.object({ op: z.literal("nodes"), parentId, after: nodeId.optional() }),
    z.object({ op: z.literal("node"), id: nodeId }),
    z.object({ op: z.literal("create-folder"), id: nodeId, ...nodeFields }),
    z.object({
        op: z.literal("create-file"),
        id: nodeId,
        versionId: nodeId,
        blobId: nodeId,
        sealedSize,
        ...nodeFields
    }),
    z.object({ op: z.literal("update-node"), id: nodeId, ...nodeFields }),
    z.object({ op: z.literal("delete-node"), id: nodeId }),
    z.object({ op: z.literal("set-thumbnail"), id: nodeId, thumbnail }),
    z.object({ op: z.literal("thumbnails"), ids: z.array(nodeId).min(1).max(THUMBNAILS_PAGE) })
]);

export type DriveE2eeBody = z.infer<typeof driveE2eeBody>;
