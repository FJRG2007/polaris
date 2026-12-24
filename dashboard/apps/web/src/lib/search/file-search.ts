/**
 * Drive files in the palette.
 *
 * Drive keeps no index of names: a file lives in whatever storage it was put in,
 * and the only way to find one by name is to walk that storage. So this walks
 * every drive the reader can open, the same way Drive's own search walks one,
 * with the same refusals - a folder they cannot read is neither searched nor
 * named, a locked folder and the trash are never entered - and with a budget, so
 * a broad term over a huge NAS answers with what it found rather than hanging.
 *
 * Pages are cut from one ranked list. The walk collects up to `MOST_MATCHES`
 * matches across every drive, ranks them (a name that is the term, then one that
 * starts with it, then shallower paths), and a page is a slice of that. The walk
 * is deterministic for a tree that did not change, so the second page is the
 * continuation of the first rather than a different search.
 */

import type { StorageDriver } from "@polaris/storage";
import type { FileHit } from "@/lib/search/file-hits";
import { listLocks } from "@/lib/access-lock-service";
import { scopeOrgIdFor } from "@/lib/workspace-scope";
import { isReservedRootPath } from "@/lib/system-paths";
import { sessionCan, type SessionUser } from "@/lib/session";
import { getDriverForConnection, listAccessibleConnections } from "@/lib/storage-service";
import { matchesStructured, normalizePathTarget, parseSearch } from "@/app/(app)/drive/search-query";
import { authorizeDrive, drivePathFilter, DriveAccessError, DriveLockedError } from "@/lib/drive-authz";

/** Rows one page carries. */
export const FILE_PAGE = 20;
/** Matches collected before ranking; past it the answer says it stopped. */
const MOST_MATCHES = 200;
/** Folders listed per drive, so one deep tree cannot use the whole budget. */
const MOST_FOLDERS_PER_DRIVE = 4000;
/** Wall-clock budget for one search across every drive. */
const SEARCH_BUDGET_MS = 6000;

export interface FilePage {
    readonly hits: FileHit[];
    /** The cursor of the next page, or null when this was the last. */
    readonly next: number | null;
    /** The walk stopped on its budget, so there may be matches it never reached. */
    readonly truncated: boolean;
}

/** Where a match ranks: lower first. */
function rankOf(hit: FileHit, words: readonly string[]): number {
    const name = hit.name.toLowerCase();
    const stem = name.replace(/\.[^.]+$/, "");
    const term = words.join(" ");
    const depth = hit.path.split("/").length;
    let tier = 3;
    if (term && (name === term || stem === term)) tier = 0;
    else if (term && name.startsWith(term)) tier = 1;
    else if (words.some((word) => name.startsWith(word))) tier = 2;
    return tier * 1000 + Math.min(depth, 999);
}

/**
 * Search every drive the reader can open.
 *
 * @param user - Who is asking; everything is checked against what they can read.
 * @param query - Drive's own search syntax: words, `*.pdf`, `ext:pdf`, a path.
 * @param cursor - Where the page starts in the ranked list (0 for the first).
 */
export async function searchFiles(user: SessionUser, query: string, cursor = 0): Promise<FilePage> {
    const empty: FilePage = { hits: [], next: null, truncated: false };
    if (!(await sessionCan(user, "drive.read"))) return empty;

    const parsed = parseSearch(query.trim());
    if (parsed.error) return empty;
    const words = parsed.fuzzy ? parsed.fuzzy.toLowerCase().split(/\s+/).filter(Boolean) : [];
    if (parsed.extensions.length === 0 && parsed.patterns.length === 0 && words.length === 0) return empty;

    const matches = (name: string, path: string): boolean => {
        if (!matchesStructured(name, path, parsed)) return false;
        if (words.length === 0) return true;
        const haystack = parsed.pathMode ? normalizePathTarget(path) : name.toLowerCase();
        return words.every((word) => haystack.includes(word));
    };

    const connections = await listAccessibleConnections(user.id, await scopeOrgIdFor(user.id));
    const deadline = Date.now() + SEARCH_BUDGET_MS;
    const found: FileHit[] = [];
    let truncated = false;

    for (const connection of connections) {
        if (found.length >= MOST_MATCHES || Date.now() >= deadline) {
            truncated = true;
            break;
        }
        const stopped = await walkDrive(user.id, connection, matches, found, deadline);
        truncated ||= stopped;
    }

    const ranked = found
        .map((hit) => ({ hit, rank: rankOf(hit, words) }))
        .sort((a, b) => a.rank - b.rank || a.hit.name.localeCompare(b.hit.name))
        .map(({ hit }) => hit);
    const start = Math.max(0, Math.min(cursor, ranked.length));
    const hits = ranked.slice(start, start + FILE_PAGE);
    const next = start + FILE_PAGE < ranked.length ? start + FILE_PAGE : null;
    return { hits, next, truncated };
}

/**
 * Walk one drive breadth first, appending what matches. Answers whether it
 * stopped on a budget rather than at the end of the tree.
 */
async function walkDrive(
    userId: string,
    connection: { readonly id: string; readonly name: string },
    matches: (name: string, path: string) => boolean,
    found: FileHit[],
    deadline: number
): Promise<boolean> {
    try {
        await authorizeDrive(userId, connection.id, "", "read");
    } catch (caught) {
        // A drive whose root is locked or shared only in part is searched from
        // what the reader can open in it: the filter below decides per path.
        if (!(caught instanceof DriveAccessError) && !(caught instanceof DriveLockedError)) throw caught;
    }

    let driver: StorageDriver;
    try {
        driver = await getDriverForConnection(connection.id, { userId });
    } catch {
        // A drive that is offline is left out of the answer, not the reason
        // there is none.
        return false;
    }

    try {
        const lockedRoots = new Set((await listLocks(connection.id)).map((lock) => lock.path).filter(Boolean));
        const mayRead = await drivePathFilter(userId, connection.id, "read");
        const queue: string[] = [""];
        let folders = 0;
        while (queue.length > 0) {
            if (found.length >= MOST_MATCHES) return true;
            if (folders >= MOST_FOLDERS_PER_DRIVE || Date.now() >= deadline) return true;
            const current = queue.shift() as string;
            folders++;
            let listing;
            try {
                listing = await driver.list(current);
            } catch {
                continue;
            }
            for (const entry of listing.entries) {
                if (entry.kind === "symlink") continue;
                if (isReservedRootPath(entry.path)) continue;
                if (lockedRoots.has(entry.path)) continue;
                if (!(await mayRead(entry.path))) continue;
                if (entry.kind === "dir") queue.push(entry.path);
                if (!matches(entry.name, entry.path)) continue;
                found.push({
                    connectionId: connection.id,
                    connectionName: connection.name,
                    path: entry.path,
                    name: entry.name,
                    kind: entry.kind,
                    size: entry.size.toString(),
                    modifiedAt: entry.modifiedAt.toISOString(),
                    createdAt: (entry.createdAt ?? entry.modifiedAt).toISOString()
                });
                if (found.length >= MOST_MATCHES) return true;
            }
        }
        return false;
    } finally {
        await driver.dispose();
    }
}
