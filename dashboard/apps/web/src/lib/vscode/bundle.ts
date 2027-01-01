/**
 * The editor extension this instance serves: the `.vsix` the image was built
 * with, plus one file naming this instance so the sign-in comes filled in.
 * Server-only.
 */

import { join } from "node:path";
import { crc32 } from "node:zlib";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

export interface ServedExtension {
    readonly version: string;
    readonly sha256: string;
    readonly bytes: Buffer;
}

/** A zip with one more file, stored as it is, added after the others. */
export function appendToZip(zip: Buffer, name: string, data: Buffer): Buffer {
    // The end record is the last 22 bytes of a zip written without a comment.
    const end = zip.length - 22;
    if (end < 0 || zip.readUInt32LE(end) !== 0x06054b50) throw new Error("Not a zip this can add to.");
    const count = zip.readUInt16LE(end + 10);
    const size = zip.readUInt32LE(end + 12);
    const start = zip.readUInt32LE(end + 16);
    const path = Buffer.from(name, "utf8");
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x0800, 6);
    header.writeUInt32LE(0x00210000, 10);
    header.writeUInt32LE(crc32(data), 14);
    header.writeUInt32LE(data.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(path.length, 26);
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50, 0);
    record.writeUInt16LE(20, 4);
    header.copy(record, 6, 4, 30);
    record.writeUInt32LE(start, 42);
    const added = Buffer.concat([header, path, data]);
    const directory = Buffer.concat([zip.subarray(start, start + size), record, path]);
    const tail = Buffer.from(zip.subarray(end));
    tail.writeUInt16LE(count + 1, 8);
    tail.writeUInt16LE(count + 1, 10);
    tail.writeUInt32LE(directory.length, 12);
    tail.writeUInt32LE(start + added.length, 16);
    return Buffer.concat([zip.subarray(0, start), added, directory, tail]);
}

const folder = () => join(process.cwd(), "vscode-extension");
let cached: { url: string; served: ServedExtension } | null = null;

/** Null on a build without the extension (a development checkout). */
export async function servedExtension(url: string): Promise<ServedExtension | null> {
    if (cached?.url === url) return cached.served;
    try {
        const [vsix, about] = await Promise.all([
            readFile(join(folder(), "polaris.vsix")),
            readFile(join(folder(), "vsix.json"), "utf8")
        ]);
        const bytes = appendToZip(vsix, "extension/instance.json", Buffer.from(JSON.stringify({ url })));
        const served = {
            version: String((JSON.parse(about) as { version: unknown }).version),
            sha256: createHash("sha256").update(bytes).digest("hex"),
            bytes
        };
        cached = { url, served };
        return served;
    } catch {
        return null;
    }
}
