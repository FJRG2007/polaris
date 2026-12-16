/**
 * Whose name a device carries: its maker's, or the one somebody gave it here.
 *
 * A device is listed by its account on every sync under the name the maker's own
 * app shows. That name is kept beside the shown one (`sourceName`), which is how
 * the two are told apart: a shown name that still equals the maker's last name
 * was never renamed here, so a rename made at the source follows it; one that
 * differs was set here on purpose and stays, whatever the source says later.
 *
 * A row from before the source name was kept has no record of what the maker
 * called it, so a name set here then cannot be told from one the maker changed
 * since. Its first sync records the maker's name and keeps the shown one: a
 * name somebody chose is never lost, and one that only fell behind the source
 * is corrected by renaming it once, after which the rule above holds.
 */

export interface DeviceNames {
    /** The name shown. */
    readonly name: string;
    /** The maker's name as of the last sync; null before one recorded it. */
    readonly sourceName: string | null;
}

/** What to store after a sync that read the maker's name as `listed`. */
export function followSourceName(current: DeviceNames, listed: string): DeviceNames {
    const source = listed.trim();
    if (!source) return current;
    if (current.name === current.sourceName) return { name: source, sourceName: source };
    return { name: current.name, sourceName: source };
}

/** What to store when somebody renames a device here: the shown name changes,
 *  and the maker's name is pinned first so the rename is not mistaken for it. */
export function renamedHere(current: DeviceNames, name: string): DeviceNames {
    if (name === current.name) return current;
    return { name, sourceName: current.sourceName ?? current.name };
}

/** Whether two records hold the same names, so storing one over the other is a no-op. */
export function sameNames(a: DeviceNames, b: DeviceNames): boolean {
    return a.name === b.name && a.sourceName === b.sourceName;
}
