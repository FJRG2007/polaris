/**
 * What the dashboard connects to outside this network, noted where every such
 * connection begins: the lookup of its name (see `offline/outbound-lookup.ts`).
 * And the names an administrator cut off, refused there.
 *
 * No database here. This runs inside every lookup the process makes, the
 * database's own included, so it only notes in memory; `service.ts` writes the
 * names down and loads the names cut off. An address given as a number is never
 * looked up, so it is neither noted nor refused.
 *
 * State lives on `globalThis`, because Next bundles the instrumentation hook and
 * the routes separately.
 */

/** Names held between two writes. Past it a new one waits for the next pass. */
const HELD_LIMIT = 5_000;

interface Gate {
    /** Each name, and when it was last asked for. */
    seen: Map<string, number>;
    blocked: ReadonlySet<string>;
}

const GATE = Symbol.for("polaris.outbound.gate");

function gate(): Gate {
    const holder = globalThis as { [GATE]?: Gate };
    return (holder[GATE] ??= { seen: new Map(), blocked: new Set() });
}

/** The one spelling a name is noted and refused under. */
export function outboundName(hostname: string): string {
    return hostname.trim().toLowerCase().replace(/\.$/, "");
}

/** Whether an outside name may be reached. It is noted when it may. */
export function admitOutbound(hostname: string, now = Date.now()): boolean {
    const { seen, blocked } = gate();
    const name = outboundName(hostname);
    if (blocked.has(name)) return false;
    if (seen.has(name) || seen.size < HELD_LIMIT) seen.set(name, now);
    return true;
}

export function isCutOff(hostname: string): boolean {
    return gate().blocked.has(outboundName(hostname));
}

/** Refuse these names from now on, and no others. */
export function cutOff(names: Iterable<string>): void {
    gate().blocked = new Set([...names].map(outboundName));
}

/** The names since the last time this was asked, which start again. */
export function takeSeen(): Map<string, number> {
    const held = gate();
    const seen = held.seen;
    held.seen = new Map();
    return seen;
}

/** Put back names that could not be written. */
export function returnSeen(names: ReadonlyMap<string, number>): void {
    const { seen } = gate();
    for (const [name, last] of names)
        if (!seen.has(name) && seen.size < HELD_LIMIT) seen.set(name, last);
}

/** What a caller is told for a name that was cut off. */
export function cutOffError(hostname: string): NodeJS.ErrnoException {
    const error: NodeJS.ErrnoException = new Error(
        `${hostname} was cut off in Management, Outbound connections`
    );
    error.code = "ECONNREFUSED";
    error.syscall = "getaddrinfo";
    return error;
}
