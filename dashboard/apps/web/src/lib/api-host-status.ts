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

/** How long one reading of the name is reused, and how long a screen waits for
 *  the first one. A name that does not work yet is looked at again sooner: its
 *  certificate usually arrives within a minute. */
const WORKING_KEPT_MS = 5 * 60_000;
const NOT_WORKING_KEPT_MS = 20_000;
const WORKING_WAIT_MS = 1_500;

let held: { host: string; works: boolean; at: number } | null = null;
let asking: Promise<boolean> | null = null;

/** The error codes of a certificate a caller would refuse, which is what the edge
 *  serves until the real one has been issued. */
const BAD_CERTIFICATE = /CERT|SELF_SIGNED|UNABLE_TO_/;

/**
 * Whether a caller gets through to the API at this name. Only an answer that proves
 * otherwise counts against it: some routers do not let a server reach its own public
 * address, and a timeout there says nothing about everybody else.
 */
export function apiHostAnswers(health: { notRouted?: true; errorCode?: string }): boolean {
    return !health.notRouted && !BAD_CERTIFICATE.test(health.errorCode ?? "");
}

async function reachable(host: string): Promise<boolean> {
    if ((await apiHostStatus()).state !== "done") return false;
    const { checkDomain } = await import("./domain-health-probe");
    return apiHostAnswers(await checkDomain({ hostname: host, pathPrefix: null, https: true }));
}

function ask(host: string): Promise<boolean> {
    asking ??= reachable(host)
        .then((works) => {
            held = { host, works, at: Date.now() };
            return held.works;
        })
        .catch(() => false)
        .finally(() => {
            asking = null;
        });
    return asking;
}

/**
 * The API hostname as a base URL, when one is set and answers with its certificate:
 * the address to put in somebody's hands. Null otherwise, and the dashboard's
 * address is the one to show. A reading is reused and refreshed behind the
 * screen, so only the first one ever waits on the resolvers.
 */
export async function workingApiUrl(): Promise<string | null> {
    const host = await apiHostname().catch(() => null);
    if (!host) return null;
    let works: boolean;
    if (held?.host === host) {
        works = held.works;
        if (Date.now() - held.at > (works ? WORKING_KEPT_MS : NOT_WORKING_KEPT_MS)) void ask(host);
    } else {
        let timer: ReturnType<typeof setTimeout> | undefined;
        works = await Promise.race([
            ask(host),
            new Promise<boolean>((resolve) => {
                timer = setTimeout(() => resolve(false), WORKING_WAIT_MS);
            })
        ]);
        clearTimeout(timer);
    }
    return works ? `https://${host}` : null;
}
