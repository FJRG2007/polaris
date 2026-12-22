/**
 * The three questions onboarding asks the world, one function each, each answering with
 * a code the screen words itself (never an English sentence stored in the database).
 *
 * - Does the name resolve to Polaris? (`probeDns`, public resolvers, so a record changed
 *   at the registrar is seen as a visitor would see it, not through this machine's cache.)
 * - Does the edge hold a trusted certificate for it? (`probeCertificate`, a TLS
 *   handshake against the edge itself with the name as SNI - the address the name
 *   resolves to is not dialed, since from inside the network that is the LAN hairpin.)
 * - Does the origin answer? (`probeOrigin`, a request shaped like the edge's own: the
 *   visitor's Host, the encryption mode's scheme, the same certificate rule.)
 */

import { connect } from "node:tls";
import { Agent, fetch as originFetch } from "undici";
import { publicA } from "@/lib/dns/authoritative";
import { edgeOrigin } from "@/lib/deploy/dial";
import { resolveName, vettedAddresses } from "@/lib/safe-fetch";
import { acceptedAddresses, publishableAddress } from "@/lib/serving-address";
import { judgeTunnelStatus } from "./site-connector";
import {
    encodeDetail,
    judgeCertificate,
    judgeDns,
    type PresentedCertificate,
    type SiteOrigin,
    type TlsMode
} from "./protected-site";

const PROBE_TIMEOUT_MS = 8000;

/** The address a record has to name, or null when Polaris cannot tell its own. */
export async function recordTarget(): Promise<string | null> {
    return publishableAddress().catch(() => null);
}

export interface DnsProbe {
    readonly ok: boolean;
    /** `none`, `elsewhere:<addresses>`, `partial:<addresses>`, `noAddress`, or null. */
    readonly detail: string | null;
}

export async function probeDns(hostname: string): Promise<DnsProbe> {
    const [answers, accepted, target] = await Promise.all([
        publicA(hostname),
        acceptedAddresses().catch((): string[] => []),
        recordTarget()
    ]);
    const ours = [...new Set([...accepted, ...(target ? [target] : [])])];
    if (ours.length === 0) return { ok: false, detail: "noAddress" };
    const verdict = judgeDns(answers, ours);
    return { ok: verdict.ok, detail: encodeDetail(verdict) };
}

export interface CertProbe {
    readonly ok: boolean;
    readonly detail: string | null;
    readonly validTo: Date | null;
}

/** The edge's own host, whatever scheme and port its plain-HTTP origin names. */
function edgeHost(): string {
    return new URL(edgeOrigin()).hostname;
}

export async function probeCertificate(hostname: string): Promise<CertProbe> {
    const presented = await new Promise<PresentedCertificate | null>((resolve) => {
        const socket = connect({
            host: edgeHost(),
            port: 443,
            servername: hostname,
            rejectUnauthorized: false,
            timeout: PROBE_TIMEOUT_MS
        });
        const done = (value: PresentedCertificate | null): void => {
            socket.destroy();
            resolve(value);
        };
        socket.once("secureConnect", () => {
            const cert = socket.getPeerCertificate();
            if (!cert || Object.keys(cert).length === 0) return done(null);
            const names = (cert.subjectaltname ?? "")
                .split(",")
                .map((part) => part.trim())
                .filter((part) => part.startsWith("DNS:"))
                .map((part) => part.slice(4));
            if (names.length === 0 && cert.subject?.CN) names.push(cert.subject.CN);
            const issuer = [cert.issuer?.CN, cert.issuer?.O].filter(Boolean).join(" ");
            done({
                authorized: socket.authorized,
                names,
                issuer,
                validTo: cert.valid_to ? new Date(cert.valid_to) : null
            });
        });
        socket.once("error", () => done(null));
        socket.once("timeout", () => done(null));
    });
    const verdict = judgeCertificate(hostname, presented);
    return verdict.ok
        ? { ok: true, detail: null, validTo: verdict.validTo }
        : { ok: false, detail: verdict.reason, validTo: null };
}

export interface OriginProbe {
    readonly ok: boolean;
    /** `private`, `unreachable`, `timeout`, `tls`, `status:<code>`, or null. */
    readonly detail: string | null;
    readonly status: number | null;
    readonly ms: number | null;
}

/** What the origin's reply says, as a code. Anything below 500 is an answer: a 401, a
 *  403 or a 404 is a server that is there, and which of its paths exist is its own. */
export function judgeOriginStatus(status: number): string | null {
    return status < 500 ? null : `status:${status}`;
}

export async function probeOrigin(
    hostname: string,
    origin: SiteOrigin,
    tlsMode: TlsMode
): Promise<OriginProbe> {
    // Public addresses only, checked in the connector so the address validated is the
    // one dialed - the rule every outbound fetch here follows.
    const addresses = await resolveName(origin.host.replace(/^\[|\]$/g, "")).catch(() => []);
    const vetted = vettedAddresses(origin.host, addresses);
    if (vetted instanceof Error) {
        return {
            ok: false,
            detail: addresses.length === 0 ? "unreachable" : "private",
            status: null,
            ms: null
        };
    }
    const agent = new Agent({
        connect: {
            rejectUnauthorized: tlsMode === "strict",
            servername: origin.host,
            lookup(_name, options, callback) {
                if (options.all) return callback(null, vetted);
                callback(null, vetted[0]!.address, vetted[0]!.family);
            }
        }
    });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
    const started = Date.now();
    try {
        const response = await originFetch(`${origin.url}/`, {
            method: "GET",
            redirect: "manual",
            headers: { host: hostname, "user-agent": "Polaris-Firewall-Check" },
            signal: controller.signal,
            dispatcher: agent
        });
        void response.body?.cancel().catch(() => undefined);
        const detail = judgeOriginStatus(response.status);
        return { ok: detail === null, detail, status: response.status, ms: Date.now() - started };
    } catch (caught) {
        const code = String(
            (caught as { cause?: { code?: unknown } })?.cause?.code ?? ""
        );
        const tls = /CERT|SSL|TLS|DEPTH|SELF_SIGNED|ERR_TLS/i.test(code);
        return {
            ok: false,
            detail: controller.signal.aborted ? "timeout" : tls ? "tls" : "unreachable",
            status: null,
            ms: null
        };
    } finally {
        clearTimeout(timer);
        void agent.close().catch(() => undefined);
    }
}

/** Every address and name Polaris itself answers on, for refusing a tunnel origin that
 *  would point the connector back at it. Whatever cannot be read is left out. */
export async function ownAddresses(): Promise<string[]> {
    // Loaded here: only a tunnel site's creation needs them, and they pull in the whole
    // domain layer.
    const [{ dashboardHosts }, { getPublicIp }] = await Promise.all([
        import("@/lib/domain-edge"),
        import("@/lib/domain-service")
    ]);
    const [accepted, target, lan, hosts] = await Promise.all([
        acceptedAddresses().catch((): string[] => []),
        recordTarget(),
        getPublicIp().catch(() => null),
        dashboardHosts().catch((): string[] => [])
    ]);
    return [...new Set([...accepted, ...(target ? [target] : []), ...(lan ? [lan] : []), ...hosts])];
}

/**
 * Test a tunnel site's origin the way a visitor reaches it: a request to this Polaris's
 * own edge for the site's name, which carries it through the site's route and the
 * tunnel to the origin. The origin's address is never dialed from here - it may be
 * private, and the connector is what reaches it. The certificate is not checked: it is
 * the edge's own, which the certificate step already judged.
 */
export async function probeTunnelOrigin(hostname: string): Promise<OriginProbe> {
    const agent = new Agent({ connect: { rejectUnauthorized: false, servername: hostname } });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
    const started = Date.now();
    try {
        const response = await originFetch(`https://${edgeHost()}/`, {
            method: "GET",
            redirect: "manual",
            headers: { host: hostname, "user-agent": "Polaris-Firewall-Check" },
            signal: controller.signal,
            dispatcher: agent
        });
        void response.body?.cancel().catch(() => undefined);
        const detail = judgeTunnelStatus(response.status);
        return { ok: detail === null, detail, status: response.status, ms: Date.now() - started };
    } catch {
        return {
            ok: false,
            detail: controller.signal.aborted ? "timeout" : "unreachable",
            status: null,
            ms: null
        };
    } finally {
        clearTimeout(timer);
        void agent.close().catch(() => undefined);
    }
}
