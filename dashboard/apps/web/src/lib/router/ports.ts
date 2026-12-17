/**
 * Ports at any size: a home router has 8, a datacenter stack thousands. The
 * screens hold one `PortEntry` per port and ask this module to filter, order,
 * group and cut them into pages, so no screen draws or scans a list it has not
 * bounded first. Pure: nothing here reads a machine.
 */

import Fuse from "fuse.js";

/** Ports at or under this are drawn whole, with no search or paging chrome. */
export const SMALL_PORTS = 48;
/** Rows or tiles drawn per page of a long list. */
export const PORT_PAGE = 100;
/** The most ports one machine's read keeps; the rest are counted, not sent. */
export const MAX_PORTS = 5000;

export type PortUse = "wan" | "lan" | "trunk";
export type PortLinkFilter = "all" | "up" | "down";
export type PortUseFilter = "all" | "free" | PortUse;

export interface PortEntry {
    readonly name: string;
    /** The cable is in; null when the machine does not say. */
    readonly up: boolean | null;
    readonly disabled: boolean;
    /** The port's own label or comment. */
    readonly comment: string;
    /** What the port is used for, in the reader's words ("Line 1", "Office"), null when free. */
    readonly useLabel: string | null;
    /** The role the port plays, when it has one. */
    readonly use: PortUse | null;
    /** Every VLAN that rides the port. */
    readonly vlans: readonly number[];
    /** The cage kind (`SFP+`) when the port is not RJ-45. */
    readonly cage?: string | null;
}

export interface PortFilter {
    readonly text: string;
    readonly link: PortLinkFilter;
    readonly use: PortUseFilter;
    readonly vlan: number | null;
}

export const NO_FILTER: PortFilter = { text: "", link: "all", use: "all", vlan: null };

export function isFiltering(filter: PortFilter): boolean {
    return filter.text.trim() !== "" || filter.link !== "all" || filter.use !== "all" || filter.vlan !== null;
}

/**
 * The switch a port belongs to, from names that carry one: `sw2/ether5`,
 * `2:ether5`, `1/1/5` (stack member, slot, port) belong to `sw2`, `2`, `1/1`.
 * A plain name belongs to no switch.
 */
export function deviceOf(name: string): string | null {
    const cut = Math.max(name.lastIndexOf("/"), name.lastIndexOf(":"));
    return cut > 0 ? name.slice(0, cut) : null;
}

/** The group a port is listed under: its switch, else its cage kind, else none. */
export function groupKeyOf(port: Pick<PortEntry, "name" | "cage">): string {
    return deviceOf(port.name) ?? port.cage ?? "";
}

const collator = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

/** Port names in the order a person counts them: `ether2` before `ether10`. */
export function byPortName(a: string, b: string): number {
    return collator.compare(a, b);
}

/** 0 free and linked, 1 free, 2 in use, 3 disabled: what to offer first for a new job. */
function rank(port: PortEntry): number {
    if (port.disabled) return 3;
    if (port.use !== null || port.useLabel !== null) return 2;
    return port.up === false ? 1 : 0;
}

/** Free ports with a cable first, the ports already in use after, each in counting order. */
export function recommendedFirst(ports: readonly PortEntry[]): PortEntry[] {
    return [...ports].sort((a, b) => rank(a) - rank(b) || byPortName(a.name, b.name));
}

interface Haystack {
    readonly entry: PortEntry;
    readonly name: string;
    readonly comment: string;
    readonly device: string;
    readonly use: string;
    readonly vlan: string;
}

function haystackOf(entry: PortEntry): Haystack {
    return {
        entry,
        name: entry.name,
        comment: entry.comment,
        device: deviceOf(entry.name) ?? "",
        use: entry.useLabel ?? "",
        vlan: entry.vlans.map((vlan) => `vlan ${vlan}`).join(" ")
    };
}

/** A search over ports: by name, comment, switch, VLAN and what the port is used for. */
export function portSearch(ports: readonly PortEntry[]): (query: string) => PortEntry[] {
    const fuse = new Fuse(ports.map(haystackOf), {
        threshold: 0.3,
        ignoreLocation: true,
        keys: [
            { name: "name", weight: 3 },
            { name: "comment", weight: 2 },
            { name: "device", weight: 2 },
            { name: "vlan", weight: 2 },
            { name: "use", weight: 1 }
        ]
    });
    return (query) => fuse.search(query.trim()).map((hit) => hit.item.entry);
}

function passes(port: PortEntry, filter: PortFilter): boolean {
    if (filter.link === "up" && port.up !== true) return false;
    if (filter.link === "down" && port.up === true) return false;
    if (filter.use === "free" && (port.use !== null || port.useLabel !== null)) return false;
    if (filter.use !== "all" && filter.use !== "free" && port.use !== filter.use) return false;
    return filter.vlan === null || port.vlans.includes(filter.vlan);
}

/**
 * The ports a filter keeps. Text narrows by search, in the search's own order
 * of closeness; the other facets keep the order the ports came in.
 */
export function filterPorts(
    ports: readonly PortEntry[],
    filter: PortFilter,
    search: (query: string) => PortEntry[] = portSearch(ports)
): PortEntry[] {
    const base = filter.text.trim() === "" ? ports : search(filter.text);
    return isFiltering(filter) ? base.filter((port) => passes(port, filter)) : [...base];
}

export interface PortGroup {
    readonly key: string;
    readonly ports: readonly PortEntry[];
}

/** Ports under their switch or cage kind, in the order each group first appears. */
export function groupPorts(ports: readonly PortEntry[]): PortGroup[] {
    const groups = new Map<string, PortEntry[]>();
    for (const port of ports) {
        const key = groupKeyOf(port);
        const list = groups.get(key);
        if (list) list.push(port);
        else groups.set(key, [port]);
    }
    return [...groups].map(([key, list]) => ({ key, ports: list }));
}

export interface PortTotals {
    readonly total: number;
    readonly up: number;
    readonly disabled: number;
}

export function totalsOf(ports: readonly Pick<PortEntry, "up" | "disabled">[]): PortTotals {
    let up = 0;
    let disabled = 0;
    for (const port of ports) {
        if (port.disabled) disabled += 1;
        else if (port.up === true) up += 1;
    }
    return { total: ports.length, up, disabled };
}

/** The distinct VLANs the ports carry, ascending, for a filter to offer. */
export function vlansOf(ports: readonly Pick<PortEntry, "vlans">[]): number[] {
    const seen = new Set<number>();
    for (const port of ports) for (const vlan of port.vlans) seen.add(vlan);
    return [...seen].sort((a, b) => a - b);
}

export interface PortPage {
    readonly items: PortEntry[];
    readonly next: string | null;
}

/** One page of a list, by an opaque cursor: the offset the page starts at. */
export function pageOf<T>(list: readonly T[], cursor: string | null, size = PORT_PAGE) {
    const from = cursor ? Math.max(0, Number(cursor) || 0) : 0;
    const to = from + size;
    return { items: list.slice(from, to), next: to < list.length ? String(to) : null };
}

/** The entry for each name of a plain list, with whatever the screen knows of it. */
export function entriesOf(
    names: readonly string[],
    about: (name: string) => Partial<Omit<PortEntry, "name">> = () => ({})
): PortEntry[] {
    return names.map((name) => ({
        up: null,
        disabled: false,
        comment: "",
        useLabel: null,
        use: null,
        vlans: [],
        ...about(name),
        name
    }));
}

/** A short stamp of what the ports say, so a picker's cached pages go with the data they came from. */
export function portsStamp(ports: readonly PortEntry[]): string {
    let hash = 2166136261;
    for (const port of ports) {
        const text = `${port.name}|${port.up}|${port.disabled}|${port.useLabel ?? ""}|${port.vlans.join(",")}|${port.comment}`;
        for (let at = 0; at < text.length; at += 1) {
            hash = Math.imul(hash ^ text.charCodeAt(at), 16777619) >>> 0;
        }
    }
    return `${ports.length}:${hash.toString(36)}`;
}
