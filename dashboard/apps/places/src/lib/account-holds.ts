/**
 * Accounts whose maker said to wait, with when it takes a sign-in again (epoch
 * ms). Written by a read that was refused, followed by the coordinator
 * (`device-watch`), and dropped by the next read that works.
 *
 * Server-only.
 */

const HOLDS = Symbol.for("polaris.places.devices.holds");

export function accountHolds(): Map<string, number> {
    const holder = globalThis as unknown as Record<symbol, Map<string, number> | undefined>;
    return (holder[HOLDS] ??= new Map());
}
