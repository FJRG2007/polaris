/**
 * Whether the developer API's hostname resolves to this server yet, as the public
 * internet sees it, and the record that makes it do so.
 *
 * Asked of the public resolvers rather than of this machine's own: the record is
 * created at the owner's registrar, and the question is whether the world has it.
 * When they still answer something else, the zone's own nameservers say whether
 * that is a wrong record or a right one the caches have not caught up with, which
 * is a different sentence on the screen.
 */

import { apiHostname } from "./api-host-edge";
import { acceptedAddresses, publishableAddress } from "./serving-address";
import { authoritativeA, propagationLeft, publicA } from "./dns/authoritative";

export type ApiHostDnsState = "done" | "waiting" | "propagating" | "conflict";

export interface ApiHostStatus {
    /** The chosen hostname, or null when the API has none of its own. */
    readonly host: string | null;
    /** The address the record must name, or null when this server cannot name one. */
    readonly ip: string | null;
    /** What the public resolvers answer for the hostname now. */
    readonly answers: readonly string[];
    /** Null when no hostname is set. */
    readonly state: ApiHostDnsState | null;
    /** For `propagating`: the longest a cached old answer can still live, in seconds. */
    readonly waitSeconds: number | null;
}

/**
 * Pure: the state from what was observed. `here` is every address that counts as
 * this server's; `authoritative` is the zone's own answer, or null when it could not
 * be asked.
 */
export function apiHostDnsState(
    answers: readonly string[],
    here: readonly string[],
    ip: string | null,
    authoritative: { addresses: string[]; ttl: number } | null
): { state: ApiHostDnsState; waitSeconds: number | null } {
    if (answers.some((address) => here.includes(address))) return { state: "done", waitSeconds: null };
    const left = ip ? propagationLeft([authoritative], ip) : null;
    if (left !== null) return { state: "propagating", waitSeconds: left };
    return { state: answers.length === 0 ? "waiting" : "conflict", waitSeconds: null };
}

export async function apiHostStatus(): Promise<ApiHostStatus> {
    const host = await apiHostname();
    if (!host) return { host: null, ip: null, answers: [], state: null, waitSeconds: null };
    const [ip, accepted, answers, authoritative] = await Promise.all([
        publishableAddress().catch(() => null),
        acceptedAddresses().catch((): string[] => []),
        publicA(host),
        authoritativeA(host)
    ]);
    const here = [...new Set([ip, ...accepted])].filter((value): value is string => value !== null);
    return { host, ip, answers, ...apiHostDnsState(answers, here, ip, authoritative) };
}
