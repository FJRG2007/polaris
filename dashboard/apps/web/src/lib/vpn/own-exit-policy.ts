/**
 * When a session's traffic comes out of one of this instance's own VPN nodes:
 * the judgment calls, pure, so each one can be stated and tested on its own. The
 * lookups that feed them live in `./own-exit`.
 *
 * The signal is the server's alone. A request counts as "on the account's own
 * VPN" only when the address it arrives from is a node's own address AND this
 * same account holds a tunnel on that node that is live right now (its device
 * handshook, or one of our apps asked to connect it, within the window), or a
 * browser login for that node's proxy that has not expired. A client saying it
 * is on a VPN, a header, a user-agent - none of it is read.
 *
 * A Tor node counts too: its web traffic to this Polaris (and only that) leaves
 * from the node's own address rather than through Tor, so Polaris sees the node.
 *
 * What it does not cover, on purpose:
 * - A Tor exit: everything else on a Tor node leaves from an exit any Tor user
 *   shares, so nothing ties that address to the node or the account.
 * - Somebody else holding this account's session cookie on the same node while
 *   the owner's tunnel there is live. The node's exit is shared by everyone on
 *   it, so the address cannot tell them apart; that person must be a user of
 *   this instance granted that node, and the client binding (browser and
 *   system) still applies to them. The window keeps it to minutes after the
 *   owner's tunnel goes quiet.
 */

/** The node exits whose own address can be this Polaris's view of the account:
 *  all of them, a Tor node's for its traffic to this Polaris alone. */
export const OWN_EXITS: string[] = ["direct", "tor"];

/** How long after the last handshake or connect a tunnel still counts as live.
 *  Our apps keep the tunnel alive every 25 s, so the device handshakes every two
 *  minutes while it is up; the pass that reads handshakes runs every five. */
export const TUNNEL_LIVE_MS = 15 * 60_000;
/** A browser login for a node's proxy lasts an hour (`browser-proxy-login`). */
export const PROXY_LOGIN_LIVE_MS = 65 * 60_000;

/** An address as compared: lowercased, an IPv4-mapped IPv6 address read as the
 *  IPv4 it carries. */
export function normalizeAddress(address: string): string {
    const lower = address.trim().toLowerCase();
    return lower.startsWith("::ffff:") && lower.includes(".") ? lower.slice(7) : lower;
}

/** Whether the request's address is one a node's endpoint resolves to. Exact:
 *  a neighbor on the same network is not the node. */
export function exitMatches(ip: string, addresses: readonly string[]): boolean {
    const seen = normalizeAddress(ip);
    return seen.length > 0 && addresses.some((address) => normalizeAddress(address) === seen);
}

/** Whether a tunnel is live: its device handshook, or one of our apps asked to
 *  connect it, within the window. Neither ever happened is not live. */
export function tunnelLive(
    peer: { readonly lastHandshake: Date | null; readonly connectedAt: Date | null },
    now: number
): boolean {
    const latest = Math.max(peer.lastHandshake?.getTime() ?? 0, peer.connectedAt?.getTime() ?? 0);
    return latest > 0 && latest <= now + 60_000 && now - latest <= TUNNEL_LIVE_MS;
}

/** Whether a proxy login handed out at `loginAt` is still good. */
export function proxyLoginLive(loginAt: Date | null, now: number): boolean {
    if (!loginAt) return false;
    const at = loginAt.getTime();
    return at <= now + 60_000 && now - at <= PROXY_LOGIN_LIVE_MS;
}

/** What the session guard does with the address it sees, given what it knew. */
export interface AddressStep {
    /** Whether the account's rules have to be judged again for this address. */
    readonly judge: boolean;
    /** Whether a move away from the pinned address is excused. */
    readonly pinExcused: boolean;
    /** What the session records: `ip` is the address outside the tunnel the pin
     *  is held to, `vpnExitIp` the own-VPN exit it is on, if any. */
    readonly next: { readonly ip: string | null; readonly vpnExitIp: string | null };
    /** Whether `next` differs from what is stored. */
    readonly changed: boolean;
}

/**
 * The address step for a session already known.
 *
 * On the account's own VPN the session keeps the address it had outside: the pin
 * stays held to it, so turning the tunnel off is no move at all, and somebody
 * else using the cookie from a third place is still a move. The rules are judged
 * once per exit, and again on the periodic pass.
 *
 * A session that has only ever been seen on its own VPN (opened there) has no
 * outside address yet; the first one it turns up from becomes it, judged by the
 * rules like any new address. That is the one point where a stolen cookie used
 * first from elsewhere would be taken as the outside address, and the owner,
 * coming back from the VPN, is the one asked to sign in again - one side of the
 * pair still gets out, and the rules still judged the stranger's address.
 */
export function addressStep(input: {
    readonly recorded: string | null;
    readonly onExit: string | null;
    readonly ip: string | null;
    readonly ownExit: boolean;
}): AddressStep {
    const { recorded, onExit, ip, ownExit } = input;
    const anchoredOnExit = recorded !== null && onExit !== null && recorded === onExit;
    let next: AddressStep["next"];
    let judge: boolean;
    let pinExcused: boolean;
    // A node on the same line as the session (a home server) shares its address:
    // turning up from the address already recorded is not a move to the VPN.
    if (ownExit && ip !== null && (ip !== recorded || anchoredOnExit)) {
        next = anchoredOnExit || recorded === null ? { ip, vpnExitIp: ip } : { ip: recorded, vpnExitIp: ip };
        judge = onExit !== ip;
        pinExcused = true;
    } else if (anchoredOnExit) {
        next = { ip, vpnExitIp: null };
        judge = recorded !== ip;
        pinExcused = true;
    } else {
        next = { ip, vpnExitIp: null };
        judge = recorded !== ip;
        pinExcused = false;
    }
    return { judge, pinExcused, next, changed: next.ip !== recorded || next.vpnExitIp !== onExit };
}
