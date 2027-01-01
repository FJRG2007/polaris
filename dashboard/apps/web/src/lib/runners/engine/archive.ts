/**
 * Reading files out of a repository archive from GitHub (a gzipped tar whose
 * entries all sit under one top folder), without unpacking it.
 */

import { createGunzip } from "node:zlib";
import { createReadStream } from "node:fs";

const BLOCK = 512;

interface Entry {
    readonly kind: string;
    readonly size: number;
    /** Where a wanted file goes, by its path below the top folder. */
    readonly path: string | null;
    left: number;
    readonly chunks: Buffer[] | null;
}

const field = (head: Buffer, from: number, length: number) =>
    head.subarray(from, from + length).toString("utf8").split("\0")[0]!;

/** The `path` record of a pax extended header. */
const paxPath = (data: Buffer) => /(?:^|\n)\d+ path=([^\n]*)\n/.exec(data.toString("utf8"))?.[1] ?? null;

/**
 * The text of every file `wanted` picks. Bounded: one file past `maxEach`, or
 * more than `maxFiles`, throws.
 */
export async function readArchive(
    file: string,
    wanted: (path: string) => boolean,
    { maxEach = 512 * 1024, maxFiles = 100 } = {}
): Promise<Map<string, string>> {
    const found = new Map<string, string>();
    let held = Buffer.alloc(0);
    let entry: Entry | null = null;
    let longPath: string | null = null;

    const finish = (done: Entry) => {
        if (!done.chunks) return;
        const data = Buffer.concat(done.chunks).subarray(0, done.size);
        if (done.kind === "x") longPath = paxPath(data);
        else if (done.kind === "L") longPath = data.toString("utf8").split("\0")[0]!;
        else if (done.path !== null) found.set(done.path, data.toString("utf8"));
    };

    const header = (block: Buffer): Entry => {
        const size = Number.parseInt(field(block, 124, 12).trim() || "0", 8);
        if (!Number.isSafeInteger(size) || size < 0) throw new Error("Unreadable archive");
        const kind = field(block, 156, 1) || "0";
        let path: string | null = null;
        if (kind === "0") {
            const prefix = field(block, 345, 155);
            const short = field(block, 0, 100);
            const name: string = longPath ?? (prefix ? `${prefix}/${short}` : short);
            const below = name.slice(name.indexOf("/") + 1);
            if (wanted(below)) {
                if (size > maxEach) throw new Error(`${below} is too large`);
                if (found.size >= maxFiles) throw new Error("Too many files to read");
                path = below;
            }
        }
        const extended = kind === "x" || kind === "L";
        // A long name names the one entry after it.
        if (!extended && kind !== "g") longPath = null;
        if (extended && size > maxEach) throw new Error("Unreadable archive");
        return { kind, size, path, left: Math.ceil(size / BLOCK) * BLOCK, chunks: extended || path !== null ? [] : null };
    };

    const source = createReadStream(file);
    const unzipped = source.pipe(createGunzip());
    source.on("error", (error) => unzipped.destroy(error));
    try {
        for await (const chunk of unzipped as AsyncIterable<Buffer>) {
            held = held.length ? Buffer.concat([held, chunk]) : chunk;
            let at = 0;
            for (; held.length - at >= BLOCK; at += BLOCK) {
                const block = held.subarray(at, at + BLOCK);
                if (entry) {
                    entry.chunks?.push(Buffer.from(block));
                    entry.left -= BLOCK;
                } else {
                    // The archive ends in blocks of zeros.
                    if (block[0] === 0) continue;
                    entry = header(block);
                }
                if (entry.left <= 0) {
                    finish(entry);
                    entry = null;
                }
            }
            held = held.subarray(at);
        }
    } finally {
        source.destroy();
    }
    return found;
}
