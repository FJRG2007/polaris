import { describe, expect, it } from "vitest";
import * as content from "../src/drive-content";
import { canonical, owned } from "../src/bytes";

const bytes = (length: number, seed = 7): Uint8Array => Uint8Array.from({ length }, (_, index) => (index * 31 + seed) & 0xff);
const binding = { nodeId: "node-1", versionId: "version-1" };

describe("Padme", () => {
    it("matches the paper's values and never shrinks or grows by more than 12%", () => {
        // Nikitin et al., PETS 2019, Algorithm 1.
        expect([0, 1, 2, 3, 9, 10, 100, 1000].map(content.padme)).toEqual([0, 1, 2, 3, 10, 10, 104, 1024]);
        for (let size = 2; size < 200_000; size += 997) {
            const padded = content.padme(size);
            expect(padded).toBeGreaterThanOrEqual(size);
            expect(padded / size).toBeLessThanOrEqual(1.12);
        }
        expect(content.paddedSize(1000, false)).toBe(1000);
    });

    it("refuses sizes that are not whole bytes", () => {
        expect(() => content.padme(-1)).toThrow(RangeError);
        expect(() => content.padme(1.5)).toThrow(RangeError);
    });
});

describe("sealed Drive content", () => {
    it("round-trips empty, small, chunk-sized and multi-chunk files, padded and exact", async () => {
        const key = content.generateContentKey();
        for (const padded of [true, false]) {
            for (const length of [0, 1, content.CONTENT_CHUNK_BYTES - 1, content.CONTENT_CHUNK_BYTES, content.CONTENT_CHUNK_BYTES + 1, 3 * content.CONTENT_CHUNK_BYTES + 5]) {
                const plain = bytes(length);
                const sealed = await content.sealContent(key, binding, plain, padded);
                expect(sealed.length).toBe(content.sealedContentSize(content.paddedSize(length, padded)));
                expect(await content.openContent(key, binding, sealed, length)).toEqual(plain);
            }
        }
    });

    it("seals the same bytes the same way whether fed whole or in odd pieces", async () => {
        const key = content.generateContentKey();
        const plain = bytes(2 * content.CONTENT_CHUNK_BYTES + 777);
        const sealer = await content.createContentSealer(key, binding, plain.length);
        const parts = [sealer.header()];
        for (let at = 0; at < plain.length; at += 10_000) parts.push(...(await sealer.push(plain.subarray(at, at + 10_000))));
        parts.push(...(await sealer.finish()));
        const joined = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
        let at = 0;
        for (const part of parts) {
            joined.set(part, at);
            at += part.length;
        }
        expect(await content.openContent(key, binding, joined, plain.length)).toEqual(plain);
    });

    it("pads chunk by chunk to exactly the bytes of the padded file sealed whole, and yields one chunk at a time", async () => {
        const key = content.generateContentKey();
        // Past 16 MiB Padme adds several chunks of padding, after a clear tail that is not chunk-aligned.
        for (const length of [0, 1, content.CONTENT_CHUNK_BYTES + 5, 2 ** 24 + 1]) {
            const plain = new Uint8Array(length);
            for (let at = 0; at < length; at += 65_536) plain[at] = (at >> 16) & 0xff;
            plain[length - 1] = 0x5a;
            const padded = new Uint8Array(content.paddedSize(length));
            padded.set(plain);
            if (length > 2 ** 24) expect(padded.length - length).toBeGreaterThan(4 * content.CONTENT_CHUNK_BYTES);
            const reference = await content.sealContent(key, binding, padded, false);
            const sealed = await content.sealContent(key, binding, plain, true);
            expect(Buffer.from(sealed).equals(Buffer.from(reference))).toBe(true);
            expect(sealed.length).toBe(content.sealedContentSize(padded.length));
            const opened = await content.openContent(key, binding, sealed, length);
            expect(Buffer.from(opened).equals(Buffer.from(plain))).toBe(true);

            const sealer = await content.createContentSealer(key, binding, length);
            await sealer.push(plain);
            for await (const chunk of sealer.finishing()) expect(chunk.length).toBeLessThanOrEqual(content.SEALED_CHUNK_BYTES);
        }
    }, 60_000);

    it("refuses a sealer fed more or fewer bytes than declared", async () => {
        const sealer = await content.createContentSealer(content.generateContentKey(), binding, 10);
        await expect(sealer.push(bytes(11))).rejects.toThrow(RangeError);
        const short = await content.createContentSealer(content.generateContentKey(), binding, 10);
        await short.push(bytes(5));
        await expect(short.finish()).rejects.toThrow(RangeError);
    });

    it("never seals two versions alike, even of the same bytes under the same key", async () => {
        const key = content.generateContentKey();
        const plain = bytes(1000);
        const a = await content.sealContent(key, binding, plain);
        const b = await content.sealContent(key, { ...binding, versionId: "version-2" }, plain);
        expect(a).not.toEqual(b);
    });

    it("refuses another key, another node or version, a flipped byte, truncation, an appended or swapped chunk", async () => {
        const key = content.generateContentKey();
        const plain = bytes(3 * content.CONTENT_CHUNK_BYTES + 3);
        const sealed = await content.sealContent(key, binding, plain, false);
        const fail = (promise: Promise<unknown>) => expect(promise).rejects.toBeInstanceOf(content.ContentOpenError);
        await fail(content.openContent(content.generateContentKey(), binding, sealed, plain.length));
        await fail(content.openContent(key, { ...binding, nodeId: "node-2" }, sealed, plain.length));
        await fail(content.openContent(key, { ...binding, versionId: "version-2" }, sealed, plain.length));
        for (const at of [0, 5, content.CONTENT_HEADER_BYTES + 3, sealed.length - 1]) {
            const flipped = sealed.slice();
            flipped[at]! ^= 1;
            await fail(content.openContent(key, binding, flipped, plain.length));
        }
        const chunk = content.CONTENT_CHUNK_BYTES + 16;
        await fail(content.openContent(key, binding, sealed.subarray(0, content.CONTENT_HEADER_BYTES + 2 * chunk), plain.length));
        const appended = new Uint8Array(sealed.length + chunk);
        appended.set(sealed);
        appended.set(sealed.subarray(content.CONTENT_HEADER_BYTES, content.CONTENT_HEADER_BYTES + chunk), sealed.length);
        await fail(content.openContent(key, binding, appended, plain.length));
        const swapped = sealed.slice();
        swapped.set(sealed.subarray(content.CONTENT_HEADER_BYTES + chunk, content.CONTENT_HEADER_BYTES + 2 * chunk), content.CONTENT_HEADER_BYTES);
        swapped.set(sealed.subarray(content.CONTENT_HEADER_BYTES, content.CONTENT_HEADER_BYTES + chunk), content.CONTENT_HEADER_BYTES + chunk);
        await fail(content.openContent(key, binding, swapped, plain.length));
        await fail(content.openContent(key, binding, sealed, plain.length + 1));
    });

    it("opens any byte range from just the chunks it needs, the way a seek does", async () => {
        const key = content.generateContentKey();
        const plain = bytes(5 * content.CONTENT_CHUNK_BYTES + 1234);
        const sealed = await content.sealContent(key, binding, plain);
        const opener = await content.createContentOpener(key, binding, sealed.subarray(0, content.CONTENT_HEADER_BYTES), sealed.length);
        expect(opener.chunks).toBe(content.chunksInSealed(sealed.length));
        for (const [start, end] of [
            [0, 1],
            [100, 200],
            [content.CONTENT_CHUNK_BYTES - 5, content.CONTENT_CHUNK_BYTES + 5],
            [2 * content.CONTENT_CHUNK_BYTES, 4 * content.CONTENT_CHUNK_BYTES + 9],
            [plain.length - 10, plain.length]
        ] as const) {
            const range = content.cipherRangeFor(start, end, sealed.length);
            const cipher = sealed.subarray(range.cipherStart, range.cipherEnd);
            expect(await content.openContentRange(opener, { start, end, firstChunk: range.firstChunk }, cipher)).toEqual(plain.subarray(start, end));
        }
        // A chunk presented at the wrong index does not open.
        const range = content.cipherRangeFor(content.CONTENT_CHUNK_BYTES, content.CONTENT_CHUNK_BYTES + 1, sealed.length);
        await expect(opener.open(range.firstChunk + 1, sealed.subarray(range.cipherStart, range.cipherEnd))).rejects.toBeInstanceOf(content.ContentOpenError);
    });

    it("refuses a header whose key commitment is not this key's", async () => {
        const sealed = await content.sealContent(content.generateContentKey(), binding, bytes(10));
        await expect(content.createContentOpener(content.generateContentKey(), binding, sealed.subarray(0, content.CONTENT_HEADER_BYTES), sealed.length)).rejects.toBeInstanceOf(content.ContentOpenError);
    });

    it("hashes the blob's blocks into one manifest value and derives a separate thumbnail key", async () => {
        const key = content.generateContentKey();
        const sealed = await content.sealContent(key, binding, bytes(100));
        const hash = await content.blobManifestHash(sealed);
        expect(hash.length).toBe(32);
        const tampered = sealed.slice();
        tampered[40]! ^= 1;
        expect(await content.blobManifestHash(tampered)).not.toEqual(hash);
        const thumb = await content.thumbnailKey(key);
        expect(thumb.length).toBe(32);
        expect(thumb).not.toEqual(key);
    });

    it("hashes a blob fed in pieces exactly as the whole-blob manifest does", async () => {
        const BLOCK = content.MANIFEST_BLOCK_BYTES;
        const reference = async (sealed: Uint8Array) => {
            const hashes: Uint8Array[] = [];
            for (let at = 0; at < Math.max(1, sealed.length); at += BLOCK)
                hashes.push(new Uint8Array(await crypto.subtle.digest("SHA-256", owned(sealed.subarray(at, at + BLOCK)))));
            return new Uint8Array(await crypto.subtle.digest("SHA-256", owned(canonical("polaris/drive-e2ee/content/v1", "manifest", ...hashes))));
        };
        for (const size of [0, 100, BLOCK, BLOCK + 1, 2 * BLOCK + 7]) {
            const blob = bytes(size);
            const hasher = content.createManifestHasher();
            for (let at = 0; at < blob.length; at += 1_000_003) await hasher.push(blob.subarray(at, at + 1_000_003));
            const expected = await reference(blob);
            expect(await hasher.finish()).toEqual(expected);
            expect(await content.blobManifestHash(blob)).toEqual(expected);
        }
    });
});
