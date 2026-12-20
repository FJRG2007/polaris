/**
 * Reads and writes the trusted-address list together with its notes.
 *
 * The list itself is `waf.jails.ignore`, owned by the intel service and read by every
 * detector; this adds a second setting beside it for who added an address, when and
 * why, and the one slow thing trusting does: taking the address out of every
 * machine's own firewall.
 *
 * That last step is why this exists as more than a setting. It reaches every enrolled
 * server over SSH, and Next.js runs one page's server actions one at a time, so doing
 * it inside the save made a single slow machine freeze the page. Now the save writes
 * the list and returns; the lift runs afterwards, for the addresses that were just
 * added and no others, all at once with a clock on each, and records on the entry
 * whether it reached every machine so the table can say so.
 */

import { getSetting, setSetting } from "@/lib/setting-store";
import { liftHostBlocks } from "@/lib/waf-ssh-service";
import { getWafIgnoreList, setWafIgnoreList } from "@/lib/waf-intel-service";
import {
    parseTrustedMeta,
    trustedEntries,
    type TrustedAdd,
    type TrustedEntry,
    type TrustedMeta
} from "@/lib/waf-trusted";

const META_KEY = "waf.jails.ignore.meta";

async function readMeta(): Promise<Record<string, TrustedMeta>> {
    return parseTrustedMeta(await getSetting(META_KEY));
}

async function writeMeta(meta: Record<string, TrustedMeta>, list: readonly string[]): Promise<void> {
    // Only addresses still on the list keep a record, so a removed entry's note does
    // not come back attached to the next person who trusts the same address.
    const kept = Object.fromEntries(Object.entries(meta).filter(([address]) => list.includes(address)));
    await setSetting(META_KEY, JSON.stringify(kept));
}

/** The list with its notes, for the table. */
export async function listTrusted(): Promise<TrustedEntry[]> {
    const [list, meta] = await Promise.all([getWafIgnoreList(), readMeta()]);
    return trustedEntries(list, meta);
}

/** Add addresses. Returns the ones that were new, which are the only ones to lift. */
export async function addTrusted(
    items: readonly TrustedAdd[],
    author: { id: string; name: string }
): Promise<{ added: string[]; entries: TrustedEntry[] }> {
    const [list, meta] = await Promise.all([getWafIgnoreList(), readMeta()]);
    const added: string[] = [];
    for (const item of items) {
        if (list.includes(item.address) || added.includes(item.address)) {
            // Adding a note to an address already trusted is an edit, not a duplicate.
            if (item.note !== undefined) meta[item.address] = { ...meta[item.address], note: item.note };
            continue;
        }
        added.push(item.address);
        meta[item.address] = {
            ...(item.note !== undefined ? { note: item.note } : {}),
            by: author.name.slice(0, 200),
            byId: author.id,
            at: new Date().toISOString()
        };
    }
    const next = [...list, ...added];
    // Always written: it also drops the bans the new addresses were already serving.
    await setWafIgnoreList(next);
    await writeMeta(meta, next);
    return { added, entries: trustedEntries(next, meta) };
}

/** Remove addresses. Nothing to lift: an address leaving the list is judged again. */
export async function removeTrusted(addresses: readonly string[]): Promise<TrustedEntry[]> {
    const [list, meta] = await Promise.all([getWafIgnoreList(), readMeta()]);
    const gone = new Set(addresses);
    const next = list.filter((address) => !gone.has(address));
    if (next.length !== list.length) await setWafIgnoreList(next);
    await writeMeta(meta, next);
    return trustedEntries(next, meta);
}

/**
 * Replace the whole list, the way the older chip editor and the anomaly panel did.
 * Returns only what was not there before, so a caller lifts those and nothing else.
 */
export async function replaceTrusted(
    entries: readonly string[],
    author: { id: string; name: string }
): Promise<string[]> {
    const before = await getWafIgnoreList();
    const next = [...new Set(entries)];
    const added = next.filter((address) => !before.includes(address));
    const meta = await readMeta();
    const stamp = new Date().toISOString();
    for (const address of added) {
        meta[address] = { by: author.name.slice(0, 200), byId: author.id, at: stamp };
    }
    await setWafIgnoreList(next);
    await writeMeta(meta, next);
    return added;
}

/**
 * Lift these addresses from every machine's firewall, all at once, and record on each
 * entry whether every machine was reached. Never throws: it runs after the save has
 * already answered, and there is nobody left to hand an error to.
 */
export async function liftTrustedOnHosts(addresses: readonly string[]): Promise<Record<string, boolean>> {
    const results = await Promise.all(
        addresses.map(async (address) => {
            try {
                const { unreached } = await liftHostBlocks(address);
                return [address, unreached > 0] as const;
            } catch (error) {
                console.error("polaris: could not lift a host-level block:", error);
                return [address, true] as const;
            }
        })
    );
    const failed = Object.fromEntries(results);
    try {
        const [list, meta] = await Promise.all([getWafIgnoreList(), readMeta()]);
        for (const [address, liftFailed] of results) {
            if (!list.includes(address)) continue;
            const { liftFailed: _previous, ...rest } = meta[address] ?? {};
            meta[address] = liftFailed ? { ...rest, liftFailed: true } : rest;
        }
        await writeMeta(meta, list);
    } catch (error) {
        console.error("polaris: could not record a host-level lift:", error);
    }
    return failed;
}
