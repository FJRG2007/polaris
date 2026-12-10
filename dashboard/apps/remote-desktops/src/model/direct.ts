/**
 * "Direct from this computer": when the Polaris server cannot reach a desktop
 * but the person's own computer can (their Tailscale, their office LAN), the
 * Polaris desktop app dials it from here through a loopback gateway, and the
 * session runs the same IronRDP / noVNC client against that address instead.
 *
 * The app puts `remoteDesktop` on `window.polarisDesktop`; a browser without
 * the app has none, and the screen says the app is what opens this. The route
 * that worked is remembered per computer, in this browser only, so the next
 * open goes straight to it.
 */

export type Route = "server" | "local";

export interface DirectTarget {
    readonly protocol: "rdp" | "vnc";
    readonly host: string;
    readonly port: number;
}

export type DirectProbe =
    | { readonly reachable: true; readonly ms: number }
    | { readonly reachable: false; readonly reason: string };
export type DirectOpen =
    | { readonly ok: true; readonly url: string; readonly token: string }
    | { readonly ok: false; readonly error: string };

/** What the desktop app exposes; matches `remoteDesktop` in the web app's desktop bridge. */
export interface DirectBridge {
    probe(target: DirectTarget): Promise<DirectProbe>;
    open(target: DirectTarget): Promise<DirectOpen>;
}

export function routeKey(computerId: string): string {
    return `polaris.remoteDesktops.route.${computerId}`;
}

export function readRoute(
    computerId: string,
    storage: Pick<Storage, "getItem"> | null = safeStorage()
): Route {
    try {
        return storage?.getItem(routeKey(computerId)) === "local" ? "local" : "server";
    } catch {
        return "server";
    }
}

export function saveRoute(
    computerId: string,
    route: Route,
    storage: Pick<Storage, "setItem" | "removeItem"> | null = safeStorage()
): void {
    try {
        if (route === "local") storage?.setItem(routeKey(computerId), "local");
        else storage?.removeItem(routeKey(computerId));
    } catch {
        // Private mode or a full quota: the route is simply not remembered.
    }
}

function safeStorage(): Storage | null {
    try {
        return typeof window === "undefined" ? null : window.localStorage;
    } catch {
        return null;
    }
}

/** The desktop app's remote desktop bridge, or null in a plain browser or an app too old to have it. */
export function directBridge(
    scope: { polarisDesktop?: { remoteDesktop?: unknown } } | undefined = globalThis as never
): DirectBridge | null {
    const bridge = scope?.polarisDesktop?.remoteDesktop as Partial<DirectBridge> | undefined;
    return bridge && typeof bridge.probe === "function" && typeof bridge.open === "function"
        ? (bridge as DirectBridge)
        : null;
}

/** The computer to dial from `host:port` (an IPv6 address may be bracketed), or null when it names none. */
export function directTarget(protocol: string, destination: string): DirectTarget | null {
    if (protocol !== "rdp" && protocol !== "vnc") return null;
    const at = destination.lastIndexOf(":");
    if (at <= 0) return null;
    const host = destination.slice(0, at).replace(/^\[(.*)\]$/, "$1");
    const port = Number(destination.slice(at + 1));
    if (!host || !Number.isInteger(port) || port < 1 || port > 65535) return null;
    return { protocol, host, port };
}

/** A server route that ended as out of reach is worth one try from here, when the app is there. */
export function shouldTryDirect(input: {
    failure: string | null;
    hasBridge: boolean;
    local: boolean;
}): boolean {
    return (
        (input.failure === "unreachable" ||
            input.failure === "closed" ||
            input.failure === "notFound") &&
        input.hasBridge &&
        !input.local
    );
}

/** Whether this computer reaches the target, asked of the app; false on any failure. */
export async function reachableDirect(
    bridge: DirectBridge,
    target: DirectTarget
): Promise<boolean> {
    try {
        return (await bridge.probe(target)).reachable === true;
    } catch {
        return false;
    }
}

/** The loopback address and ticket for the target, or null when the app could not open it. */
export async function openDirect(
    bridge: DirectBridge,
    target: DirectTarget
): Promise<{ url: string; token: string } | null> {
    try {
        const answer = await bridge.open(target);
        return answer.ok && /^ws:\/\/127\.0\.0\.1:\d+\/(rdp|vnc)$/.test(answer.url) && answer.token
            ? { url: answer.url, token: answer.token }
            : null;
    } catch {
        return null;
    }
}
