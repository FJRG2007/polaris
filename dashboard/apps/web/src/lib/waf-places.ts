/**
 * Handing the edge what it needs to answer "which country?" and "which network?" by
 * itself: the location databases, written beside the address list every guard already
 * reads. Only while some rule asks - they are megabytes, and most instances never do.
 */

import { promisify } from "node:util";
import { dirname, join } from "node:path";
import { gzip } from "node:zlib";
import { prisma } from "@polaris/db";
import { GEO_ASN_FILE, GEO_COUNTRY_FILE } from "@polaris/core";
import { getSetting, setSetting } from "@/lib/setting-store";
import { locationFile, type LocationFile } from "@/lib/ip-location";
import { edgeOf, serversWithGuards, snapshotPath } from "@/lib/waf-intel-service";
import { copyFile, mkdir, readFile, rename, stat, unlink, utimes } from "node:fs/promises";

const FILES = { country: GEO_COUNTRY_FILE, asn: GEO_ASN_FILE } as const;

/** Which of the two any saved rule reads. */
async function asked(): Promise<LocationFile[]> {
    const kinds: LocationFile[] = ["country", "asn"];
    const counts = await Promise.all(
        kinds.map((kind) => {
            const holds = { contains: `"field":"${kind}"` };
            return prisma.wafRule.count({ where: { OR: [{ rules: holds }, { frameRules: holds }] } });
        })
    );
    return kinds.filter((_, index) => counts[index]! > 0);
}

let running = false;

/** Bring every guard's copies up to date. Never throws; the next tick tries again. */
export async function publishWafPlaces(): Promise<void> {
    if (running) return;
    running = true;
    try {
        for (const kind of await asked()) {
            const source = await locationFile(kind);
            if (!source) continue;
            await copyHere(source, join(dirname(snapshotPath()), FILES[kind]));
            await copyToServers(kind, source);
        }
    } catch (caught) {
        console.error(
            "polaris: handing the edge its location data failed:",
            caught instanceof Error ? caught.message : caught
        );
    } finally {
        running = false;
    }
}

interface Source {
    readonly path: string;
    readonly size: number;
    readonly mtimeMs: number;
}

/** The copy keeps the original's time, which is how the next pass knows it is current. */
async function copyHere(source: Source, target: string): Promise<void> {
    const have = await stat(target).catch(() => null);
    const same = have && have.size === source.size && Math.abs(have.mtimeMs - source.mtimeMs) < 2000;
    if (same) return;
    await mkdir(dirname(target), { recursive: true });
    const temporary = `${target}.${process.pid}.tmp`;
    try {
        await copyFile(source.path, temporary);
        await utimes(temporary, source.mtimeMs / 1000, source.mtimeMs / 1000);
        await rename(temporary, target);
    } catch (caught) {
        await unlink(temporary).catch(() => undefined);
        throw caught;
    }
}

async function copyToServers(kind: LocationFile, source: Source): Promise<void> {
    const hosts = await serversWithGuards();
    const stamp = `${source.size}:${Math.floor(source.mtimeMs)}`;
    let packed: Buffer | null = null;
    for (const host of hosts) {
        const key = `waf.places.pushed.${kind}.${host.id}`;
        if ((await getSetting(key)) === stamp) continue;
        try {
            packed ??= await promisify(gzip)(await readFile(source.path));
            await (await edgeOf(host)).pushPlaces(FILES[kind], packed);
            await setSetting(key, stamp);
        } catch (caught) {
            console.warn(
                `polaris: could not hand location data to server ${host.id}:`,
                caught instanceof Error ? caught.message : caught
            );
        }
    }
}
