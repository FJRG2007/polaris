/**
 * The check from outside, the pure half: what an enrolled cloud server is asked
 * to run, how its answer is read, and how it combines with the check from inside.
 *
 * A cloud server sees the house the way a visitor does, so its answer beats
 * anything this machine can learn about itself: a router that does not loop back,
 * or a backup line behind carrier NAT, looks fine from inside and is plainly shut
 * from outside. Without one, or when it cannot be asked, the inside check stands.
 *
 * Run the way every other check on an enrolled machine is run (`server-probe.ts`):
 * one `sh -s` over the pooled SSH connection, the script on stdin.
 */

import { isIP } from "node:net";
import { quoteArg } from "@polaris/deploy";
import type { Verdict } from "./decision";

/** The marker the answer line starts with, so a login banner is never read. */
const MARKER = "POLARIS_OUTSIDE";
const CONNECT_SECONDS = 5;

/**
 * The script: open a TCP connection to the address and say how it went, with
 * curl where the server has it (it also times the connection), else nc, else
 * bash's /dev/tcp. For an IPv6 address it first makes sure the server has an
 * IPv6 default route, so its own missing IPv6 is never read as the house's. The
 * address is an IP literal, checked, so it cannot carry anything else into the
 * shell.
 */
export function outsideScript(address: string, port = 443): string {
    const url = `https://${isIP(address) === 6 ? `[${address}]` : address}:${port}/`;
    return [
        ...opening(address, port),
        "if command -v curl >/dev/null 2>&1; then",
        `  out=$(curl -sk -o /dev/null --connect-timeout ${CONNECT_SECONDS} --max-time ${CONNECT_SECONDS * 2} -w '%{time_connect}' '${url}' 2>/dev/null)`,
        `  echo "${MARKER} curl $? $out"`,
        ...withoutCurl()
    ].join("\n");
}

/** What both scripts start with: the address, held to being one, and its route. */
function opening(address: string, port: number): string[] {
    if (isIP(address) === 0) throw new Error("The address to check is not an IP address");
    if (!Number.isInteger(port) || port < 1 || port > 65535)
        throw new Error("The port to check is not a port");
    return [
        `addr='${address}'`,
        `port=${port}`,
        // A server with no IPv6 route of its own reaches no IPv6 address at all,
        // which says nothing about the house: answered as "cannot tell".
        ...(isIP(address) === 6
            ? [
                  'if [ -r /proc/net/ipv6_route ] && ! awk \'$1 ~ /^0+$/ && $2 == "00" && $10 != "lo" { found = 1 } END { exit !found }\' /proc/net/ipv6_route; then',
                  `  echo "${MARKER} no-ipv6"`,
                  "  exit 0",
                  "fi"
              ]
            : [])
    ];
}

/** Opening the connection where the server has no curl. */
function withoutCurl(): string[] {
    return [
        "elif command -v nc >/dev/null 2>&1; then",
        `  nc -z -w ${CONNECT_SECONDS} "$addr" "$port" >/dev/null 2>&1`,
        `  echo "${MARKER} nc $?"`,
        "elif command -v bash >/dev/null 2>&1 && command -v timeout >/dev/null 2>&1; then",
        `  timeout ${CONNECT_SECONDS} bash -c 'exec 3<>"/dev/tcp/$0/$1"' "$addr" "$port" >/dev/null 2>&1`,
        `  echo "${MARKER} bash $?"`,
        "else",
        `  echo "${MARKER} none"`,
        "fi",
        ""
    ];
}

/**
 * The script for a web address: ask for it at `address`, whatever the server's own
 * DNS says of the name, and say the status it answered with. The certificate is
 * not judged, since a server with an old list of authorities would refuse a good
 * one; nor is the server's proxy or curl configuration used. Without curl it only
 * opens the connection.
 */
export function outsideWebScript(address: string, href: string, timeoutMs: number): string {
    const url = new URL(href);
    if (url.protocol !== "https:" && url.protocol !== "http:")
        throw new Error("The address to check is not a web address");
    const port = Number(url.port) || (url.protocol === "https:" ? 443 : 80);
    const at = isIP(address) === 6 ? `[${address}]` : address;
    const seconds = Math.max(1, Math.ceil(timeoutMs / 1000));
    // Sent as the name in the address, dialed at the address that was vetted.
    const named = isIP(url.hostname.replace(/^\[|\]$/g, "")) === 0;
    return [
        ...opening(address, port),
        "if command -v curl >/dev/null 2>&1; then",
        `  out=$(curl -q -gsk --noproxy '*' -o /dev/null --connect-timeout ${seconds} --max-time ${seconds} -A 'Polaris-StatusCheck/1' ${named ? `--resolve ${quoteArg(`${url.hostname}:${port}:${at}`)} ` : ""}-w '%{http_code} %{time_starttransfer}' ${quoteArg(url.href)} 2>/dev/null)`,
        `  echo "${MARKER} web $? $out"`,
        ...withoutCurl()
    ].join("\n");
}

export interface OutsideWebAnswer extends OutsideAnswer {
    /** What the address answered with; null when it did not, or curl was missing. */
    readonly status: number | null;
}

/** Read what the web script said. Null when it says nothing usable. */
export function readOutsideWeb(output: string): OutsideWebAnswer | null {
    const web = new RegExp(`^${MARKER} web (\\d+) (\\d{3}) ([\\d.]+)\\s*$`, "m").exec(output);
    if (!web) {
        const opened = readOutside(output);
        return opened && { ...opened, status: null };
    }
    const status = Number(web[2]);
    if (status > 0)
        return { verdict: "up", ms: Math.round(Number(web[3]) * 1000), status };
    // Names curl could not use, options it does not know: not the address's fault.
    return CURL_NOT_ASKED.has(Number(web[1])) ? null : { verdict: "down", ms: null, status: null };
}

/** curl's codes for a request it never tried. */
const CURL_NOT_ASKED = new Set([1, 2, 3, 4, 5]);

export interface OutsideAnswer {
    readonly verdict: "up" | "down";
    /** Milliseconds to open the connection, when the tool timed it. */
    readonly ms: number | null;
}

/** curl's codes for "never connected": could not connect, and timed out. */
const CURL_UNREACHED = new Set([7, 28]);

/** Read the script's answer. Null when it says nothing usable. */
export function readOutside(output: string): OutsideAnswer | null {
    const line = output
        .split(/\r?\n/)
        .map((entry) => entry.trim())
        .find((entry) => entry.startsWith(`${MARKER} `));
    if (!line) return null;
    const [, tool, code, timing] = line.split(/\s+/);
    const status = Number(code);
    if (tool === "curl") {
        const seconds = Number(timing);
        // A connection that opened has a connect time, whatever TLS made of it after.
        if (Number.isFinite(seconds) && seconds > 0)
            return { verdict: "up", ms: Math.round(seconds * 1000) };
        return Number.isInteger(status) && CURL_UNREACHED.has(status)
            ? { verdict: "down", ms: null }
            : null;
    }
    if (tool === "nc" || tool === "bash") {
        if (!Number.isInteger(status)) return null;
        return { verdict: status === 0 ? "up" : "down", ms: null };
    }
    return null;
}

/**
 * The verdict a pass decides on. No uplink is the breaker's to say and nothing
 * outside changes it; otherwise an answer from outside wins, and the inside check
 * is the fallback.
 */
export function combineVerdicts(
    inside: Verdict,
    outside: OutsideAnswer | null
): { verdict: Verdict; from: "outside" | "inside" } {
    if (inside === "no-uplink") return { verdict: inside, from: "inside" };
    if (outside) return { verdict: outside.verdict, from: "outside" };
    return { verdict: inside, from: "inside" };
}
