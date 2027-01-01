/**
 * A folder, as the zip Polaris builds a service from.
 *
 * In a git checkout it is what git would keep: tracked files and new ones, without
 * anything ignored. Anywhere else it is every file but installed dependencies and
 * `.env` files, which hold secrets more often than not. Links are left out, since
 * Polaris refuses them.
 */

import { join } from "node:path";
import { CliError } from "./errors.js";
import { deflateRawSync } from "node:zlib";
import { execFile } from "node:child_process";
import { lstat, readdir, readFile } from "node:fs/promises";

/** What the server takes, checked here so a folder too large is said before it is sent. */
const MAX_FILES = 50_000;
const MAX_BYTES = 1024 ** 3;
const MAX_ZIP = 200 * 1024 ** 2;

const SKIPPED = new Set(["node_modules", ".git", "__MACOSX", ".DS_Store"]);
const ENV_FILE = /^\.env(\..+)?$/;
const ENV_EXAMPLE = /\.(example|sample|template)$/;

export interface FolderFiles {
    /** Paths inside the folder, with forward slashes. */
    readonly files: readonly string[];
    /** The `.env` files left out. */
    readonly secrets: readonly string[];
}

/** What git keeps of a folder, or null when it is not in a checkout. */
function gitFiles(dir: string): Promise<string[] | null> {
    return new Promise((resolve) => {
        execFile(
            "git",
            ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
            { cwd: dir, maxBuffer: 64 * 1024 * 1024, windowsHide: true },
            (error, stdout) => resolve(error ? null : stdout.split("\0").filter(Boolean))
        );
    });
}

async function walk(dir: string): Promise<FolderFiles> {
    const files: string[] = [];
    const secrets: string[] = [];
    const pending = [""];
    for (let at = pending.pop(); at !== undefined; at = pending.pop()) {
        for (const entry of await readdir(join(dir, at), { withFileTypes: true })) {
            if (SKIPPED.has(entry.name)) continue;
            const path = at ? `${at}/${entry.name}` : entry.name;
            if (entry.isDirectory()) pending.push(path);
            else if (!entry.isFile()) continue;
            else if (ENV_FILE.test(entry.name) && !ENV_EXAMPLE.test(entry.name)) secrets.push(path);
            else files.push(path);
            if (files.length > MAX_FILES) return { files, secrets };
        }
    }
    return { files, secrets };
}

export async function folderFiles(dir: string): Promise<FolderFiles> {
    const kept = await gitFiles(dir);
    if (!kept) return walk(dir);
    const files = [...new Set(kept)].filter((path) => !path.split("/").some((part) => SKIPPED.has(part)));
    return { files, secrets: [] };
}

const CRC = Uint32Array.from({ length: 256 }, (_, index) => {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    return value >>> 0;
});

function crc32(data: Uint8Array): number {
    let value = 0xffffffff;
    for (const byte of data) value = CRC[(value ^ byte) & 0xff]! ^ (value >>> 8);
    return (value ^ 0xffffffff) >>> 0;
}

/** Names are UTF-8, contents deflated, and every file dated 1980: the same folder is
 *  the same zip. */
const FLAGS = 0x0800;
const DEFLATE = 8;
const DATE = 0x21;

/** Zip the files of a folder. */
export async function zipFolder(
    dir: string,
    files: readonly string[]
): Promise<{ zip: Uint8Array<ArrayBuffer>; files: number }> {
    if (files.length > MAX_FILES)
        throw new CliError("That folder has more than 50,000 files. Choose the one your app is in.");
    const parts: Buffer[] = [];
    const directory: Buffer[] = [];
    let offset = 0;
    let bytes = 0;
    for (const path of [...files].sort()) {
        const from = join(dir, path);
        // Deleted but still tracked, or a link: not something to send.
        const stat = await lstat(from).catch(() => null);
        if (!stat?.isFile()) continue;
        bytes += stat.size;
        if (bytes > MAX_BYTES) throw new CliError("That folder holds more than 1 GB. Leave out what the build does not need.");
        const data = await readFile(from);
        const packed = deflateRawSync(data);
        const name = Buffer.from(path, "utf8");
        const crc = crc32(data);
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);
        local.writeUInt16LE(FLAGS, 6);
        local.writeUInt16LE(DEFLATE, 8);
        local.writeUInt16LE(DATE, 12);
        local.writeUInt32LE(crc, 14);
        local.writeUInt32LE(packed.length, 18);
        local.writeUInt32LE(data.length, 22);
        local.writeUInt16LE(name.length, 26);
        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50, 0);
        // Written on a system with file modes, so whether it may run is kept.
        central.writeUInt16LE((3 << 8) | 20, 4);
        central.writeUInt16LE(20, 6);
        central.writeUInt16LE(FLAGS, 8);
        central.writeUInt16LE(DEFLATE, 10);
        central.writeUInt16LE(DATE, 14);
        central.writeUInt32LE(crc, 16);
        central.writeUInt32LE(packed.length, 20);
        central.writeUInt32LE(data.length, 24);
        central.writeUInt16LE(name.length, 28);
        central.writeUInt32LE((0o100000 | (stat.mode & 0o111 ? 0o755 : 0o644)) * 0x10000, 38);
        central.writeUInt32LE(offset, 42);
        parts.push(local, name, packed);
        directory.push(central, name);
        offset += local.length + name.length + packed.length;
        if (offset > MAX_ZIP) throw new CliError("Zipped, that folder is larger than 200 MB. Leave out what the build does not need.");
    }
    const count = directory.length / 2;
    if (count === 0) throw new CliError("There is nothing to deploy in that folder.");
    const listed = directory.reduce((sum, part) => sum + part.length, 0);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(count % 0x10000, 8);
    end.writeUInt16LE(count % 0x10000, 10);
    end.writeUInt32LE(listed, 12);
    end.writeUInt32LE(offset, 16);
    return { zip: new Uint8Array(Buffer.concat([...parts, ...directory, end])), files: count };
}
