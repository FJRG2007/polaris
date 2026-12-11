/**
 * Accept the same Polaris's own local certificate on its proven local address,
 * with nothing installed by the person. Pure, with no `electron` import, so the
 * decision is tested without a runtime.
 *
 * A Polaris's local names (polaris.local, its LAN IP) carry a certificate from
 * the instance's own local CA, which this computer does not trust unless someone
 * installed it. `GET /api/instance` publishes that CA's SHA-256, and the client
 * learns it only over the usual address (https, trusted by the system). Here a
 * chain is accepted only when all of this holds:
 *
 * - the usual address is https and the host asked for is one of the instance's
 *   other addresses (never the usual one, never anything else);
 * - Chromium's only complaint is the unknown authority (-202);
 * - the leaf names that host, every certificate is in date, and each one is
 *   signed by the next, up to a CA certificate whose SHA-256 is the pin.
 *
 * A LAN attacker answering polaris.local cannot present such a chain without the
 * instance's CA key, so the relay attack that ruled out "trust what was served
 * during the proof" does not apply: the chain itself names this instance.
 */

import {
    bareHost,
    chainEndsInPin,
    pinScope,
    type ChainLink,
    type PinScope
} from "../../../../dashboard/packages/core/src/local-ca-pin";

export { chainEndsInPin, pinScope, type ChainLink, type PinScope };

/** Chromium's `ERR_CERT_AUTHORITY_INVALID`: a chain to a root this computer does not trust. */
export const AUTHORITY_INVALID = -202;
/** `setCertificateVerifyProc` answers: accept, or leave it to Chromium's own verdict. */
export const ACCEPT = 0;
export const USE_CHROMIUM = -3;

/** What `setCertificateVerifyProc` is asked, as far as this decision needs it. */
export interface VerifyRequest {
    readonly hostname: string;
    readonly errorCode: number;
    readonly certificate: ChainLink;
}

/**
 * The answer for one verification: accept only a pinned chain on an in-scope
 * host whose sole fault is the unknown authority; everything else - a trusted
 * chain included - keeps Chromium's own verdict.
 */
export function verifyDecision(request: VerifyRequest, scope: PinScope | null, now = Date.now()): number {
    if (!scope || request.errorCode !== AUTHORITY_INVALID) return USE_CHROMIUM;
    const host = bareHost(request.hostname);
    if (!scope.hosts.includes(host)) return USE_CHROMIUM;
    return chainEndsInPin(request.certificate, host, scope.pins, now) ? ACCEPT : USE_CHROMIUM;
}
