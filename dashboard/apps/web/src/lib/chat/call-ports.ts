/**
 * The ports a call's media arrives on.
 *
 * Signalling goes through the edge on 443 with everything else, so nothing about
 * setting a call up needs a port. The audio does not: it is not HTTP, no proxy
 * can carry it, and it arrives on the ports the media server listens on.
 *
 * Pure, and deliberately: the card that draws this runs in the browser, and the
 * half that opens sockets to find out whether these are reachable is
 * `call-reach.ts`. Same split as the game ports, for the same reason.
 */

import type { RouterForwardRule } from "@/lib/router-guide";

/** One port a call needs. */
export interface CallPort {
    readonly port: number;
    readonly protocol: "tcp" | "udp";
    readonly label: string;
    /** Whether anything can be learned by knocking on it from outside. The media
     *  mux answers nothing it cannot attribute to a call already being set up,
     *  so silence there says nothing whatsoever. */
    readonly probeable: boolean;
}

/**
 * What the media server listens on.
 *
 * Two ports rather than the ten-thousand-port range the defaults use, which is
 * the whole reason this is a short list somebody can act on. UDP carries the
 * call; TCP is the way in for a network that will not pass UDP at all, and the
 * browser dials out to it, so it needs no help from the caller's own router.
 *
 * These are the numbers in `docker-compose.yml`. Written once here and read by
 * everything that talks about them.
 */
export const CALL_PORTS: readonly CallPort[] = [
    // i18n-ignore the ports card says it by protocol
    { port: 7882, protocol: "udp", label: "Call media", probeable: false },
    // i18n-ignore the ports card says it by protocol
    { port: 7881, protocol: "tcp", label: "Call media over TCP", probeable: true }
];

/** The rules to create in a router, in the shape the forwarding steps take. */
export const CALL_FORWARD_RULES: readonly RouterForwardRule[] = CALL_PORTS.map((entry) => ({
    name: `polaris-calls-${entry.protocol}`,
    protocol: entry.protocol.toUpperCase(),
    port: entry.port
}));

/** The one port that can be knocked on. Read off the list rather than written
 *  twice, so changing the list changes what is probed. */
export const CALL_TCP_PORT = CALL_PORTS.find((entry) => entry.protocol === "tcp")?.port ?? 7881;

export interface CallPortsReading {
    readonly ports: readonly CallPort[];
    /** Whether the media server is answering at all. Nothing is knocked on while
     *  it is not: a closed port behind a stopped server measures the server. */
    readonly running: boolean;
    /** Whether calls run through the server this stack starts. A server somebody
     *  else runs has its own address and its own router, and none of the advice
     *  here is about it. */
    readonly shipped: boolean;
    /** Whether a packet has been seen arriving from outside on the TCP port. */
    readonly confirmed: boolean;
    readonly confirmedAt: string | null;
    /** This machine's address on the network, for the forwarding rules. */
    readonly lanIp: string | null;
    /** Why nothing could be knocked on, when nothing could. Null when a probe
     *  ran - which still proves nothing on silence, only on an answer. */
    readonly cannotProbe: string | null;
    /**
     * The address callers are sent to, and whether it is still this network's.
     *
     * The other way calls die, and the one that looks exactly like a router
     * nobody configured: the media server asks for this line's public address
     * once, as it starts, and hands that answer out until it restarts. A line
     * whose address is not permanent therefore starts sending everybody's sound
     * to an address that belongs to somebody else, while every port on this card
     * stays green - because the ports ARE forwarded and always were.
     */
    readonly publicIp: string | null;
    /** When the call server last asked, which is when it last started. */
    readonly askedAt: string | null;
    /** Whether what it is handing out predates the last change of address. */
    readonly addressStale: boolean;
    /** Whether callers reach the media through the relay, which `publicIp` is
     *  then the address of: its firewall decides, and no router here plays a part. */
    readonly relayed: boolean;
    /** Whether the call port answered from outside but the address led to a
     *  machine that could not sign as this Polaris: the forward points elsewhere. */
    readonly otherMachine: boolean;
}
