/**
 * Which containers are one service.
 *
 * A container can run inside another's network - a port forwarder, or a tunnel
 * in the namespace a sleeping holder keeps open. Compose names the two alike, so
 * listed side by side they read as the same thing running twice. The engine says
 * who shares whose network (`container:<id>`), and that is what pairs them; the
 * names are only read when an answer carries no network mode at all.
 *
 * Pure and client-safe: the listing groups with it before it pages, and the
 * screens group again with it to draw.
 */

export interface GroupableContainer {
    readonly id?: string | undefined;
    readonly name: string;
    readonly image: string;
    /** The engine's `HostConfig.NetworkMode`. Absent from an answer that
     *  predates it, which is when the names are read instead. */
    readonly networkMode?: string | null | undefined;
}

export type HelperKind = "forwarder" | "tunnel" | "sidecar";

export interface ContainerGroup<T> {
    readonly main: T;
    readonly helpers: readonly T[];
    /** Set when `main` is itself a helper whose container is gone. */
    readonly orphan: HelperKind | null;
}

const SHARED = "container:";
/** How much of an id is enough to name a container, as the engine prints it. */
const SHORT_ID = 12;
const FORWARDER_NAME = /^(.+)-p\d{1,5}$/;
const TUNNEL_NAME = /^(wg-(?:nat|pub)-[a-f0-9]+)-wg$/;

export function helperKind(row: GroupableContainer): HelperKind {
    if (row.image.includes("socat")) return "forwarder";
    if (/service-tunnel|wireguard/.test(row.image) || TUNNEL_NAME.test(row.name)) return "tunnel";
    return "sidecar";
}

/** What a row says it hangs off: an id or a name, or null for a container with a
 *  network of its own. */
function parentRef(row: GroupableContainer): string | null {
    const mode = row.networkMode;
    if (mode) return mode.startsWith(SHARED) ? mode.slice(SHARED.length) : null;
    const tunnel = TUNNEL_NAME.exec(row.name);
    if (tunnel) return tunnel[1] ?? null;
    return helperKind(row) === "forwarder" ? (FORWARDER_NAME.exec(row.name)?.[1] ?? null) : null;
}

/**
 * The rows as services: each container with a network of its own, and the ones
 * running inside it. Keeps the order the rows came in.
 */
export function groupContainers<T extends GroupableContainer>(
    rows: readonly T[]
): ContainerGroup<T>[] {
    const byRef = new Map<string, T>();
    for (const row of rows) {
        byRef.set(row.name, row);
        if (row.id) {
            byRef.set(row.id, row);
            byRef.set(row.id.slice(0, SHORT_ID), row);
        }
    }
    const parentOf = (row: T): T | null => {
        const ref = parentRef(row);
        return ref === null ? null : (byRef.get(ref) ?? null);
    };
    /** The container at the top of a chain, stopping if it loops back. */
    const rootOf = (row: T): T => {
        const seen = new Set<T>([row]);
        let current = row;
        for (let next = parentOf(current); next && !seen.has(next); next = parentOf(current)) {
            seen.add(next);
            current = next;
        }
        return current;
    };
    const roots = rows.map((row) => [row, rootOf(row)] as const);
    const helpers = new Map<T, T[]>();
    for (const [row, root] of roots) {
        if (row === root) continue;
        const held = helpers.get(root);
        if (held) held.push(row);
        else helpers.set(root, [row]);
    }
    return roots
        .filter(([row, root]) => row === root)
        .map(([main]) => ({
            main,
            helpers: helpers.get(main) ?? [],
            orphan: parentRef(main) !== null && parentOf(main) === null ? helperKind(main) : null
        }));
}

/** The first of a service's containers that is not running, its main one before
 *  its helpers, or null while all of them are. */
export function downPart<T extends GroupableContainer & { readonly state: string }>(
    group: ContainerGroup<T>
): T | null {
    return [group.main, ...group.helpers].find((part) => part.state !== "running") ?? null;
}

/** Readings added up, or null while none of them has arrived. */
export function sumReadings(values: readonly (number | null)[]): number | null {
    if (values.every((value) => value === null)) return null;
    return Math.round(values.reduce<number>((sum, value) => sum + (value ?? 0), 0) * 100) / 100;
}

/** Whether a container only holds a network open for the tunnels inside it. */
export function isNetworkHolder<T extends GroupableContainer>(group: ContainerGroup<T>): boolean {
    return (
        group.main.image.startsWith("busybox") &&
        group.helpers.length > 0 &&
        group.helpers.every((helper) => helperKind(helper) === "tunnel")
    );
}
