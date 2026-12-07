/**
 * Whether this Polaris reaches a computer, and when it does not, why - in the
 * terms the screen can say and act on. The dial itself happens on the server
 * (and in the desktop gateway, which reports the same codes); this module only
 * reads what came back. Client-safe and pure, so the list, the session screen
 * and the tests read one table.
 *
 * Mesh VPNs (Tailscale, Headscale, NetBird) hand out addresses from the shared
 * address space 100.64.0.0/10 and Tailscale's fd7a:115c:a1e0::/48, and name
 * machines under `*.ts.net`. A timeout to one of those is not "switched off":
 * the computer is on a private network this server is not part of.
 */

/** Why a computer was not reached, as stored and as the gateway reports it. */
export const REACH_PROBLEMS = [
    "privateNetwork",
    "noAnswer",
    "refused",
    "unresolved",
    "jumpUnreachable",
    "jumpLogin",
    "jumpIdentity",
    "jumpForward",
    "connectorDown",
    "networkOff"
] as const;
export type ReachProblem = (typeof REACH_PROBLEMS)[number];

export type ReachState = "reachable" | ReachProblem;

/** Why a session ended without a desktop, as the connection log keeps it. */
export const SESSION_REASONS = [...REACH_PROBLEMS, "tls", "credentials", "expired", "lost", "abandoned"] as const;
export type SessionReason = (typeof SESSION_REASONS)[number];

export function isReachState(value: unknown): value is ReachState {
    return value === "reachable" || (REACH_PROBLEMS as readonly unknown[]).includes(value);
}

export function isSessionReason(value: unknown): value is SessionReason {
    return (SESSION_REASONS as readonly unknown[]).includes(value);
}

function ipv4(value: string): number[] | null {
    const parts = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(value);
    if (!parts) return null;
    const octets = parts.slice(1).map(Number);
    return octets.every((octet) => octet <= 255) ? octets : null;
}

const MESH_SUFFIXES = [".ts.net", ".netbird.cloud", ".netbird.selfhosted", ".zt"];

/** Whether an address or name belongs to a mesh VPN rather than a plain network. Pure. */
export function meshAddress(host: string): boolean {
    const value = host.toLowerCase().replace(/^\[|\]$/g, "");
    const v4 = ipv4(value);
    // 100.64.0.0/10: the second octet 64 to 127.
    if (v4) return v4[0] === 100 && v4[1]! >= 64 && v4[1]! <= 127;
    if (value.includes(":")) return /^fd7a:115c:a1e0:/.test(value);
    return MESH_SUFFIXES.some((suffix) => value.endsWith(suffix));
}

/** Whether an address is in a private LAN range (RFC 1918, or an IPv6 unique local one). Pure. */
export function lanAddress(host: string): boolean {
    const value = host.toLowerCase().replace(/^\[|\]$/g, "");
    const v4 = ipv4(value);
    if (v4) return v4[0] === 10 || (v4[0] === 172 && v4[1]! >= 16 && v4[1]! <= 31) || (v4[0] === 192 && v4[1] === 168);
    return /^f[cd][0-9a-f]{2}:/.test(value) && !meshAddress(value);
}

/**
 * What a dial ended with. `stage` says where: `jump` the network path's own
 * server (an SSH jump host) did not let us in, `forward` it let us in and could
 * not open the computer's port, `connector` a tailnet path's connector is not
 * running, `target` the computer itself, dialed directly.
 */
export interface DialResult {
    readonly host: string;
    readonly stage: "target" | "jump" | "forward" | "connector";
    /** A Node socket code (ECONNREFUSED...), `ok`, or for `jump` the SSH failure kind. */
    readonly code: string;
}

const NO_ANSWER = new Set(["ETIMEDOUT", "EHOSTUNREACH", "ENETUNREACH", "EHOSTDOWN", "ENETDOWN", "ECONNRESET", "EPIPE"]);
const NOT_FOUND = new Set(["ENOTFOUND", "EAI_AGAIN", "EAI_NONAME", "EAI_FAIL"]);

/** One dial's verdict. Pure, and the one table every screen and the gateway agree on. */
export function classifyDial(result: DialResult): ReachState {
    if (result.code === "ok") return "reachable";
    if (result.stage === "connector") return "connectorDown";
    if (result.stage === "jump") {
        if (result.code === "login") return "jumpLogin";
        if (result.code === "identity") return "jumpIdentity";
        return "jumpUnreachable";
    }
    if (result.stage === "forward") {
        // RFC 4254 channel-open failure 1: the jump host does not allow forwarding.
        if (result.code === "prohibited") return "jumpForward";
        if (result.code === "ECONNREFUSED" || result.code === "refused") return "refused";
        return "noAnswer";
    }
    if (result.code === "ECONNREFUSED") return "refused";
    if (NOT_FOUND.has(result.code)) return meshAddress(result.host) ? "privateNetwork" : "unresolved";
    if (NO_ANSWER.has(result.code)) return meshAddress(result.host) ? "privateNetwork" : "noAnswer";
    return "noAnswer";
}

/** What the screen offers next to a problem: the button that fixes it. */
export type ReachFix = "choosePath" | "editComputer" | "editPath" | "none";

export function reachFix(state: ReachState | null): ReachFix {
    switch (state) {
        case "privateNetwork":
        case "noAnswer":
        case "unresolved":
            return "choosePath";
        case "refused":
            return "editComputer";
        case "jumpUnreachable":
        case "jumpLogin":
        case "jumpIdentity":
        case "jumpForward":
        case "connectorDown":
        case "networkOff":
            return "editPath";
        default:
            return "none";
    }
}

