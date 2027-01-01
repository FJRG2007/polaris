/**
 * Source maps: what turns `t.n is not a function at app.8f3a.js:1:48213` back
 * into a file, a line and the code on it.
 *
 * Uploaded as sentry-cli and the bundler plugins upload them (chunks, then an
 * artifact bundle assembled from them) and applied when an event is read, never
 * when it arrives. So the ingest pays nothing, an event stored before its maps
 * were uploaded reads back through them, and grouping - decided at the ingest
 * from what was sent - cannot split an issue that already exists.
 *
 * A frame is matched by debug id when the build carries one, and otherwise by
 * the release and the file's address.
 */

import JSZip from "jszip";
import { join } from "node:path";
import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import * as fs from "node:fs/promises";
import { loadEnv } from "@polaris/config";
import { createHash, randomUUID } from "node:crypto";
import { originalPositionFor, sourceContentFor, TraceMap } from "@jridgewell/trace-mapping";

export const CHUNK_SIZE = 8 * 1024 * 1024;
export const MAX_REQUEST_SIZE = 32 * 1024 * 1024;
export const MAX_BUNDLE_SIZE = 200 * 1024 * 1024;
const MAX_ENTRY_SIZE = 64 * 1024 * 1024;
const MAX_BUNDLE_FILES = 20_000;
/** Distinct maps one event may open. */
const MAX_MAPS_PER_EVENT = 12;
const CONTEXT_LINES = 5;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Maps outlive events: a build stays in production longer than its reports are
 *  kept. */
const MIN_KEPT_DAYS = 90;

export const SHA1 = /^[0-9a-f]{40}$/;

/** A refused upload, with a sentence the client prints. */
export class SourceMapRefusal extends Error {}

function root(): string {
    return join(loadEnv().POLARIS_DATA_DIR, "telemetry-sources");
}

function chunkRoot(userId: string): string {
    return join(root(), "chunks", userId);
}

function bundlePath(projectId: string, bundleId: string): string {
    return join(root(), projectId, `${bundleId}.zip`);
}

const sha1 = (bytes: Uint8Array): string => createHash("sha1").update(bytes).digest("hex");

/** Keep one uploaded chunk, named by what is in it. */
export async function saveChunk(userId: string, name: string, bytes: Buffer): Promise<void> {
    const checksum = name.toLowerCase();
    if (!SHA1.test(checksum) || bytes.length > CHUNK_SIZE || sha1(bytes) !== checksum) {
        throw new SourceMapRefusal("A chunk does not match its checksum.");
    }
    const directory = chunkRoot(userId);
    await fs.mkdir(directory, { recursive: true });
    const temporary = join(directory, `.${randomUUID()}`);
    await fs.writeFile(temporary, bytes);
    await fs.rename(temporary, join(directory, checksum));
}

async function missingChunks(userId: string, chunks: readonly string[]): Promise<string[]> {
    const missing: string[] = [];
    for (const chunk of new Set(chunks)) {
        const held = await fs.stat(join(chunkRoot(userId), chunk)).then(
            () => true,
            () => false
        );
        if (!held) missing.push(chunk);
    }
    return missing;
}

/** An address without the parts that differ between where a file was built and
 *  where it was served from: `https://host/static/a.js?v=2` is `/static/a.js`. */
export function pathOf(address: string): string {
    const bare = address.split(/[?#]/)[0] ?? "";
    const path = bare.startsWith("~")
        ? bare.slice(1)
        : bare.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, "").replaceAll("\\", "/");
    return path.startsWith("/") ? path : `/${path}`;
}

const nameOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

/** The address a built file's `Sourcemap` header points at. */
export function mapAddress(fileUrl: string, header: string | null): string | null {
    if (!header) return `${pathOf(fileUrl)}.map`;
    if (header.startsWith("data:")) return null;
    try {
        return pathOf(new URL(header, `http://bundle${pathOf(fileUrl)}`).toString());
    } catch {
        return null;
    }
}

export interface ManifestFile {
    readonly kind: "source_map" | "minified_source";
    readonly url: string;
    readonly name: string;
    readonly mapUrl: string | null;
    readonly debugId: string | null;
    readonly entry: string;
}

function record(value: unknown): Record<string, unknown> {
    return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

const text = (value: unknown, max = 1000): string => (typeof value === "string" ? value.slice(0, max) : "");

/** What an artifact bundle's `manifest.json` says is in it. */
export function readManifest(manifest: unknown): {
    release: string | null;
    dist: string | null;
    files: ManifestFile[];
} {
    const top = record(manifest);
    const files: ManifestFile[] = [];
    for (const [entry, value] of Object.entries(record(top.files))) {
        const file = record(value);
        const kind = file.type;
        const url = text(file.url);
        if (!url || (kind !== "source_map" && kind !== "minified_source")) continue;
        const headers: Record<string, string> = {};
        for (const [name, said] of Object.entries(record(file.headers))) headers[name.toLowerCase()] = text(said);
        const path = pathOf(url);
        files.push({
            kind,
            url: path,
            name: nameOf(path),
            mapUrl: kind === "minified_source" ? mapAddress(url, headers.sourcemap ?? null) : null,
            debugId: core.normalizeDebugId(headers["debug-id"]),
            entry
        });
    }
    return { release: text(top.release, 200) || null, dist: text(top.dist, 200) || null, files };
}

/** One entry inflated, stopping the moment it passes the bound: the size a zip
 *  declares for an entry is only a claim. */
function readEntry(zip: JSZip, entry: string, max = MAX_ENTRY_SIZE): Promise<string | null> {
    const file = zip.file(entry);
    if (!file) return Promise.resolve(null);
    return new Promise((resolve) => {
        const chunks: Buffer[] = [];
        let size = 0;
        const stream = file.nodeStream("nodebuffer");
        stream
            .on("data", (chunk: Buffer) => {
                size += chunk.length;
                if (size > max) {
                    stream.pause();
                    stream.removeAllListeners("data");
                    resolve(null);
                    return;
                }
                chunks.push(chunk);
            })
            .on("error", () => resolve(null))
            .on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    });
}

function parse(json: string | null): unknown {
    try {
        return json === null ? null : JSON.parse(json);
    } catch {
        return null;
    }
}

export interface AssembleInput {
    readonly userId: string;
    readonly projectIds: readonly string[];
    readonly checksum: string;
    readonly chunks: readonly string[];
    readonly release: string | null;
    readonly dist: string | null;
}

/**
 * Put a bundle together from its chunks and index it. Idempotent: a bundle every
 * named project already holds is answered as done without its chunks.
 */
export async function assembleBundle(
    input: AssembleInput
): Promise<{ state: "ok" | "not_found"; missingChunks: string[] }> {
    const held = await prisma.telemetrySourceBundle.findMany({
        where: { projectId: { in: [...input.projectIds] }, checksum: input.checksum },
        select: { id: true, projectId: true, release: true }
    });
    // The same files built again under a new release are the same bundle.
    if (input.release) {
        const stale = held.filter((bundle) => bundle.release !== input.release);
        if (stale.length > 0) {
            await prisma.telemetrySourceBundle.updateMany({
                where: { id: { in: stale.map((bundle) => bundle.id) } },
                data: { release: input.release, dist: input.dist, lastUsedAt: new Date() }
            });
        }
    }
    const wanted = input.projectIds.filter((id) => !held.some((bundle) => bundle.projectId === id));
    if (wanted.length === 0) return { state: "ok", missingChunks: [] };

    const missing = await missingChunks(input.userId, input.chunks);
    if (missing.length > 0) return { state: "not_found", missingChunks: missing };

    const parts: Buffer[] = [];
    let size = 0;
    for (const chunk of input.chunks) {
        const part = await fs.readFile(join(chunkRoot(input.userId), chunk));
        size += part.length;
        if (size > MAX_BUNDLE_SIZE) throw new SourceMapRefusal("This upload is larger than 200 MB.");
        parts.push(part);
    }
    const bytes = Buffer.concat(parts);
    if (sha1(bytes) !== input.checksum) throw new SourceMapRefusal("The upload does not match its checksum.");

    const zip = await JSZip.loadAsync(bytes).catch(() => null);
    if (!zip) throw new SourceMapRefusal("The upload is not an artifact bundle.");
    const manifest = readManifest(parse(await readEntry(zip, "manifest.json")));
    if (manifest.files.length === 0) throw new SourceMapRefusal("The upload holds no source maps.");
    if (manifest.files.length > MAX_BUNDLE_FILES) throw new SourceMapRefusal("The upload holds too many files.");

    for (const projectId of wanted) {
        const id = randomUUID();
        const path = bundlePath(projectId, id);
        await fs.mkdir(join(root(), projectId), { recursive: true });
        await fs.writeFile(path, bytes);
        try {
            await prisma.telemetrySourceBundle.create({
                data: {
                    id,
                    projectId,
                    checksum: input.checksum,
                    release: input.release ?? manifest.release,
                    dist: input.dist ?? manifest.dist,
                    size,
                    files: { createMany: { data: manifest.files.map((file) => ({ ...file, projectId })) } }
                }
            });
        } catch (error) {
            await fs.rm(path, { force: true });
            // Two uploads of one build at once: the other one stored it.
            if ((error as { code?: string }).code !== "P2002") throw error;
        }
    }
    await Promise.all(
        input.chunks.map((chunk) => fs.rm(join(chunkRoot(input.userId), chunk), { force: true }))
    );
    return { state: "ok", missingChunks: [] };
}

interface FoundFile {
    readonly id: string;
    readonly bundleId: string;
    readonly url: string;
    readonly name: string;
    readonly debugId: string | null;
    readonly mapUrl: string | null;
    readonly entry: string;
}

const FOUND = {
    id: true,
    bundleId: true,
    url: true,
    name: true,
    debugId: true,
    mapUrl: true,
    entry: true
} as const;

export interface Symbolication {
    readonly frames: readonly core.StackFrame[];
    /** A built file is in the stack and nothing was uploaded to read it with. */
    readonly unmapped: boolean;
}

/** Whether a frame looks like it points into a built bundle rather than source. */
export function looksMinified(frame: core.StackFrame): boolean {
    return (
        /\.(c|m)?js($|\?)/.test(frame.file) &&
        frame.line !== null &&
        frame.context === null &&
        !frame.file.includes("node_modules") &&
        !frame.file.startsWith("node:") &&
        ((frame.column ?? 0) > 200 || /(^|[.-])(min|[0-9a-f]{6,}|[A-Za-z0-9_-]{8})\.(c|m)?js/.test(frame.file))
    );
}

/** A source's path as somebody wrote it, without the bundler's own prefixes. */
function sourceName(source: string): string {
    return source.replace(/^[a-z-]+:\/\/(\/?[^/]*\/)?/i, "").replace(/^(\.\.?\/)+/, "");
}

/** Which file of the upload each frame is, and the map that reads it. */
async function mapsFor(
    projectId: string,
    input: { release: string | null; dist: string | null; debugIds: Readonly<Record<string, string>> },
    files: readonly string[]
): Promise<Map<string, FoundFile>> {
    const found = new Map<string, FoundFile>();
    const byPath = new Map(Object.entries(input.debugIds).map(([file, id]) => [pathOf(file), id]));
    const ids = [...new Set(byPath.values())];
    const newest = { bundle: { createdAt: "desc" } } as const;
    if (ids.length > 0) {
        const rows: FoundFile[] = await prisma.telemetrySourceFile.findMany({
            where: { projectId, kind: "source_map", debugId: { in: ids } },
            select: FOUND,
            orderBy: newest,
            take: 200
        });
        for (const file of files) {
            const id = byPath.get(pathOf(file));
            const map = id ? rows.find((row) => row.debugId === id) : undefined;
            if (map) found.set(file, map);
        }
    }

    const rest = files.filter((file) => !found.has(file));
    if (rest.length === 0 || !input.release) return found;
    const bundle = {
        release: input.release,
        ...(input.dist ? { OR: [{ dist: input.dist }, { dist: null }] } : {})
    };
    const built: FoundFile[] = await prisma.telemetrySourceFile.findMany({
        where: {
            projectId,
            kind: "minified_source",
            name: { in: rest.map((file) => nameOf(pathOf(file))) },
            bundle
        },
        select: FOUND,
        orderBy: newest,
        take: 500
    });
    const matches = new Map<string, FoundFile>();
    for (const file of rest) {
        const path = pathOf(file);
        // The longest address that ends this path: a server's `/srv/app/dist/a.js`
        // is the upload's `~/dist/a.js`.
        const best = built
            .filter((row) => path === row.url || path.endsWith(row.url))
            .sort((a, b) => b.url.length - a.url.length)[0];
        if (best?.mapUrl) matches.set(file, best);
    }
    if (matches.size === 0) return found;
    const maps: FoundFile[] = await prisma.telemetrySourceFile.findMany({
        where: {
            bundleId: { in: [...new Set([...matches.values()].map((row) => row.bundleId))] },
            kind: "source_map",
            url: { in: [...new Set([...matches.values()].map((row) => row.mapUrl ?? ""))] }
        },
        select: FOUND
    });
    for (const [file, row] of matches) {
        const map = maps.find((one) => one.bundleId === row.bundleId && one.url === row.mapUrl);
        if (map) found.set(file, map);
    }
    return found;
}

/** Maps held open between reads, by the size of their text, the last used last. */
const OPEN_BYTES = 96 * 1024 * 1024;
const opened = new Map<string, { readonly map: TraceMap | null; readonly size: number }>();

function remember(id: string, map: TraceMap | null, size: number): void {
    opened.set(id, { map, size });
    let total = 0;
    for (const held of opened.values()) total += held.size;
    for (const [oldest, held] of opened) {
        if (total <= OPEN_BYTES || oldest === id) break;
        opened.delete(oldest);
        total -= held.size;
    }
}

/** One stack at a time. A new error is read through its maps as it arrives, from senders
 *  nobody has identified, and each may open an upload of hundreds of megabytes. */
let turn: Promise<unknown> = Promise.resolve();
/** Stacks waiting their turn; past this they are left as they came. */
const WAITING_MAX = 20;
let waiting = 0;

/**
 * Read a stack back through whatever maps the project holds. Never throws: an
 * event with a damaged upload behind it is still an event.
 */
export async function symbolicate(...args: Parameters<typeof readThroughMaps>): Promise<Symbolication> {
    const [, { frames }] = args;
    if (waiting >= WAITING_MAX) return { frames, unmapped: frames.some(looksMinified) };
    waiting += 1;
    const mine = turn.then(() => readThroughMaps(...args));
    turn = mine.catch(() => undefined);
    return mine.finally(() => (waiting -= 1));
}

async function readThroughMaps(
    projectId: string,
    input: {
        release: string | null;
        dist: string | null;
        debugIds: Readonly<Record<string, string>>;
        frames: readonly core.StackFrame[];
    }
): Promise<Symbolication> {
    const files = [...new Set(input.frames.filter((f) => f.file && f.line !== null).map((f) => f.file))];
    const unread = { frames: input.frames, unmapped: input.frames.some(looksMinified) };
    if (files.length === 0) return unread;
    try {
        const found = await mapsFor(projectId, input, files);
        if (found.size === 0) return unread;

        const zips = new Map<string, JSZip | null>();
        const maps = new Map<string, TraceMap | null>();
        const used = new Set<string>();
        for (const file of found.values()) {
            if (maps.has(file.id) || maps.size >= MAX_MAPS_PER_EVENT) continue;
            const held = opened.get(file.id);
            if (held) {
                opened.delete(file.id);
                opened.set(file.id, held);
                maps.set(file.id, held.map);
                if (held.map) used.add(file.bundleId);
                continue;
            }
            let zip = zips.get(file.bundleId);
            if (zip === undefined) {
                zip = await fs
                    .readFile(bundlePath(projectId, file.bundleId))
                    .then((bytes) => JSZip.loadAsync(bytes))
                    .catch(() => null);
                zips.set(file.bundleId, zip);
            }
            const json = zip ? await readEntry(zip, file.entry) : null;
            let map: TraceMap | null = null;
            try {
                map = json ? new TraceMap(json) : null;
            } catch {
                map = null;
            }
            maps.set(file.id, map);
            remember(file.id, map, json?.length ?? 0);
            if (map) used.add(file.bundleId);
        }
        if (used.size > 0) void touch([...used]);

        const positions = input.frames.map((frame) => {
            const file = found.get(frame.file);
            const map = file ? maps.get(file.id) : null;
            if (!map || frame.line === null || frame.line < 1) return null;
            // SDKs count columns from 1, a source map from 0.
            const at = originalPositionFor(map, { line: frame.line, column: Math.max(0, (frame.column ?? 1) - 1) });
            return at.source === null ? null : { map, at };
        });

        const frames = input.frames.map((frame, index): core.StackFrame => {
            const position = positions[index];
            if (!position) return frame;
            const { map, at } = position;
            const source = sourceContentFor(map, at.source!);
            const lines = source?.split("\n") ?? [];
            const line = at.line!;
            const has = line >= 1 && line <= lines.length;
            const clip = (value: string) => value.replace(/\r$/, "").slice(0, 300);
            return {
                file: sourceName(at.source!),
                // A minified function has a minified name. The name it was called
                // by, at the caller's position, is the one somebody wrote.
                function: positions[index - 1]?.at.name ?? frame.function,
                line,
                column: at.column! + 1,
                inApp: frame.inApp && !at.source!.includes("node_modules"),
                context: has ? clip(lines[line - 1]!) : null,
                pre: has ? lines.slice(Math.max(0, line - 1 - CONTEXT_LINES), line - 1).map(clip) : [],
                post: has ? lines.slice(line, line + CONTEXT_LINES).map(clip) : [],
                minified: { file: frame.file, line: frame.line, column: frame.column }
            };
        });
        return { frames, unmapped: frames.some((frame) => !frame.minified && looksMinified(frame)) };
    } catch (error) {
        console.error("polaris: could not apply source maps:", error);
        return unread;
    }
}

async function touch(bundleIds: string[]): Promise<void> {
    await prisma.telemetrySourceBundle
        .updateMany({
            where: { id: { in: bundleIds }, lastUsedAt: { lt: new Date(Date.now() - DAY_MS) } },
            data: { lastUsedAt: new Date() }
        })
        .catch(() => undefined);
}

/** How many maps each release of a project has. */
export async function releaseMaps(projectId: string): Promise<Map<string, number>> {
    const bundles = await prisma.telemetrySourceBundle.findMany({
        where: { projectId, release: { not: null } },
        select: { release: true, _count: { select: { files: { where: { kind: "source_map" } } } } },
        orderBy: { createdAt: "desc" },
        take: 500
    });
    const counts = new Map<string, number>();
    for (const bundle of bundles) {
        counts.set(bundle.release!, (counts.get(bundle.release!) ?? 0) + bundle._count.files);
    }
    return counts;
}

async function removeBundles(where: { projectId: string; release?: string; lastUsedAt?: { lt: Date } }) {
    const bundles = await prisma.telemetrySourceBundle.findMany({ where, select: { id: true } });
    for (const bundle of bundles) await fs.rm(bundlePath(where.projectId, bundle.id), { force: true });
    await prisma.telemetrySourceBundle.deleteMany({ where: { id: { in: bundles.map((b) => b.id) } } });
    return bundles.length;
}

export async function deleteReleaseMaps(projectId: string, release: string): Promise<number> {
    return removeBundles({ projectId, release });
}

/** The files of a project that is being deleted; its rows go by cascade. */
export async function forgetProjectSources(projectId: string): Promise<void> {
    await fs.rm(join(root(), projectId), { recursive: true, force: true });
}

export async function pruneSourceMaps(projectId: string, retentionDays: number, now: Date): Promise<void> {
    const days = Math.max(retentionDays, MIN_KEPT_DAYS);
    await removeBundles({ projectId, lastUsedAt: { lt: new Date(now.getTime() - days * DAY_MS) } });
}

/** Chunks of uploads that were never assembled. */
export async function sweepChunks(now: Date): Promise<void> {
    const chunks = join(root(), "chunks");
    for (const user of await fs.readdir(chunks).catch(() => [])) {
        for (const name of await fs.readdir(join(chunks, user)).catch(() => [])) {
            const path = join(chunks, user, name);
            const stat = await fs.stat(path).catch(() => null);
            if (stat && now.getTime() - stat.mtimeMs > DAY_MS) await fs.rm(path, { force: true });
        }
    }
}
