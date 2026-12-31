/**
 * One wildcard certificate for the base every free subdomain is minted under, so a new
 * service is served over trusted HTTPS the moment it has a name.
 *
 * The edge asks Let's Encrypt for a certificate per hostname over the HTTP-01
 * challenge. That works, but it happens the first time each name is used: until the
 * order completes the edge answers with its own self-signed default, and the browser
 * says the site is not secure. A wildcard removes the wait entirely - `*.plr.example`
 * is issued once and covers every name minted under it, including ones that do not
 * exist yet.
 *
 * Let's Encrypt only issues a wildcard against the DNS-01 challenge, which is why this
 * lives here rather than in the edge's configuration: DNS-01 needs to write a TXT
 * record in the zone, Polaris already holds a Cloudflare token that can, and handing
 * that token to the edge would mean rebuilding the container that serves the dashboard
 * every time it changed. So Polaris orders the certificate and writes it into the
 * dynamic configuration the edge already reads - the same seam the local CA leaf uses.
 *
 * The per-hostname resolver stays configured. A route whose name the wildcard does not
 * cover still gets its own certificate exactly as before, and an instance with no
 * Cloudflare token behaves precisely as it does today.
 */

import { join } from "node:path";
import { X509Certificate } from "node:crypto";
import { deployBase } from "@/lib/domain-service";
import { deployZoneBase } from "@/lib/domain-zones";
import { isMagicBase } from "@polaris/deploy";
import { getSetting, setSetting } from "@/lib/setting-store";
import { mkdir, readFile } from "node:fs/promises";
import { dynamicDir, writeDynamicFile } from "@/lib/traefik-dynamic";
import { cloudflareDns01 } from "@/lib/tls/dns01";
import { orderDns01Certificate } from "@/lib/tls/acme-dns01";
import { recordedOrder } from "@/lib/tls/certificate-orders";
import { loadCloudflareToken } from "@/lib/integrations/cloudflare-account-service";

/** Where the certificate and its key are written for the edge to read. */
const DYNAMIC_CRT = "polaris-wildcard.crt";
const DYNAMIC_KEY = "polaris-wildcard.key";
/** Its own file rather than an edit of the local CA's: the edge merges every file in
 *  the directory, and two files each declaring a default certificate would fight. This
 *  one only ever adds to `tls.certificates`, which merges cleanly. */
const DYNAMIC_TLS = "polaris-wildcard.yml";

/** The base the stored certificate was issued for, so a changed deploy base re-orders
 *  rather than serving a certificate for a name nobody uses any more. */
const ISSUED_FOR_SETTING = "tls.wildcard.issuedFor";

/** Why the last order failed, kept so the Certificates screen can say so; cleared by
 *  the next one that succeeds. */
const LAST_ERROR_SETTING = "tls.wildcard.lastError";

/**
 * Renew this long before expiry. Let's Encrypt issues for 90 days and recommends
 * renewing at 30 left; the window is generous because a failed attempt should have
 * many more chances before anything is actually at risk.
 */
const RENEW_BEFORE_MS = 30 * 24 * 60 * 60 * 1000;

export interface WildcardCertState {
    /** The base it covers (`plr.example.com`), or null when there is none. */
    readonly base: string | null;
    /** When the current certificate expires, or null when there is none. */
    readonly expiresAt: Date | null;
    /** Why there is no wildcard, when there is not one and could be. */
    readonly reason: string | null;
}

/**
 * Why the deploy addresses have no trusted wildcard, in terms the screen can word:
 * `no-dns-access` - nothing here can write the zone's DNS, which DNS-01 needs, so an
 * address nothing is deployed on is served with the edge's own certificate and the
 * browser says it is not secure; `order-failed` - the last order did not go through;
 * `pending` - it has not been ordered yet. Null when one covers them.
 */
export type WildcardProblem = "no-dns-access" | "order-failed" | "pending" | null;

/** What the Certificates screen shows about the deploy addresses' wildcard. */
export interface WildcardCertView {
    /** False when the addresses are on a shared magic-DNS name nobody here owns. */
    readonly needed: boolean;
    /** The base it covers (`plr.example.com`). */
    readonly base: string | null;
    /** ISO time the current certificate expires, or null when there is none. */
    readonly expiresAt: string | null;
    readonly problem: WildcardProblem;
}

/** The deploy base a wildcard would be ordered for, or null when it is none of ours. */
function orderableBase(base: string): string | null {
    const clean = base.trim().toLowerCase();
    if (!clean || clean.split(".").length < 2 || isMagicBase(clean)) return null;
    return clean;
}

/**
 * The base the deploy addresses are minted under right now.
 *
 * The zone layout first: an instance set up with zones never writes the legacy deploy
 * base, so reading only that one left it on the magic-DNS default - the card hidden,
 * nothing ever ordered, and every unused address on the edge's own certificate.
 */
async function currentBase(): Promise<string | null> {
    return orderableBase((await deployZoneBase()) ?? (await deployBase()));
}

/** The wildcard's state for the screen, without ordering anything. */
export async function wildcardCertView(now: number = Date.now()): Promise<WildcardCertView> {
    const base = await currentBase();
    if (!base) return { needed: false, base: null, expiresAt: null, problem: null };
    const [stored, issuedFor] = await Promise.all([readStoredCert(), getSetting(ISSUED_FOR_SETTING)]);
    if (stored && issuedFor === base && new Date(stored.validTo).getTime() > now) {
        return { needed: true, base, expiresAt: new Date(stored.validTo).toISOString(), problem: null };
    }
    const [token, lastError] = await Promise.all([
        loadCloudflareToken(),
        getSetting(LAST_ERROR_SETTING)
    ]);
    const problem: WildcardProblem = !token ? "no-dns-access" : lastError ? "order-failed" : "pending";
    return { needed: true, base, expiresAt: null, problem };
}

/** What is on disk right now, without ordering anything. */
export async function wildcardCertState(): Promise<WildcardCertState> {
    const base = await getSetting(ISSUED_FOR_SETTING);
    const cert = await readStoredCert();
    return {
        base: cert ? base : null,
        expiresAt: cert ? new Date(cert.validTo) : null,
        reason: null
    };
}

/** The base a valid wildcard on disk covers, or null when none does: the zone whose
 *  plain HTTP the edge may redirect onto https without landing on a warning. */
export async function trustedWildcardBase(now: number = Date.now()): Promise<string | null> {
    const state = await wildcardCertState();
    return state.base && state.expiresAt && state.expiresAt.getTime() > now ? state.base : null;
}

/**
 * The stored certificate and its key, while the certificate is inside its validity
 * window and still for the base it was issued for: what the network filter serves
 * encrypted DNS with. Null when there is none to serve.
 */
export async function wildcardCertificate(): Promise<{
    base: string;
    certPem: string;
    keyPem: string;
} | null> {
    const base = await getSetting(ISSUED_FOR_SETTING);
    if (!base) return null;
    try {
        const [certPem, keyPem] = await Promise.all([
            readFile(join(dynamicDir(), DYNAMIC_CRT), "utf8"),
            readFile(join(dynamicDir(), DYNAMIC_KEY), "utf8")
        ]);
        const parsed = new X509Certificate(certPem);
        const now = Date.now();
        if (new Date(parsed.validFrom).getTime() > now) return null;
        if (new Date(parsed.validTo).getTime() <= now) return null;
        if (!parsed.checkHost(`dns.${base}`)) return null;
        return { base, certPem, keyPem };
    } catch {
        return null;
    }
}

/** The stored certificate, parsed, or null when there is none to read. */
async function readStoredCert(): Promise<X509Certificate | null> {
    try {
        const pem = await readFile(join(dynamicDir(), DYNAMIC_CRT), "utf8");
        return new X509Certificate(pem);
    } catch {
        return null;
    }
}

/**
 * Order or renew the wildcard, and publish it to the edge.
 *
 * Idempotent and safe to call on a schedule: it returns without doing anything when a
 * current certificate already covers the base. Every reason not to proceed is an
 * ordinary outcome rather than an error - no Cloudflare token, no deploy base, a base
 * that is not in an account the token reaches - because none of them is a fault, they
 * are just instances that have not opted into this.
 */
export async function ensureWildcardCertificate(): Promise<WildcardCertState> {
    const base = await currentBase();
    if (!base) {
        return { base: null, expiresAt: null, reason: "no deploy domain is configured" };
    }
    // A magic-DNS base (sslip.io and friends) is nobody's zone here, and its names
    // encode an address rather than being minted under a domain. Not special-cased:
    // resolving the zone below is the real gate, and a base this token cannot reach
    // falls out there with a reason worth reading.
    const token = await loadCloudflareToken();
    if (!token) return { base: null, expiresAt: null, reason: "no DNS account is connected" };

    const stored = await readStoredCert();
    const issuedFor = await getSetting(ISSUED_FOR_SETTING);
    const current =
        stored !== null &&
        issuedFor === base &&
        new Date(stored.validTo).getTime() - Date.now() > RENEW_BEFORE_MS;
    if (current) {
        return { base, expiresAt: new Date(stored.validTo), reason: null };
    }

    try {
        const { certificate, key } = await orderWildcard(base, token);
        await publishCertificateFiles(WILDCARD_FILES, certificate, key);
        await setSetting(ISSUED_FOR_SETTING, base);
        await setSetting(LAST_ERROR_SETTING, null);
        // Re-render the routes so the covered zone's plain HTTP starts redirecting now
        // rather than on the next deploy.
        void import("@/lib/deploy-service")
            .then((module) => module.syncAppRoutes())
            .catch((error: unknown) => console.error("polaris: could not republish routes after the wildcard:", error));
        return {
            base,
            expiresAt: new Date(new X509Certificate(certificate).validTo),
            reason: null
        };
    } catch (caught) {
        const reason = caught instanceof Error ? caught.message : "the order failed";
        console.error("polaris: could not obtain the wildcard certificate:", reason);
        await setSetting(LAST_ERROR_SETTING, reason.slice(0, 500)).catch(() => undefined);
        // The old certificate, if there is one, keeps serving: a failed renewal is not a
        // reason to stop presenting one that is still valid.
        return { base, expiresAt: stored ? new Date(stored.validTo) : null, reason };
    }
}

/** Run the ACME order for `*.base` (and the base itself, which a wildcard does not
 *  cover) against the DNS-01 challenge. */
async function orderWildcard(
    base: string,
    token: string
): Promise<{ certificate: string; key: string }> {
    return recordedOrder(base, async (onStep) =>
        orderDns01Certificate({
            names: [`*.${base}`, base],
            provider: await cloudflareDns01(token, base),
            onStep
        })
    );
}

/** The three files one DNS-issued certificate is published as. */
export interface CertificateFiles {
    readonly crt: string;
    readonly key: string;
    readonly tls: string;
}

const WILDCARD_FILES: CertificateFiles = { crt: DYNAMIC_CRT, key: DYNAMIC_KEY, tls: DYNAMIC_TLS };

/**
 * Write a certificate where the edge reads it, under file names of its own.
 *
 * Only `tls.certificates`, never a default: the edge picks by SNI, so this covers every
 * name under the base and leaves everything else - the LAN names on the local CA, a
 * hostname with its own certificate - exactly as it was.
 */
export async function publishCertificateFiles(
    files: CertificateFiles,
    certificate: string,
    key: string
): Promise<void> {
    const dyn = dynamicDir();
    const crtPath = join(dyn, files.crt);
    const keyPath = join(dyn, files.key);
    await mkdir(dyn, { recursive: true });
    await writeDynamicFile(files.crt, certificate);
    await writeDynamicFile(files.key, key, { mode: 0o600 });
    const tls = [
        "tls:",
        "  certificates:",
        `    - certFile: ${crtPath}`,
        `      keyFile: ${keyPath}`,
        ""
    ].join("\n");
    await writeDynamicFile(files.tls, tls);
}

/** Check daily, which is often enough for a 90-day certificate renewed at 30 days
 *  left and rare enough to be invisible. */
const CHECK_EVERY_MS = 24 * 60 * 60 * 1000;
const FIRST_PASS_MS = 60_000;

let started = false;

/** Keep the wildcard current. Self-guarding: a failed pass only logs, and the previous
 *  certificate keeps serving until a later one succeeds. */
export function startWildcardCertRenewal(): void {
    if (started) return;
    started = true;
    const tick = (): void => {
        void ensureWildcardCertificate()
            .catch((error: unknown) =>
                console.error("polaris: the wildcard certificate check failed:", error)
            )
            // The LAN name is served by this certificate, so it follows each pass: the
            // first wildcard switches it on, a lapsed one switches it off.
            .then(async () => {
                const [{ syncLanHostname }, { dashboardOrigin }] = await Promise.all([
                    import("./lan-hostname"),
                    import("./domain-edge")
                ]);
                await syncLanHostname(dashboardOrigin());
            })
            .catch(() => undefined);
    };
    setTimeout(tick, FIRST_PASS_MS).unref();
    setInterval(tick, CHECK_EVERY_MS).unref();
}
