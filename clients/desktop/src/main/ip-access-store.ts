/**
 * The access credential kept for each Polaris reached on a bare public IP
 * (`shared/access-link`), with the local CA fingerprint its access link carried.
 *
 * Kept like the API key (`api-key-store`): encrypted with `safeStorage`, never
 * written in plain text. Where it cannot be kept safely it lives for this run
 * only, and the access link is asked for again next time. Held in memory as
 * well, because every request the session sends asks for it.
 */

import { join } from "node:path";
import { app, safeStorage } from "electron";
import { canKeepApiKey } from "./api-key-store";
import type { IpAccessEntries } from "@/shared/access-link";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";

type Entry = IpAccessEntries[string];

function file(): string {
    return join(app.getPath("userData"), "ip-access.bin");
}

/** The stored entries as decrypted text, read leniently. Pure, for the tests. */
export function readIpAccessEntries(text: string): Record<string, Entry> {
    let raw: unknown;
    try {
        raw = JSON.parse(text);
    } catch {
        return {};
    }
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
    const entries: Record<string, Entry> = {};
    for (const [origin, value] of Object.entries(raw as Record<string, unknown>)) {
        const entry = value as { credential?: unknown; ca?: unknown; } | null;
        if (!entry || typeof entry.credential !== "string" || !entry.credential) continue;
        entries[origin] = { credential: entry.credential, ca: typeof entry.ca === "string" && /^[0-9a-f]{64}$/.test(entry.ca) ? entry.ca : null };
    }
    return entries;
}

let held: Record<string, Entry> | null = null;

/** Every entry kept, by origin. */
export function ipAccessEntries(): IpAccessEntries {
    if (held) return held;
    held = {};
    if (canKeepApiKey()) {
        try {
            held = readIpAccessEntries(safeStorage.decryptString(readFileSync(file())));
        } catch {
            // Nothing kept yet, or unreadable: nothing to send.
        }
    }
    return held;
}

function save(entries: Record<string, Entry>): void {
    held = entries;
    if (!canKeepApiKey()) return;
    if (Object.keys(entries).length === 0) {
        rmSync(file(), { force: true });
        return;
    }
    const temp = `${file()}.${process.pid}.tmp`;
    writeFileSync(temp, safeStorage.encryptString(JSON.stringify(entries)), { mode: 0o600 });
    renameSync(temp, file());
}

/** Keep (or replace) the entry for an address. */
export function keepIpAccess(origin: string, entry: Entry): void {
    save({ ...ipAccessEntries(), [origin]: entry });
}

/** Forget the entry for an address; the others stay. */
export function forgetIpAccess(origin: string): void {
    const { [origin]: _gone, ...rest } = ipAccessEntries();
    save(rest);
}
