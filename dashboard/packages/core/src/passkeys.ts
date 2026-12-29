/**
 * WebAuthn relying-party rules. Pure and client-safe, so the server that issues a
 * challenge and the browser that decides whether to offer one answer the question
 * the same way.
 *
 * A passkey is bound to one registrable domain - its relying-party id - and a
 * self-hosted Polaris is reached under several names: a public domain, the LAN
 * name, sometimes a bare IP. Which name is in hand decides both whether a passkey
 * can exist there at all and which of the account's passkeys will work.
 */

import { parse } from "tldts";

/** How long a passkey's name may be. It is the handle somebody removes a
 *  credential by, so it has to fit a table cell and be worth reading. */
export const PASSKEY_NAME_MAX = 60;

/**
 * The form two passkey names are compared in, so the same device typed twice is
 * caught however it was capitalized or spaced. Used by the field as it is typed
 * and by the ceremony that accepts the credential, so the two never disagree
 * about what counts as a duplicate.
 */
export function passkeyNameKey(name: string): string {
    return name.trim().toLowerCase().replace(/\s+/g, " ");
}

/**
 * `base` as a name none of `takenKeys` (`passkeyNameKey`) holds, numbered
 * " (2)", " (3)"... when it is, and cut so the whole stays within the limit.
 * For a name Polaris chose: one a person typed is refused instead.
 */
export function numberedPasskeyName(base: string, takenKeys: ReadonlySet<string>): string {
    for (let number = 1; ; number += 1) {
        const suffix = number === 1 ? "" : ` (${number})`;
        const name = base.trim().slice(0, PASSKEY_NAME_MAX - suffix.length).trimEnd() + suffix;
        if (!takenKeys.has(passkeyNameKey(name))) return name;
    }
}

/** An address that is only a number is not a domain, and no browser accepts one
 *  as a relying party. */
const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

/** Labels of letters, digits and inner hyphens. A single label is valid on its
 *  own - `localhost` and a bare LAN name have no dot in them. */
const HOSTNAME = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/;

/**
 * The relying-party id for an address, or null when that address cannot hold a
 * passkey. Tolerant of what a caller has in hand - a full URL, a Host header, a
 * `location.hostname` - since the port and the scheme are not part of the id.
 */
export function passkeyRelyingPartyId(address: string | null | undefined): string | null {
    if (!address) return null;
    const host = address
        .trim()
        .toLowerCase()
        .replace(/^[a-z][a-z0-9+.-]*:\/\//, "")
        .replace(/[/?#].*$/, "")
        // An IPv6 literal arrives bracketed, and is an address rather than a name.
        .replace(/^\[.*$/, "")
        .replace(/:\d+$/, "")
        .replace(/\.$/, "");
    if (!host || IPV4.test(host) || !HOSTNAME.test(host)) return null;
    return host;
}

/**
 * How many registrable-domain labels a browser reads from a relying party's
 * `/.well-known/webauthn` list. WebAuthn Level 3 (5.11.1) leaves the number to
 * the client but requires at least five, and five is what Chrome uses; origins
 * past it are ignored, so a list longer than that only promises hosts it cannot
 * deliver.
 */
export const RELATED_ORIGIN_LABEL_LIMIT = 5;

/** The cookie a browser that can use Related Origin Requests carries, so the
 *  server binds a ceremony on a related host to the main host's relying party.
 *  Absent, every ceremony stays on the address it runs on, as before. */
export const PASSKEY_RP_COOKIE = "polaris-passkey-rp";

/** The request header that keeps one ceremony on the address it runs on, for a
 *  passkey that was made there before the main host held them all. */
export const PASSKEY_RP_HEADER = "x-polaris-passkey-rp";

/**
 * The registrable origin label of a hostname - `example` for `polaris.example.com`
 * and for `example.co.uk` - or null when the public suffix list cannot place it.
 *
 * Unknown suffixes (`.local`, `.lan`, a bare machine name) are null on purpose:
 * Chrome reads the list without them and skips such an origin, so promising a
 * passkey there would be promising a prompt that fails.
 */
function originLabel(host: string): string | null {
    const parsed = parse(host, { allowPrivateDomains: true });
    if (parsed.isIp || !parsed.domain || !(parsed.isIcann || parsed.isPrivate)) return null;
    return parsed.domain.split(".")[0] || null;
}

/**
 * The `origins` a relying party publishes at `https://{rpId}/.well-known/webauthn`
 * so passkeys made under it also work on the instance's other hosts (WebAuthn
 * Related Origin Requests).
 *
 * Pure, so the file the browser reads can be asserted in a test. `hosts` is the
 * live list in priority order - what comes first keeps its place when the label
 * limit is reached - and the walk is the one the specification gives the
 * browser: an origin whose label would be one more than the limit is left out,
 * one whose label is already counted always fits. Hosts the relying party
 * already covers (itself and its subdomains) need no entry, and an address the
 * list cannot place is skipped, so every origin returned is one a supporting
 * browser will accept.
 */
export function passkeyRelatedOrigins(rpId: string, hosts: readonly string[]): string[] {
    const origins: string[] = [];
    const labels = new Set<string>();
    for (const candidate of hosts) {
        const host = passkeyRelyingPartyId(candidate);
        if (!host || passkeyHostCovered(rpId, host)) continue;
        const origin = `https://${host}`;
        if (origins.includes(origin)) continue;
        const label = originLabel(host);
        if (!label) continue;
        if (labels.size >= RELATED_ORIGIN_LABEL_LIMIT && !labels.has(label)) continue;
        labels.add(label);
        origins.push(origin);
    }
    return origins;
}

/** Whether a passkey made under `rpId` works on `host` without any list: the
 *  relying party itself, or a name under it. */
export function passkeyHostCovered(rpId: string, host: string): boolean {
    return host === rpId || host.endsWith(`.${rpId}`);
}

/**
 * The hosts a passkey works on, split by what it takes. `own` is where any
 * browser accepts it: the host it was made under and, for one made under the
 * main host, the instance's hosts under that name. `related` is where only a
 * browser with Related Origin Requests does - the hosts the main host lists. A
 * passkey made on any other address is bound to that address alone.
 */
export function passkeyHosts(
    rpId: string,
    main: string | null,
    liveHosts: readonly string[]
): { own: string[]; related: string[] } {
    if (rpId !== main) return { own: [rpId], related: [] };
    const under = liveHosts
        .map((host) => passkeyRelyingPartyId(host))
        .filter(
            (host): host is string =>
                host !== null && host !== main && passkeyHostCovered(main, host)
        );
    return {
        own: [...new Set([main, ...under])],
        related: passkeyRelatedOrigins(main, liveHosts).map((origin) =>
            origin.slice("https://".length)
        )
    };
}

/** Whether a passkey signs in on `here` in this browser: on its own hosts in
 *  any browser, on the main host's related hosts only in one that `relating`
 *  says can use them. */
export function passkeyWorksOn(
    passkey: { readonly hosts: readonly string[]; readonly relatedHosts: readonly string[] },
    here: string | null,
    relating: boolean
): boolean {
    if (!here) return false;
    return passkey.hosts.includes(here) || (relating && passkey.relatedHosts.includes(here));
}
