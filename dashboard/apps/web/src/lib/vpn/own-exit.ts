/**
 * Whether a request comes out of one of this instance's own VPN nodes on a
 * tunnel or proxy login this same account holds right now. The rules for what
 * counts are in `./own-exit-policy`; this does the lookups.
 *
 * Asked by the session guard only when a session's address changed (and on its
 * periodic re-check), so it costs nothing on an ordinary request. Answers are
 * kept a minute per account and address, endpoint lookups five minutes per node.
 *
 * Server-only.
 */

import { isIP } from "node:net";
import { prisma } from "@polaris/db";
import { lookup } from "node:dns/promises";
import * as policy from "@/lib/vpn/own-exit-policy";

const ANSWER_TTL_MS = 60_000;
const ENDPOINT_TTL_MS = 5 * 60_000;
/** Bounded, so a flood of addresses cannot grow these without end. */
const MOST_KEPT = 5_000;

const answers = new Map<string, { at: number; own: boolean }>();
const endpoints = new Map<string, { at: number; addresses: string[] }>();

function keep<T>(map: Map<string, T>, key: string, value: T): void {
    if (map.size >= MOST_KEPT) map.delete(map.keys().next().value as string);
    map.set(key, value);
}

/** Every address a node's endpoint names. A name that does not resolve is none. */
async function addressesOf(endpoint: string, now: number): Promise<string[]> {
    if (isIP(endpoint)) return [endpoint];
    const cached = endpoints.get(endpoint);
    if (cached && now - cached.at < ENDPOINT_TTL_MS) return cached.addresses;
    const addresses = await lookup(endpoint, { all: true })
        .then((found) => found.map((entry) => entry.address))
        .catch(() => [] as string[]);
    keep(endpoints, endpoint, { at: now, addresses });
    return addresses;
}

/** The nodes whose own address this is. A direct node's traffic leaves from there;
 *  a Tor node's leaves from there only for this Polaris itself (`polarisBypass`),
 *  everything else from a Tor exit, which is never a node's address. */
async function nodesExitingAt(ip: string, now: number): Promise<string[]> {
    const nodes = await prisma.vpnNode.findMany({
        where: { exit: { in: policy.OWN_EXITS }, publicKey: { not: null } },
        select: { id: true, endpoint: true }
    });
    const matched: string[] = [];
    for (const node of nodes) {
        if (policy.exitMatches(ip, await addressesOf(node.endpoint, now))) matched.push(node.id);
    }
    return matched;
}

/** Whether the account holds a live tunnel or proxy login on one of these nodes,
 *  and may still use it: the VPN's own limits (suspended, expired, over the data
 *  cap, node no longer allowed) end the exception with the access. */
async function liveOn(userId: string, nodeIds: readonly string[], now: number): Promise<boolean> {
    const [peers, logins] = await Promise.all([
        prisma.vpnPeer.findMany({
            where: { userId, nodeId: { in: [...nodeIds] } },
            select: { nodeId: true, lastHandshake: true, connectedAt: true }
        }),
        prisma.vpnProxyUsage.findMany({
            where: { userId, nodeId: { in: [...nodeIds] } },
            select: { nodeId: true, loginAt: true }
        })
    ]);
    const live = new Set([
        ...peers.filter((peer) => policy.tunnelLive(peer, now)).map((peer) => peer.nodeId),
        ...logins.filter((login) => policy.proxyLoginLive(login.loginAt, now)).map((login) => login.nodeId)
    ]);
    if (live.size === 0) return false;
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, isAdmin: true } });
    if (!user) return false;
    // Loaded only on this rare path: the service brings the whole VPN with it.
    const [service, wg] = await Promise.all([import("@/lib/vpn/wireguard-service"), import("@/lib/vpn/wireguard")]);
    const access = await service.accessOf(user);
    if (!access || wg.accessStanding(access, new Date(now)) !== "active") return false;
    return [...live].some((nodeId) => wg.mayUseNode(access, nodeId));
}

/**
 * Whether this request's address is the exit of one of this instance's own VPN
 * nodes on which this account holds a live tunnel or proxy login. False on any
 * failure and for no address: an unanswered question never widens access.
 */
export async function onOwnVpn(userId: string, ip: string | null | undefined, now = Date.now()): Promise<boolean> {
    if (!ip) return false;
    const key = `${userId}\u0000${policy.normalizeAddress(ip)}`;
    const cached = answers.get(key);
    if (cached && now - cached.at < ANSWER_TTL_MS) return cached.own;
    let own = false;
    try {
        const nodes = await nodesExitingAt(ip, now);
        own = nodes.length > 0 && (await liveOn(userId, nodes, now));
    } catch (error) {
        console.error("polaris: could not tell whether a request is on Polaris's own VPN:", error);
        return false;
    }
    keep(answers, key, { at: now, own });
    return own;
}

/** Forget every kept answer. For tests, and for a node or access change that
 *  must take effect before the minute is up. */
export function forgetOwnVpnAnswers(): void {
    answers.clear();
    endpoints.clear();
}
