/**
 * Whether a certificate chain belongs to the same Polaris whose local CA was
 * learned over its usual address. Shared by every Node client (desktop window,
 * Stream Deck, developer CLI) so the rule is written once.
 *
 * `GET /api/instance` publishes the SHA-256 of the instance's local CA, learned
 * only over the usual https address. On the instance's other addresses a chain is
 * accepted only when the leaf names the host, every certificate is in date, and
 * each one is signed by the next, up to a CA whose SHA-256 is the pin. A LAN
 * attacker answering polaris.local cannot present such a chain without the
 * instance's CA key.
 */

import { isIP } from "node:net";
import { X509Certificate } from "node:crypto";
import type { InstanceRecord } from "./instance-fallback.js";

/** Where the pin applies, for the one server the app is on. */
export interface PinScope {
    /** Hostnames of the instance's other addresses, lowercase, without brackets. */
    readonly hosts: readonly string[];
    /** Lowercase hex SHA-256 of the local CA certificate(s). */
    readonly pins: readonly string[];
}

/** One certificate (PEM, or DER bytes) and its issuer, up the chain - the shape of
 *  Electron's `Certificate`, and what a Node TLS socket's peer chain maps to. */
export interface ChainLink {
    readonly data: string | Buffer;
    readonly issuerCert?: ChainLink | null;
}

const MAX_CHAIN = 6;

export function bareHost(hostname: string): string {
    return hostname.trim().toLowerCase().replace(/^\[(.*)\]$/, "$1");
}

/**
 * The scope for `primary` given what was learned over it, or null when nothing
 * may be accepted: no record, no published CA, or a usual address that is not
 * https (a pin learned over plain HTTP proves nothing).
 */
export function pinScope(primary: string | null, record: InstanceRecord | null): PinScope | null {
    if (!primary || !record?.localCaSha256?.length) return null;
    let primaryHost: string;
    try {
        const url = new URL(primary);
        if (url.protocol !== "https:") return null;
        primaryHost = bareHost(url.hostname);
    } catch {
        return null;
    }
    const hosts = new Set<string>();
    for (const address of record.addresses) {
        try {
            const url = new URL(address);
            const host = bareHost(url.hostname);
            if (url.protocol === "https:" && host && host !== primaryHost) hosts.add(host);
        } catch {
            // Not an address; nothing to pin for it.
        }
    }
    if (hosts.size === 0) return null;
    return { hosts: [...hosts], pins: [...record.localCaSha256] };
}

function sha256(cert: X509Certificate): string {
    return cert.fingerprint256.replaceAll(":", "").toLowerCase();
}

function inDate(cert: X509Certificate, now: number): boolean {
    const from = Date.parse(cert.validFrom);
    const to = Date.parse(cert.validTo);
    return Number.isFinite(from) && Number.isFinite(to) && from <= now && now <= to;
}

function namesHost(leaf: X509Certificate, hostname: string): boolean {
    return isIP(hostname) ? leaf.checkIP(hostname) !== undefined : leaf.checkHost(hostname) !== undefined;
}

/**
 * Whether `chain` is a certificate for `hostname` signed, link by link, up to a
 * CA whose SHA-256 is one of `pins`. Signatures are checked here, not taken from
 * the chain's own claims: a leaf of someone else's that merely lists the real CA
 * as its issuer fails.
 */
export function chainEndsInPin(chain: ChainLink, hostname: string, pins: readonly string[], now = Date.now()): boolean {
    const certs: X509Certificate[] = [];
    let link: ChainLink | null | undefined = chain;
    try {
        while (link && certs.length < MAX_CHAIN) {
            const cert = new X509Certificate(link.data);
            if (certs.length > 0 && sha256(certs[certs.length - 1]!) === sha256(cert)) break;
            certs.push(cert);
            link = link.issuerCert;
        }
    } catch {
        return false;
    }
    const anchor = certs.findIndex((cert, index) => index > 0 && pins.includes(sha256(cert)));
    if (anchor < 1) return false;
    const leaf = certs[0]!;
    if (leaf.ca || !namesHost(leaf, bareHost(hostname))) return false;
    for (let index = 0; index <= anchor; index++) {
        const cert = certs[index]!;
        if (!inDate(cert, now)) return false;
        if (index === anchor) break;
        const issuer = certs[index + 1]!;
        if (!issuer.ca || !cert.checkIssued(issuer) || !cert.verify(issuer.publicKey)) return false;
    }
    return true;
}
