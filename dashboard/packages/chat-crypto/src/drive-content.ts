/**
 * A Drive file's content sealed in the browser (docs/drive-e2ee-proposal.md
 * 3.3, 3.4, 3.10). The server and the storage behind it (the instance's disk,
 * a NAS, a cloud connection) hold an opaque blob whose size is rounded up.
 *
 *     CK         = 32 random bytes per file version (never derived from the
 *                  content: no convergent encryption, 3.12)
 *     commitment = HMAC-SHA256(HKDF(CK, "commit"), binding)
 *     EK         = HKDF(CK, "content")
 *     binding    = canonical(LABEL, nodeId, versionId)
 *     padded     = plain || 0^(padme(size) - size)          (Padme, PURBs [26])
 *     sealed     = version(1) || commitment(32) || chunk_0 || ... || chunk_n
 *     chunk_i    = AES-256-GCM(EK, nonce_i, padded[i * 64 KiB, 64 KiB], aad = binding)
 *     nonce_i    = 0^7 || uint32_be(i) || last(1)
 *
 * The STREAM construction of age and Tink: a counter nonce with the last chunk
 * flagged, so a blob truncated at a chunk boundary, reordered or extended does
 * not open. AES-GCM does not commit to its key, so the header carries a key
 * commitment that is checked before anything is decrypted, and the binding ties
 * the ciphertext to the node and version it was written for: a server cannot
 * move one file's blob under another's key or another node.
 *
 * Chunk `i` starts at `HEADER_BYTES + i * (64 KiB + 16)`, so a byte range of the
 * clear file maps to a ciphertext range with no lookup (3.4). The clear size
 * travels in the sealed, signed metadata, never in clear.
 */

import { canonical, owned, randomBytes } from "./bytes";

export const DRIVE_CONTENT_VERSION = 1;
export const CONTENT_KEY_BYTES = 32;
/** Clear bytes per chunk. */
export const CONTENT_CHUNK_BYTES = 64 * 1024;
const TAG_BYTES = 16;
const NONCE_BYTES = 12;
const COMMITMENT_BYTES = 32;
export const CONTENT_HEADER_BYTES = 1 + COMMITMENT_BYTES;
export const SEALED_CHUNK_BYTES = CONTENT_CHUNK_BYTES + TAG_BYTES;
const MAX_CHUNKS = 0xffffffff;
const LABEL = "polaris/drive-e2ee/content/v1";

export class ContentOpenError extends Error {
    constructor() {
        super("The file could not be opened");
        this.name = "ContentOpenError";
    }
}

/** Where a sealed version belongs. Both ids are bound into every chunk. */
export interface ContentBinding {
    readonly nodeId: string;
    readonly versionId: string;
}

/**
 * Padme (Nikitin et al., PETS 2019): the size rounded up so that at most
 * O(log log size) bits of it remain, at most about 12% more bytes.
 */
export function padme(size: number): number {
    if (!Number.isSafeInteger(size) || size < 0) throw new RangeError("A size is a whole number of bytes");
    if (size < 2) return size;
    const exponent = Math.floor(Math.log2(size));
    const sizeBits = Math.floor(Math.log2(exponent)) + 1;
    const lastBits = exponent - sizeBits;
    const step = 2 ** lastBits;
    return Math.ceil(size / step) * step;
}

const chunkCountOf = (paddedSize: number): number => Math.max(1, Math.ceil(paddedSize / CONTENT_CHUNK_BYTES));

/** The size padding gives a file of `plainSize` bytes (`padded = false` keeps it exact). */
export function paddedSize(plainSize: number, padded = true): number {
    if (!Number.isSafeInteger(plainSize) || plainSize < 0) throw new RangeError("A size is a whole number of bytes");
    return padded ? padme(plainSize) : plainSize;
}

/** Bytes a sealed blob of `padded` clear bytes takes. */
export function sealedContentSize(padded: number): number {
    return CONTENT_HEADER_BYTES + chunkCountOf(padded) * TAG_BYTES + padded;
}

/** How many chunks a sealed blob of `sealedSize` bytes carries; null for a size no sealer writes. */
export function chunksInSealed(sealedSize: number): number | null {
    const body = sealedSize - CONTENT_HEADER_BYTES;
    if (!Number.isSafeInteger(body) || body < TAG_BYTES) return null;
    const chunks = Math.ceil(body / SEALED_CHUNK_BYTES);
    const lastSealed = body - (chunks - 1) * SEALED_CHUNK_BYTES;
    return lastSealed >= TAG_BYTES ? chunks : null;
}

/** The chunks a clear byte range `[start, end)` needs, and where they sit in the blob. */
export function cipherRangeFor(start: number, end: number, sealedSize: number): { firstChunk: number; lastChunk: number; cipherStart: number; cipherEnd: number } {
    const chunks = chunksInSealed(sealedSize);
    if (chunks === null || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start)
        throw new RangeError("Not a byte range of this file");
    const firstChunk = Math.floor(start / CONTENT_CHUNK_BYTES);
    const lastChunk = Math.min(chunks - 1, Math.floor((end - 1) / CONTENT_CHUNK_BYTES));
    if (firstChunk > lastChunk) throw new RangeError("Not a byte range of this file");
    const cipherStart = CONTENT_HEADER_BYTES + firstChunk * SEALED_CHUNK_BYTES;
    const cipherEnd = Math.min(sealedSize, CONTENT_HEADER_BYTES + (lastChunk + 1) * SEALED_CHUNK_BYTES);
    return { firstChunk, lastChunk, cipherStart, cipherEnd };
}

function nonce(index: number, last: boolean): Uint8Array<ArrayBuffer> {
    const out = new Uint8Array(NONCE_BYTES);
    new DataView(out.buffer).setUint32(7, index, false);
    out[11] = last ? 1 : 0;
    return out;
}

const bindingBytes = (binding: ContentBinding): Uint8Array<ArrayBuffer> => {
    if (!binding.nodeId || !binding.versionId) throw new RangeError("A sealed version names its node and version");
    return owned(canonical(LABEL, binding.nodeId, binding.versionId));
};

async function subkey(contentKey: Uint8Array, purpose: string): Promise<Uint8Array> {
    if (contentKey.length !== CONTENT_KEY_BYTES) throw new RangeError("A content key is 32 bytes");
    const base = await crypto.subtle.importKey("raw", owned(contentKey), "HKDF", false, ["deriveBits"]);
    const bits = await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(32), info: owned(canonical(LABEL, purpose)) }, base, 256);
    return new Uint8Array(bits);
}

async function commitmentOf(contentKey: Uint8Array, binding: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
    const secret = await subkey(contentKey, "commit");
    try {
        const mac = await crypto.subtle.importKey("raw", owned(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
        return new Uint8Array(await crypto.subtle.sign("HMAC", mac, binding));
    } finally {
        secret.fill(0);
    }
}

async function encryptionKey(contentKey: Uint8Array, usage: "encrypt" | "decrypt"): Promise<CryptoKey> {
    const secret = await subkey(contentKey, "content");
    try {
        return await crypto.subtle.importKey("raw", owned(secret), "AES-GCM", false, [usage]);
    } finally {
        secret.fill(0);
    }
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
    if (a.length !== b.length) return false;
    let diff = 0;
    for (let index = 0; index < a.length; index++) diff |= a[index]! ^ b[index]!;
    return diff === 0;
}

/** A fresh content key, one per file version. */
export function generateContentKey(): Uint8Array {
    return randomBytes(CONTENT_KEY_BYTES);
}

/** Thumbnail key (3.2): `TK = HKDF(CK, "thumb")`, so a thumbnail opens exactly where its file does. */
export function thumbnailKey(contentKey: Uint8Array): Promise<Uint8Array> {
    return subkey(contentKey, "thumb");
}

/**
 * A sealer that takes the clear file chunk by chunk, so a Worker can seal a
 * file of any size without holding it whole. `padded` is the size after
 * padding; the sealer appends the zero padding itself on `finish`.
 */
export async function createContentSealer(contentKey: Uint8Array, binding: ContentBinding, plainSize: number, padded = true) {
    const total = paddedSize(plainSize, padded);
    const chunks = chunkCountOf(total);
    if (chunks > MAX_CHUNKS) throw new RangeError("That file is too big to seal");
    const additionalData = bindingBytes(binding);
    const [cipher, commitment] = await Promise.all([encryptionKey(contentKey, "encrypt"), commitmentOf(contentKey, additionalData)]);
    let index = 0;
    let pending = new Uint8Array(0);
    let seen = 0;

    async function sealOne(part: Uint8Array): Promise<Uint8Array> {
        const iv = nonce(index, index === chunks - 1);
        index++;
        return new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData }, cipher, owned(part)));
    }

    return {
        /** The blob's first bytes: version and key commitment. */
        header(): Uint8Array {
            const out = new Uint8Array(CONTENT_HEADER_BYTES);
            out[0] = DRIVE_CONTENT_VERSION;
            out.set(commitment, 1);
            return out;
        },
        /** Feed clear bytes in order; answers the sealed chunks they complete. */
        async push(bytes: Uint8Array): Promise<Uint8Array[]> {
            seen += bytes.length;
            if (seen > plainSize) throw new RangeError("More bytes than the file was declared to hold");
            const joined = new Uint8Array(pending.length + bytes.length);
            joined.set(pending);
            joined.set(bytes, pending.length);
            const out: Uint8Array[] = [];
            let at = 0;
            // Keep the last full chunk back until `finish`: it may be the one flagged last.
            while (joined.length - at > CONTENT_CHUNK_BYTES) {
                out.push(await sealOne(joined.subarray(at, at + CONTENT_CHUNK_BYTES)));
                at += CONTENT_CHUNK_BYTES;
            }
            pending = joined.slice(at);
            return out;
        },
        /**
         * Pad and seal what is left, one chunk at a time: padding can be an
         * eighth of the file, so it is made as each chunk is sealed rather
         * than all at once.
         */
        async *finishing(): AsyncGenerator<Uint8Array, void, undefined> {
            if (seen !== plainSize) throw new RangeError("Fewer bytes than the file was declared to hold");
            let rest = pending;
            pending = new Uint8Array(0);
            let left = rest.length + (total - plainSize);
            do {
                const size = Math.min(CONTENT_CHUNK_BYTES, left);
                const part = new Uint8Array(size);
                part.set(rest.subarray(0, size));
                rest = rest.subarray(Math.min(size, rest.length));
                left -= size;
                yield await sealOne(part);
            } while (left > 0);
            if (index !== chunks) throw new RangeError("The file did not seal to the chunks it was sized for");
        },
        /** `finishing`, gathered: for a caller that holds the whole file anyway. */
        async finish(): Promise<Uint8Array[]> {
            const out: Uint8Array[] = [];
            for await (const chunk of this.finishing()) out.push(chunk);
            return out;
        }
    };
}

/** Seal a whole file held in memory. */
export async function sealContent(contentKey: Uint8Array, binding: ContentBinding, plaintext: Uint8Array, padded = true): Promise<Uint8Array> {
    const sealer = await createContentSealer(contentKey, binding, plaintext.length, padded);
    const parts = [sealer.header(), ...(await sealer.push(plaintext)), ...(await sealer.finish())];
    const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
    let at = 0;
    for (const part of parts) {
        out.set(part, at);
        at += part.length;
    }
    return out;
}

/**
 * An opener for one sealed version: checks the header's key commitment once,
 * then opens any run of chunks. `sealedSize` is the blob's whole size, which
 * says which chunk is the last.
 */
export async function createContentOpener(contentKey: Uint8Array, binding: ContentBinding, header: Uint8Array, sealedSize: number) {
    const chunks = chunksInSealed(sealedSize);
    if (chunks === null || header.length < CONTENT_HEADER_BYTES || header[0] !== DRIVE_CONTENT_VERSION) throw new ContentOpenError();
    let cipher: CryptoKey;
    let additionalData: Uint8Array<ArrayBuffer>;
    try {
        additionalData = bindingBytes(binding);
        if (!sameBytes(header.subarray(1, CONTENT_HEADER_BYTES), await commitmentOf(contentKey, additionalData))) throw new ContentOpenError();
        cipher = await encryptionKey(contentKey, "decrypt");
    } catch {
        throw new ContentOpenError();
    }
    return {
        chunks,
        /** Open the sealed chunks `bytes` holds, starting at chunk `firstChunk`. */
        async open(firstChunk: number, bytes: Uint8Array): Promise<Uint8Array> {
            const count = Math.ceil(bytes.length / SEALED_CHUNK_BYTES);
            if (!Number.isInteger(firstChunk) || firstChunk < 0 || count < 1 || firstChunk + count > chunks) throw new ContentOpenError();
            const out = new Uint8Array(bytes.length - count * TAG_BYTES);
            let at = 0;
            try {
                for (let offset = 0; offset < count; offset++) {
                    const index = firstChunk + offset;
                    const part = bytes.subarray(offset * SEALED_CHUNK_BYTES, (offset + 1) * SEALED_CHUNK_BYTES);
                    // Only the last chunk of the blob may be short.
                    if (index !== chunks - 1 && part.length !== SEALED_CHUNK_BYTES) throw new ContentOpenError();
                    const opened = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce(index, index === chunks - 1), additionalData }, cipher, owned(part)));
                    out.set(opened, at);
                    at += opened.length;
                }
            } catch {
                throw new ContentOpenError();
            }
            return out;
        }
    };
}

/** Open a whole sealed version and drop its padding; `plainSize` comes from the sealed metadata. */
export async function openContent(contentKey: Uint8Array, binding: ContentBinding, sealed: Uint8Array, plainSize: number): Promise<Uint8Array> {
    const opener = await createContentOpener(contentKey, binding, sealed.subarray(0, CONTENT_HEADER_BYTES), sealed.length);
    const opened = await opener.open(0, sealed.subarray(CONTENT_HEADER_BYTES));
    if (!Number.isSafeInteger(plainSize) || plainSize < 0 || plainSize > opened.length) throw new ContentOpenError();
    return opened.subarray(0, plainSize);
}

/** Open the clear byte range `[start, end)` from the ciphertext range `cipherRangeFor` named. */
export async function openContentRange(
    opener: Awaited<ReturnType<typeof createContentOpener>>,
    range: { start: number; end: number; firstChunk: number },
    cipherBytes: Uint8Array
): Promise<Uint8Array> {
    const clear = await opener.open(range.firstChunk, cipherBytes);
    const offset = range.start - range.firstChunk * CONTENT_CHUNK_BYTES;
    if (offset < 0 || offset >= clear.length) throw new ContentOpenError();
    return clear.subarray(offset, Math.min(clear.length, offset + (range.end - range.start)));
}

/**
 * SHA-256 over the SHA-256 of each 4 MiB block of the sealed blob (3.3): what
 * the uploader signs in the version record, so a server cannot swap a block
 * for one sealed by somebody else who holds the folder key.
 */
export async function blobManifestHash(sealed: Uint8Array): Promise<Uint8Array> {
    const hasher = createManifestHasher();
    await hasher.push(sealed);
    return hasher.finish();
}

/** Bytes per block of the manifest hash and of a resumable upload. */
export const MANIFEST_BLOCK_BYTES = 4 * 1024 * 1024;

/**
 * `blobManifestHash` fed in pieces of any size, so an upload or a download can
 * hash the sealed blob as it streams, holding at most one 4 MiB block.
 */
export function createManifestHasher() {
    const hashes: Uint8Array[] = [];
    let block = new Uint8Array(MANIFEST_BLOCK_BYTES);
    let filled = 0;
    let seen = 0;
    const flush = async () => {
        hashes.push(new Uint8Array(await crypto.subtle.digest("SHA-256", owned(block.subarray(0, filled)))));
        block = new Uint8Array(MANIFEST_BLOCK_BYTES);
        filled = 0;
    };
    return {
        async push(bytes: Uint8Array): Promise<void> {
            let at = 0;
            while (at < bytes.length) {
                if (filled === MANIFEST_BLOCK_BYTES) await flush();
                const take = Math.min(MANIFEST_BLOCK_BYTES - filled, bytes.length - at);
                block.set(bytes.subarray(at, at + take), filled);
                filled += take;
                at += take;
                seen += take;
            }
        },
        async finish(): Promise<Uint8Array> {
            // An empty blob still hashes one empty block, as the whole-blob form does.
            if (filled > 0 || seen === 0) await flush();
            return new Uint8Array(await crypto.subtle.digest("SHA-256", owned(canonical(LABEL, "manifest", ...hashes))));
        }
    };
}
