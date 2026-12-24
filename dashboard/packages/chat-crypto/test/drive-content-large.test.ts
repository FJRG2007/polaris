/**
 * A multi-GB encrypted Drive file through the streaming sealer and opener, as
 * a Worker runs them: never more than a few chunks in memory, every byte
 * opened equal to what was sealed (SHA-256 of both streams), a seek past the
 * 2 GiB and 4 GiB marks opening the right bytes, and a chunk moved, dropped or
 * repeated refused.
 *
 * `DRIVE_LARGE_GIB` sets the size (default 2.25, past 2^31 bytes); a local run
 * with 4.5 takes it past 2^32 bytes too.
 */

import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import * as drive from "../src/drive-content";

const GIB = 1024 ** 3;
const SIZE = Math.floor(Number(process.env.DRIVE_LARGE_GIB ?? "2.25") * GIB) + 12_345;
const PIECE = 1024 * 1024;

/** The clear byte at offset `at`: a pattern that differs per chunk, so a moved chunk cannot pass for another. */
function clear(at: number, length: number): Uint8Array {
    const out = new Uint8Array(length);
    for (let index = 0; index < length; index++) {
        const offset = at + index;
        out[index] = (offset * 31 + Math.floor(offset / drive.CONTENT_CHUNK_BYTES) * 7) & 0xff;
    }
    return out;
}

describe("a multi-GB encrypted Drive file", () => {
    it(`streams ${(SIZE / GIB).toFixed(2)} GiB through sealing and opening with bounded memory, seeks past 2 GiB, and refuses a moved chunk`, async () => {
        const key = drive.generateContentKey();
        const binding = { nodeId: "large-node", versionId: "large-version" };
        const sealer = await drive.createContentSealer(key, binding, SIZE, false);
        const sealedSize = drive.sealedContentSize(drive.paddedSize(SIZE, false));
        const header = sealer.header();
        const opener = await drive.createContentOpener(key, binding, header, sealedSize);
        expect(opener.chunks).toBe(Math.ceil(SIZE / drive.CONTENT_CHUNK_BYTES));

        // Chunks kept aside for the seek and tamper checks: around 2^31, around 2^32, and the last.
        const marks = [2 ** 31, 2 ** 32, SIZE - 1]
            .filter((offset) => offset < SIZE)
            .map((offset) => Math.floor(offset / drive.CONTENT_CHUNK_BYTES));
        const kept = new Map<number, Uint8Array>();
        /** Where each kept chunk starts in the sealed file, counted as it was produced. */
        const startsAt = new Map<number, number>();
        const sealedIn = createHash("sha256");
        const openedOut = createHash("sha256");
        let index = 0;
        let sealedBytes = header.length;
        let peak = 0;
        const take = async (sealed: Uint8Array[]) => {
            for (const chunk of sealed) {
                if (marks.includes(index) || marks.includes(index + 1)) {
                    kept.set(index, chunk);
                    startsAt.set(index, sealedBytes);
                }
                openedOut.update(await opener.open(index, chunk));
                sealedBytes += chunk.length;
                index++;
            }
        };
        for (let at = 0; at < SIZE; at += PIECE) {
            const piece = clear(at, Math.min(PIECE, SIZE - at));
            sealedIn.update(piece);
            await take(await sealer.push(piece));
            peak = Math.max(peak, process.memoryUsage().rss);
        }
        await take(await sealer.finish());
        expect(index, "chunks sealed").toBe(opener.chunks);
        expect(sealedBytes, "sealed size").toBe(sealedSize);
        expect(openedOut.digest("hex"), "every byte opened equal to what was sealed").toBe(
            sealedIn.digest("hex")
        );
        // Bounded: far below the file, whatever the size.
        expect(peak, "resident memory while streaming").toBeLessThan(1.5 * GIB);

        // A seek: the clear range around each mark opens from its chunks alone.
        for (const chunk of marks) {
            const start = chunk * drive.CONTENT_CHUNK_BYTES + 100;
            const end = Math.min(SIZE, start + 5_000);
            if (start >= SIZE) continue;
            const range = drive.cipherRangeFor(start, end, sealedSize);
            const parts = [];
            for (let at = range.firstChunk; at <= range.lastChunk; at++) parts.push(kept.get(at)!);
            // The browser asks the server for these two offsets as they are.
            expect(range.cipherStart, `sealed start of ${start}`).toBe(
                startsAt.get(range.firstChunk)
            );
            expect(range.cipherEnd, `sealed end of ${end}`).toBe(
                startsAt.get(range.lastChunk)! + kept.get(range.lastChunk)!.length
            );
            const bytes = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
            let offset = 0;
            for (const part of parts) {
                bytes.set(part, offset);
                offset += part.length;
            }
            const opened = await drive.openContentRange(
                opener,
                { start, end, firstChunk: range.firstChunk },
                bytes
            );
            expect(
                Buffer.from(opened).equals(Buffer.from(clear(start, end - start))),
                `range at ${start}`
            ).toBe(true);
        }

        // A chunk served at another index, or the last chunk dropped (a full one served as the last), never opens.
        const [first] = marks;
        await expect(opener.open(first + 1, kept.get(first)!)).rejects.toBeInstanceOf(
            drive.ContentOpenError
        );
        const last = opener.chunks - 1;
        if (kept.has(last - 1))
            await expect(opener.open(last, kept.get(last - 1)!)).rejects.toBeInstanceOf(
                drive.ContentOpenError
            );
        await expect(opener.open(opener.chunks, kept.get(last)!)).rejects.toBeInstanceOf(
            drive.ContentOpenError
        );
    }, 1_800_000);
});
