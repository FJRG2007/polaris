/**
 * Whether a call can reach this machine from outside.
 *
 * Inside the house it already can: a browser on this network sends media to the
 * machine's own address and nothing is in the way. From outside, the router has
 * to forward the call ports, and until it does a call between somebody at home
 * and somebody on mobile data connects, shows both names and carries no sound.
 * That is the failure this exists to make visible - it is invisible from inside
 * the call, and there is nowhere else in Polaris a router question is answered.
 *
 * Positive evidence only, the same way `reach.ts` treats a game port: a
 * connection that completes went out to the public address and came back in
 * through the router, which is the forward working. Silence means nothing, since
 * plenty of routers will not loop their own address back inward.
 *
 * Server-only.
 */

import { getHostLanIp } from "@/lib/host-address";
import { getSetting, setSetting } from "@/lib/setting-store";
import { answering, callServer } from "@/lib/chat/call-server";
import { probeTcpPort, publicProbeHost } from "@/lib/net/port-probe";
import { CALL_PORTS, CALL_TCP_PORT, type CallPortsReading } from "@/lib/chat/call-ports";
import { callAddressFacts } from "@/lib/chat/call-address-watch";
import { addressOwner } from "@/lib/net/address-owner";

/** Where the proof is kept once there is any. A setting rather than a row: it is
 *  one fact about this deployment, and it outlives every call it was learned in. */
const REACHED_AT = "chat.calls.portsReachableAt";

/** How long a probe's answer stands before the port is worth knocking on again.
 *  A forward is created once and then left alone, and every open panel polls, so
 *  one attempt covers them all. */
const PROBE_EVERY_MS = 30_000;

/** When the last knock went out, per process. A rate limit, not a record. */
let probedAt = 0;
/** What the last knock found at the address, held with the rate limit so the
 *  polls between two knocks keep saying it. */
let otherSeen = false;

/** Forget the rate limit. For a test that is a different deployment every case;
 *  nothing in the app calls it. */
export function forgetProbe(): void {
    probedAt = 0;
    otherSeen = false;
}

/**
 * The call ports as they stand, knocking on the one that can answer when asked.
 *
 * `probe` is off for a render and on for a poll: knocking on a closed port waits
 * out a timeout, and a page must not wait on it to paint.
 */
export async function readCallPorts(probe = false): Promise<CallPortsReading> {
    const [endpoint, lanIp, reachedAt, address] = await Promise.all([
        callServer(),
        getHostLanIp().catch(() => null),
        getSetting(REACHED_AT),
        // Read, never repaired. A page that restarted a container by being
        // opened is a page nobody can open to look at.
        callAddressFacts().catch(() => ({
            current: null,
            startedAt: null,
            stale: false,
            relayed: false
        }))
    ]);

    const base = {
        ports: CALL_PORTS,
        // Whether it answers, not whether it is configured. A stopped container
        // is configured, and reading it as running is what turned "the media
        // server is down" into a router this card sent somebody to go and fix.
        // The answer is cached for a few seconds and every screen with a call on
        // it asks the same question, so this costs a render nothing.
        running: endpoint !== null && (await answering(endpoint)),
        shipped: endpoint?.shipped ?? false,
        lanIp,
        confirmedAt: reachedAt || null,
        confirmed: Boolean(reachedAt),
        publicIp: address.current,
        askedAt: address.startedAt,
        addressStale: address.stale,
        relayed: address.relayed,
        otherMachine: otherSeen
    };

    // Nothing here is about a server somebody else runs, and nothing can be
    // proven about one that is not up.
    if (!base.shipped || !base.running || base.confirmed || !probe) {
        return { ...base, cannotProbe: null };
    }

    // Callers arrive at the relay while it carries the media, so that is the door
    // to knock on, not this line's own address.
    const host = address.relayed ? address.current : await publicProbeHost();
    if (!host) {
        return {
            ...base,
            cannotProbe:
                "This connection has no public address of its own, so the ports cannot be checked from here. Calls from outside need one."
        };
    }
    if (Date.now() - probedAt < PROBE_EVERY_MS) return { ...base, cannotProbe: null };
    probedAt = Date.now();

    if (!(await probeTcpPort(host, CALL_TCP_PORT))) {
        otherSeen = false;
        return { ...base, otherMachine: false, cannotProbe: null };
    }
    // An answer proves a forward, not where it leads: behind a router shared with
    // another Polaris it can land on that one. The same address is asked to sign
    // as this instance; when it cannot be asked at all, the answer stands as before.
    otherSeen = (await addressOwner(host)) === "other";
    if (otherSeen) return { ...base, otherMachine: true, cannotProbe: null };

    const at = new Date().toISOString();
    await setSetting(REACHED_AT, at);
    return { ...base, confirmed: true, confirmedAt: at, cannotProbe: null };
}
