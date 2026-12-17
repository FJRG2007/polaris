/**
 * The archive inflated a slice per turn of the event loop: the same files as
 * `unzipSync`, never more than one slice of compressed bytes in a turn, and the
 * same refusals for data that is not a whole zip (docs/bugs/desktop-and-clients/BUG-0382).
 */

import { unzipInTurns } from "@/main/unzip";
import { describe, expect, it } from "vitest";
import { Zip, ZipDeflate, ZipPassThrough, strToU8, unzipSync, zipSync } from "fflate";

function noise(size: number, seed: number): Uint8Array {
    const out = new Uint8Array(size);
    let state = seed;
    for (let i = 0; i < size; i++) {
        state = (Math.imul(state, 1103515245) + 12345) >>> 0;
        out[i] = state >>> 24;
    }
    return out;
}

function sample(): Uint8Array {
    const files: Record<string, Uint8Array | [Uint8Array, { level: 0; }]> = { "dir/": new Uint8Array(0), "manifest.json": strToU8('{"id":"x"}') };
    for (let i = 0; i < 300; i++) files[`src/file-${i}.js`] = strToU8(`export const value${i} = ${"x".repeat(i * 7)};\n`);
    files["big/text.txt"] = strToU8("polaris ".repeat(40_000));
    files["big/random.bin"] = noise(600_000, 7);
    files["stored.bin"] = [noise(40_000, 3), { level: 0 }];
    return zipSync(files);
}

function expectSameFiles(actual: Record<string, Uint8Array>, expected: Record<string, Uint8Array>): void {
    expect(Object.keys(actual).sort()).toEqual(Object.keys(expected).sort());
    for (const name of Object.keys(expected)) expect(Buffer.from(actual[name]!).equals(Buffer.from(expected[name]!)), name).toBe(true);
}

function countingTurns(): { turn: () => Promise<void>; count: () => number; } {
    let turns = 0;
    return { turn: () => (turns++, Promise.resolve()), count: () => turns };
}

describe("unzipInTurns", () => {
    it("returns the same files as unzipSync", async () => {
        const bytes = sample();
        expectSameFiles(await unzipInTurns(bytes, 64 * 1024), unzipSync(bytes));
    });

    it("takes a turn of the event loop before every slice", async () => {
        const bytes = sample();
        const slice = 32 * 1024;
        const { turn, count } = countingTurns();
        await unzipInTurns(bytes, slice, turn);
        expect(count()).toBe(Math.ceil(bytes.length / slice));
        expect(count()).toBeGreaterThan(10);
    });

    it("lets other work run between slices", async () => {
        const order: string[] = [];
        const done = unzipInTurns(sample(), 64 * 1024).then(() => order.push("unzipped"));
        setImmediate(() => order.push("other"));
        await done;
        expect(order).toEqual(["other", "unzipped"]);
    });

    it("reads thousands of empty entries without running out of stack", async () => {
        const empties: Record<string, Uint8Array> = {};
        for (let i = 0; i < 30_000; i++) empties[`${i}`] = new Uint8Array(0);
        const out = await unzipInTurns(zipSync(empties));
        expect(Object.keys(out)).toHaveLength(30_000);
    });

    it("reads entries written with data descriptors", async () => {
        const chunks: Uint8Array[] = [];
        const zip = new Zip((error, chunk) => {
            if (error) throw error;
            chunks.push(chunk);
        });
        const deflated = new ZipDeflate("a/deflated.txt", { level: 6 });
        zip.add(deflated);
        deflated.push(strToU8("abc ".repeat(50_000)), true);
        const stored = new ZipPassThrough("b/stored.bin");
        zip.add(stored);
        stored.push(noise(10_000, 11), true);
        zip.end();
        const bytes = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
        let at = 0;
        for (const chunk of chunks) bytes.set(chunk, (at += chunk.length) - chunk.length);
        expectSameFiles(await unzipInTurns(bytes, 4 * 1024), unzipSync(bytes));
    });

    it("refuses empty data, data that is not a zip, and a truncated archive", async () => {
        const bytes = sample();
        await expect(unzipInTurns(new Uint8Array(0))).rejects.toThrow();
        await expect(unzipInTurns(noise(100_000, 5))).rejects.toThrow();
        await expect(unzipInTurns(bytes.subarray(0, Math.floor(bytes.length / 2)))).rejects.toThrow();
    });

    it("refuses an archive whose central directory lists entries the stream never found", async () => {
        const bytes = sample().slice();
        const view = new DataView(bytes.buffer);
        const eocd = bytes.length - 22;
        view.setUint16(eocd + 8, view.getUint16(eocd + 8, true) + 1, true);
        view.setUint16(eocd + 10, view.getUint16(eocd + 10, true) + 1, true);
        await expect(unzipInTurns(bytes)).rejects.toThrow("invalid zip data");
    });
});
