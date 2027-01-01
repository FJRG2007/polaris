/**
 * Each kind of source read into parts of text, always as the person who added
 * it and with their access checked again now. What goes wrong comes out as one
 * code: an address, a host or a driver's message never leaves here.
 *
 * Server-only.
 */

import * as shared from "./shared";
import { prisma } from "@polaris/db";
import { createHash } from "node:crypto";
import type { SourceRecord } from "./db";
import { fileText, readable, rowsText } from "./extract";

export interface Part {
    /** The file, page or table: stable across reads. */
    part: string;
    title: string;
    text: string;
}

export type ReadResult =
    | { kind: "unchanged" }
    | { kind: "parts"; parts: Part[]; bytes: number; mark: string };

export class SourceFailure extends Error {
    public constructor(public readonly code: shared.SourceError) {
        super(code);
        this.name = "SourceFailure";
    }
}

export const digest = (text: string): string => createHash("sha256").update(text).digest("hex");

function done(parts: Part[], previous: string, mark?: string): ReadResult {
    const next = mark ?? digest(JSON.stringify(parts));
    if (next === previous) return { kind: "unchanged" };
    const kept = parts.filter((part) => part.text.trim());
    if (kept.length === 0) throw new SourceFailure("no_text");
    const bytes = kept.reduce((sum, part) => sum + Buffer.byteLength(part.text), 0);
    return { kind: "parts", parts: kept, bytes, mark: next };
}

async function upload(source: SourceRecord): Promise<ReadResult> {
    // Its bytes are dropped once read: what was read of it is what is kept.
    if (!source.content) {
        if (source.mark) return { kind: "unchanged" };
        throw new SourceFailure("gone");
    }
    const text = await fileText(source.label, source.content);
    if (text === null) throw new SourceFailure("unsupported");
    return done([{ part: source.label, title: source.label, text }], source.mark);
}

interface DriveConfig {
    connectionId: string;
    path: string;
    dir: boolean;
}

async function bytesOf(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
    const chunks: Uint8Array[] = [];
    let total = 0;
    const reader = stream.getReader();
    for (;;) {
        const { done: ended, value } = await reader.read();
        if (ended) break;
        total += value.length;
        if (total > shared.FILE_MAX_BYTES) {
            await reader.cancel().catch(() => undefined);
            throw new SourceFailure("too_large");
        }
        chunks.push(value);
    }
    return Buffer.concat(chunks);
}

async function drive(source: SourceRecord): Promise<ReadResult> {
    const config = source.config as DriveConfig;
    const authz = await import("@/lib/drive-authz");
    const { isReservedPath } = await import("@/lib/system-paths");
    if (isReservedPath(config.path)) throw new SourceFailure("no_access");
    let driver;
    try {
        driver = await authz.requireDriveDriver(source.addedById, config.connectionId, config.path, "read");
    } catch (error) {
        if (error instanceof authz.DriveAccessError || error instanceof authz.DriveLockedError)
            throw new SourceFailure("no_access");
        throw new SourceFailure("gone");
    }
    try {
        const files: { path: string; name: string; size: number; at: string }[] = [];
        if (!config.dir) {
            const entry = await driver.stat(config.path).catch(() => null);
            if (!entry || entry.kind !== "file") throw new SourceFailure("gone");
            files.push({ path: entry.path, name: entry.name, size: Number(entry.size), at: entry.modifiedAt.toISOString() });
        } else {
            const allowed = await authz.drivePathFilter(source.addedById, config.connectionId, "read");
            const folders = [config.path];
            // Bounded both ways: a tree of empty folders ends too.
            for (let walked = 0; folders.length > 0 && walked < 500 && files.length < shared.FOLDER_FILES_MOST; walked++) {
                const folder = folders.shift()!;
                let cursor: string | undefined;
                do {
                    const page = await driver.list(folder, cursor ? { cursor } : undefined);
                    for (const entry of page.entries) {
                        if (entry.kind === "symlink" || isReservedPath(entry.path)) continue;
                        if (!(await allowed(entry.path)) || (await authz.underLock(config.connectionId, entry.path)))
                            continue;
                        if (entry.kind === "dir") folders.push(entry.path);
                        else if (readable(entry.name) && Number(entry.size) <= shared.FILE_MAX_BYTES)
                            files.push({
                                path: entry.path,
                                name: entry.name,
                                size: Number(entry.size),
                                at: entry.modifiedAt.toISOString()
                            });
                        if (files.length >= shared.FOLDER_FILES_MOST) break;
                    }
                    cursor = page.nextCursor;
                } while (cursor && files.length < shared.FOLDER_FILES_MOST);
            }
        }
        // Names, sizes and times: nothing is downloaded while these stand.
        const mark = digest(JSON.stringify(files));
        if (mark === source.mark) return { kind: "unchanged" };
        const parts: Part[] = [];
        for (const file of files) {
            if (file.size > shared.FILE_MAX_BYTES) throw new SourceFailure("too_large");
            const text = await fileText(file.name, await bytesOf(await driver.readStream(file.path)));
            if (text === null) throw new SourceFailure("unsupported");
            parts.push({ part: file.path, title: file.name, text });
        }
        return done(parts, source.mark, mark);
    } finally {
        await driver.dispose().catch(() => undefined);
    }
}

async function note(source: SourceRecord): Promise<ReadResult> {
    const { noteId } = source.config as { noteId: string };
    const access = await import("@/lib/notes/access");
    const { getNote } = await import("@/lib/notes/note-service");
    try {
        await access.requireNote({ id: source.addedById, isAdmin: false }, noteId, "viewer" as never);
    } catch (error) {
        if (error instanceof access.NoteAccessError) throw new SourceFailure("no_access");
        throw error;
    }
    const found = await getNote(noteId);
    if (!found) throw new SourceFailure("gone");
    const title = found.title || source.label;
    return done([{ part: noteId, title, text: found.body }], source.mark);
}

async function web(source: SourceRecord): Promise<ReadResult> {
    const { url, sitemap } = source.config as { url: string; sitemap: boolean };
    const { readPage } = await import("@/lib/polar/web");
    let pages = [url];
    if (sitemap) pages = await sitemapPages(url);
    const parts: Part[] = [];
    for (const address of pages) {
        let offset = 0;
        let text = "";
        let title = address;
        // A long page is read in the parts the reader gives, a few of them.
        for (let round = 0; round < 5; round++) {
            const page = await readPage(address, { offset });
            if (!page.ok) break;
            title = page.title;
            text += page.text;
            if (page.next === null) break;
            offset = page.next;
        }
        if (text) parts.push({ part: address, title, text });
    }
    if (parts.length === 0) throw new SourceFailure("web_unreachable");
    return done(parts, source.mark);
}

/** The pages a sitemap lists on its own host, at most `PAGES_MOST`. */
async function sitemapPages(address: string): Promise<string[]> {
    const net = await import("@/lib/safe-fetch");
    const { decodeEntities } = await import("@/lib/polar/web");
    const start = net.safeUrl(address);
    const response = start ? await net.follow(start, "application/xml,text/xml") : null;
    if (!start || !response?.ok) throw new SourceFailure("web_unreachable");
    const bytes = await net.readAtMost(response, 2_000_000);
    const xml = bytes ? new TextDecoder().decode(bytes) : "";
    const out = new Set<string>();
    for (const match of xml.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/g)) {
        const url = net.safeUrl(decodeEntities(match[1]!));
        if (url && url.host === start.host && !url.pathname.endsWith(".xml")) out.add(url.href);
        if (out.size >= shared.PAGES_MOST) break;
    }
    if (out.size === 0) throw new SourceFailure("web_unreachable");
    return [...out];
}

export interface DatabaseConfig {
    connectionId: string;
    tables: { namespace: string | null; name: string }[];
    statement: string;
}

/** One statement that reads. The connection is also opened read-only, so the
 *  engine refuses what this lets through. */
export function singleRead(statement: string): boolean {
    const text = statement.trim().replace(/;\s*$/, "");
    return /^(select|with)\b/i.test(text) && !text.includes(";");
}

async function database(source: SourceRecord): Promise<ReadResult> {
    const config = source.config as DatabaseConfig;
    if (config.statement && !singleRead(config.statement)) throw new SourceFailure("db_statement");
    try {
        const { openAddress } = await import("@/lib/data/connections");
        const { withDriver } = await import("@/lib/data/open");
        const address = await openAddress(source.addedById, config.connectionId);
        const parts = await withDriver({ ...address, readOnly: true }, async (driver) => {
            const out: Part[] = [];
            if (config.statement) {
                const [result] = await driver.run(config.statement.replace(/;\s*$/, ""));
                if (!result) return out;
                out.push({
                    part: "query",
                    title: source.label,
                    text: rowsText(result.columns, result.rows.slice(0, shared.TABLE_ROWS_MOST))
                });
                return out;
            }
            for (const table of config.tables) {
                const rows: unknown[][] = [];
                let columns: string[] = [];
                let cursor: string | null = null;
                while (rows.length < shared.TABLE_ROWS_MOST) {
                    const page = await driver.rows(table.namespace, table.name, {
                        limit: 500,
                        offset: rows.length,
                        cursor
                    });
                    columns = page.columns.map((column) => column.name);
                    rows.push(...page.rows.map((row) => columns.map((column) => row[column])));
                    cursor = page.cursor ?? null;
                    if (page.rows.length === 0 || (page.rows.length < 500 && !cursor)) break;
                }
                out.push({
                    part: `${table.namespace ?? ""}.${table.name}`,
                    title: table.name,
                    text: rowsText(columns, rows.slice(0, shared.TABLE_ROWS_MOST))
                });
            }
            return out;
        });
        return done(parts, source.mark);
    } catch (error) {
        if (error instanceof SourceFailure) throw error;
        if (error instanceof Error && error.name === "ConnectionGone") throw new SourceFailure("no_access");
        // The driver's words can carry the host or the login: they stay here.
        console.warn(`polar knowledge: a database source could not be read (${(error as Error).name})`);
        throw new SourceFailure("db_unreachable");
    }
}

const READERS: Record<shared.SourceKind, (source: SourceRecord) => Promise<ReadResult>> = {
    upload,
    drive,
    text: async (source) => {
        const { text } = source.config as { text: string };
        return done([{ part: "text", title: source.label, text }], source.mark);
    },
    note,
    web,
    database
};

export async function readSource(source: SourceRecord): Promise<ReadResult> {
    const reader = READERS[source.kind as shared.SourceKind];
    if (!reader) throw new SourceFailure("unsupported");
    return reader(source);
}

/** Whether the account behind a source still stands. */
export async function accountStands(userId: string): Promise<boolean> {
    return (await prisma.user.findUnique({ where: { id: userId }, select: { id: true } })) !== null;
}
