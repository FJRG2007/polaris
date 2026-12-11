/**
 * Polaris Cloud for this instance: linking it, keeping its name pointed home, and
 * keeping its certificate current.
 *
 * Opt-in. Nothing here makes a single call until an admin links the instance, and
 * unlinking puts everything back as it was. No setting, file or command is needed
 * on the operator's side: the service's address is a constant (`contract.ts`) and
 * the instance's key is made here, on first use, and kept sealed in the database.
 *
 * Linking is Authorization Code with PKCE:
 *
 * 1. `startCloudLink` makes an Ed25519 key and a PKCE verifier, pushes the request
 *    (public key, code challenge) to the service and gets back the approval page.
 * 2. The admin approves it there, signed in to their account. The one-time code
 *    comes back to this dashboard by redirect when the dashboard is on a public
 *    https address, or is shown on the approval page for them to paste here when
 *    the dashboard is only reachable on the local network.
 * 3. `pollCloudLink` asks the service, with the verifier alone, whether the
 *    request has been approved (the device flow, RFC 8628), so the link finishes
 *    on its own from any address the dashboard is opened on. `completeCloudLink`
 *    exchanges a pasted or redirected code instead - the fallback, and the only
 *    way with a service that predates polling.
 *
 * After that, `runCloudPass` runs on the scheduler (`lib/cron/jobs.ts`).
 */

import { getCapabilities } from "@polaris/config";
import { probePublicIp } from "@/lib/network-service";
import { CloudApiError, cloudCall, type CloudCredential } from "./client";
import { createHash, generateKeyPairSync, randomBytes, timingSafeEqual } from "node:crypto";
import {
    gamesResponseSchema,
    heartbeatResponseSchema,
    instanceViewSchema,
    linkCodeSchema,
    linkRequestResponseSchema,
    linkTokenResponseSchema,
    type LinkTokenResponse,
    type CloudEdition,
    type CloudErrorCode
} from "./contract";
import {
    certificateDue,
    certificateRetryAt,
    backoffMs,
    heartbeatReason,
    keepAliveDelayMs,
    VIEW_REFRESH_MS,
    type HeartbeatReason
} from "./schedule";
import * as Store from "./state";
import { gamesAppInstalled, gamesHash, localCloudGames } from "./games";
import { cloudCertificateExpiry, orderCloudCertificate, removeCloudCertificate } from "./certificate";

/** A refusal whose message is meant for the screen. */
export class CloudRefusal extends Error {
    constructor(
        message: string,
        /** The service's error code when the refusal came from it, for a screen that says more. */
        readonly code: CloudErrorCode | null = null
    ) {
        super(message);
        this.name = "CloudRefusal";
    }
}

/** Where the approval comes back to, relative to the dashboard's origin. */
export const CLOUD_CALLBACK_PATH = "/api/admin/cloud/callback";

export function cloudEdition(): CloudEdition {
    return getCapabilities().deploy ? "full" : "limited";
}

/** What the service is told this build is: the commit it was built from, or
 *  `source` for a build that carries none. */
export function cloudVersion(): string {
    const sha = (process.env.POLARIS_BUILD_SHA ?? "").trim().replace(/[^0-9A-Za-z.+_-]/g, "");
    return sha ? sha.slice(0, 12) : "source";
}

/**
 * Whether an origin can be handed out as a redirect target: public https under a
 * real domain. An address only the local network reaches is not sent - the
 * approval page shows the code for the admin to paste instead - since the service
 * would be redirecting to a name it cannot vouch for, and on most phones a LAN
 * address in a redirect is a dead end.
 */
export function redirectableOrigin(origin: string): string | null {
    let url: URL;
    try {
        url = new URL(origin);
    } catch {
        return null;
    }
    if (url.protocol !== "https:" || url.username || url.password) return null;
    const host = url.hostname.toLowerCase();
    if (!host.includes(".") || host.startsWith("[") || /^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return null;
    if (/\.(local|lan|home|internal|localhost|home\.arpa)$/.test(host)) return null;
    return url.origin;
}

function credentialOf(link: Store.StoredLink): CloudCredential {
    return { instanceId: link.instanceId, privateKeyPem: Store.unseal(link.key) };
}

function sentence(error: unknown, fallback: string): string {
    if (error instanceof CloudApiError || error instanceof CloudRefusal) return error.message;
    return fallback;
}

/** The edge and everything that derives a hostname from the link, republished. */
async function republish(): Promise<void> {
    await import("@/lib/domain-edge")
        .then((module) => module.syncDashboardRoute())
        .catch(() => undefined);
}

// ---------------------------------------------------------------------------
// Linking
// ---------------------------------------------------------------------------

export interface StartedLink {
    readonly authorizeUrl: string;
    readonly expiresAt: string;
    readonly redirect: boolean;
}

/** Push a link request and return the approval page to open. */
export async function startCloudLink(origin: string): Promise<StartedLink> {
    const link = await Store.readLink();
    if (link && !link.revoked) throw new CloudRefusal("This instance is already linked. Unlink it first to link it again.");
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const jwk = publicKey.export({ format: "jwk" });
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const state = randomBytes(24).toString("base64url");
    const redirectBase = redirectableOrigin(origin);
    const host = (() => {
        try {
            return new URL(origin).hostname;
        } catch {
            return "";
        }
    })();
    let started;
    try {
        started = await cloudCall({
            method: "POST",
            path: "/link/requests",
            body: {
                publicKeyJwk: { kty: "OKP", crv: "Ed25519", x: jwk.x },
                codeChallenge: challenge,
                codeChallengeMethod: "S256",
                ...(redirectBase ? { redirectUri: `${redirectBase}${CLOUD_CALLBACK_PATH}`, state } : {}),
                label: (host ? `Polaris (${host})` : "Polaris").slice(0, 80),
                version: cloudVersion(),
                edition: cloudEdition()
            },
            schema: linkRequestResponseSchema
        });
    } catch (error) {
        throw new CloudRefusal(sentence(error, "Polaris Cloud could not be reached. Try again in a moment."));
    }
    await Store.writePending({
        requestId: started.requestId,
        authorizeUrl: started.authorizeUrl,
        expiresAt: started.expiresAt,
        key: Store.seal(privateKey.export({ format: "pem", type: "pkcs8" }).toString()),
        verifier: Store.seal(verifier),
        state,
        redirect: redirectBase !== null
    });
    return { authorizeUrl: started.authorizeUrl, expiresAt: started.expiresAt, redirect: redirectBase !== null };
}

function sameState(a: string, b: string): boolean {
    const left = Buffer.from(a);
    const right = Buffer.from(b);
    return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * Exchange the one-time code for the link. `state` is checked when the code came
 * back by redirect; a pasted code has none, and is bound to this instance by the
 * PKCE verifier only this instance holds.
 */
export async function completeCloudLink(rawCode: unknown, state?: string): Promise<Store.StoredLink> {
    const pending = await Store.readPending();
    if (!pending) throw new CloudRefusal("There is no link waiting. Start again with Link.");
    if (Date.parse(pending.expiresAt) <= Date.now()) {
        await Store.writePending(null);
        throw new CloudRefusal("The approval took too long and expired. Start again with Link.");
    }
    if (state !== undefined && !sameState(state, pending.state)) {
        throw new CloudRefusal("That approval was for a different link request. Start again with Link.");
    }
    const code = linkCodeSchema.safeParse(rawCode);
    if (!code.success) throw new CloudRefusal(code.error.issues[0]?.message ?? "Enter the code shown after approving.");
    let token;
    try {
        token = await cloudCall({
            method: "POST",
            path: "/link/token",
            body: { requestId: pending.requestId, code: code.data, codeVerifier: Store.unseal(pending.verifier) },
            schema: linkTokenResponseSchema
        });
    } catch (error) {
        // A code that can never work again closes the request, so the next try starts clean.
        // noAssignedName is one: the account has to be given a name first, then link again.
        if (error instanceof CloudApiError && ["expired", "denied", "alreadyUsed", "keyAlreadyLinked", "noAssignedName"].includes(error.code)) {
            await Store.writePending(null);
        }
        throw new CloudRefusal(
            sentence(error, "Polaris Cloud could not be reached. Try again in a moment."),
            error instanceof CloudApiError ? error.code : null
        );
    }
    return storeLink(pending, token);
}

/** Keep the credential the service just issued and point the edge at the new name. */
async function storeLink(pending: Store.StoredPending, token: LinkTokenResponse): Promise<Store.StoredLink> {
    const link: Store.StoredLink = {
        instanceId: token.instanceId,
        name: token.name,
        hostname: token.hostname,
        key: pending.key,
        linkedAt: new Date().toISOString(),
        revoked: false
    };
    await Store.writeLink(link);
    await Store.writePending(null);
    await Store.writeStatus({ ...Store.EMPTY_STATUS, intervalSeconds: token.heartbeatIntervalSeconds });
    await republish();
    return link;
}

/** Answers that end a link request for good: the next try starts with Link again. */
const POLL_CLOSING: readonly CloudErrorCode[] = [
    "access_denied",
    "expired_token",
    "alreadyUsed",
    "invalidGrant",
    "keyAlreadyLinked",
    "noAssignedName",
    "expired",
    "denied"
];

/** The poll interval when the service names none, as RFC 8628 suggests. */
const DEFAULT_POLL_SECONDS = 5;

export type CloudPoll =
    | { readonly state: "linked" }
    | { readonly state: "pending"; readonly intervalSeconds: number }
    /** The service predates polling: finish with the code instead. */
    | { readonly state: "unsupported" }
    | { readonly state: "closed"; readonly message: string; readonly code: CloudErrorCode | null };

/**
 * Ask once whether the waiting request has been approved, and finish the link if
 * it has. Needs no code: the PKCE verifier only this instance holds proves the
 * request is its own, so approval reaches an instance on any address, even one
 * the approval page could never redirect back to.
 */
export async function pollCloudLink(): Promise<CloudPoll> {
    const pending = await Store.readPending();
    if (!pending) {
        const link = await Store.readLink();
        return link && !link.revoked
            ? { state: "linked" }
            : { state: "closed", message: "There is no link waiting. Start again with Link.", code: null };
    }
    if (Date.parse(pending.expiresAt) <= Date.now()) {
        await Store.writePending(null);
        return { state: "closed", message: "The approval took too long and expired. Start again with Link.", code: "expired_token" };
    }
    let token;
    try {
        token = await cloudCall({
            method: "POST",
            path: "/link/token",
            body: { requestId: pending.requestId, codeVerifier: Store.unseal(pending.verifier) },
            schema: linkTokenResponseSchema
        });
    } catch (error) {
        if (!(error instanceof CloudApiError)) throw error;
        if (error.code === "authorization_pending" || error.code === "slow_down" || error.transient) {
            return { state: "pending", intervalSeconds: error.interval ?? DEFAULT_POLL_SECONDS };
        }
        // An older service has no polling: it wants the code it requires, or has no such route.
        if (error.code === "invalidRequest" || error.code === "notFound") return { state: "unsupported" };
        if (POLL_CLOSING.includes(error.code)) {
            // Another tab, or a pasted code, may have finished the link a moment ago.
            const link = await Store.readLink();
            if (error.code === "alreadyUsed" && link && !link.revoked) return { state: "linked" };
            await Store.writePending(null);
        }
        return { state: "closed", message: error.message, code: error.code };
    }
    await storeLink(pending, token);
    return { state: "linked" };
}

export async function cancelCloudLink(): Promise<void> {
    await Store.writePending(null);
}

/**
 * Unlink: tell the service (which keeps the name for its owner for 30 days), then
 * forget the credential and take the name off the edge. When the service already
 * considers the instance unlinked, there is nothing to tell it.
 */
export async function unlinkCloud(): Promise<void> {
    const link = await Store.readLink();
    if (!link) return;
    if (!link.revoked) {
        try {
            await cloudCall({ method: "DELETE", path: "/instance", credential: credentialOf(link) });
        } catch (error) {
            const gone = error instanceof CloudApiError && (error.code === "revoked" || error.code === "unauthorized");
            if (!gone) throw new CloudRefusal(sentence(error, "Polaris Cloud could not be reached, so nothing was changed. Try again in a moment."));
        }
    }
    await Store.writeLink(null);
    await Store.writeStatus(null);
    await removeCloudCertificate();
    await republish();
}

/** Ask for a full pass on the next run: heartbeat, view and games now, whatever
 *  the schedule says. The certificate keeps its own backoff. */
export async function requestCloudPass(): Promise<void> {
    const status = await Store.readStatus();
    await Store.writeStatus({ ...status, nextHeartbeatAt: 0, retryAt: null, viewReadAt: null, gamesHash: null });
}

// ---------------------------------------------------------------------------
// The scheduled pass
// ---------------------------------------------------------------------------

export interface CloudPassResult {
    readonly skipped?: string;
    readonly heartbeat?: HeartbeatReason | null;
    readonly error?: string;
    readonly certificate?: "ordered" | "failed" | "current";
}

/** One pass. Bounded: at most one address probe, one heartbeat, one view read, one
 *  games update and one certificate order. */
export async function runCloudPass(now: number = Date.now()): Promise<CloudPassResult> {
    const link = await Store.readLink();
    if (!link || link.revoked) return { skipped: "not linked" };
    let credential: CloudCredential;
    try {
        credential = credentialOf(link);
    } catch (error) {
        await Store.writeStatus({ ...(await Store.readStatus()), error: Store.problem("key", sentence(error, "The stored key could not be opened. Unlink and link again."), now) });
        return { error: "key" };
    }
    let status = await Store.readStatus();
    // Backing off after a failure: no call of any kind until it is over.
    if (status.retryAt !== null && now < status.retryAt) return { skipped: "backing off" };
    const observedIpv4 = await probePublicIp(Math.floor(Math.random() * 3)).catch(() => null);
    const reason = heartbeatReason({
        now,
        lastHeartbeatAt: status.lastHeartbeatAt,
        nextHeartbeatAt: status.nextHeartbeatAt,
        retryAt: status.retryAt,
        publishedIpv4: status.ipv4,
        observedIpv4
    });

    if (reason) {
        try {
            const answer = await cloudCall({
                method: "PUT",
                path: "/instance/heartbeat",
                // Without a reading the service takes the address the call came from.
                body: { version: cloudVersion(), edition: cloudEdition(), ...(observedIpv4 ? { ipv4: observedIpv4 } : {}) },
                credential,
                schema: heartbeatResponseSchema
            });
            status = {
                ...status,
                lastHeartbeatAt: now,
                nextHeartbeatAt: now + keepAliveDelayMs(answer.heartbeatIntervalSeconds, Math.random()),
                retryAt: null,
                failures: 0,
                error: null,
                intervalSeconds: answer.heartbeatIntervalSeconds,
                ipv4: answer.addresses.ipv4,
                ipv6: answer.addresses.ipv6,
                published: answer.published
            };
        } catch (error) {
            return failPass(link, status, error, now);
        }
    }

    if (reason === "first" || status.viewReadAt === null || now - status.viewReadAt > VIEW_REFRESH_MS) {
        try {
            const view = await cloudCall({ method: "GET", path: "/instance", credential, schema: instanceViewSchema });
            status = {
                ...status,
                plan: view.plan,
                warnings: view.warnings,
                suspended: view.status === "suspended" ? view.suspendedReason?.trim() || "Suspended." : null,
                games: view.minecraft,
                viewReadAt: now
            };
            // A rename in the account moves the instance; follow it.
            if (view.hostname && view.name && view.hostname !== link.hostname) {
                await Store.writeLink({ ...link, name: view.name, hostname: view.hostname });
                await republish();
            }
        } catch (error) {
            if (error instanceof CloudApiError && error.code === "revoked") return failPass(link, status, error, now);
            // Not on every pass while the service is unwell: again in a quarter of an hour.
            status = { ...status, viewReadAt: now - VIEW_REFRESH_MS + 15 * 60_000 };
        }
    }

    const hostname = (await Store.readLink())?.hostname ?? link.hostname;

    if (status.published && !status.suspended) status = await syncGames(credential, status, now);

    let certificate: CloudPassResult["certificate"] = "current";
    if (!status.suspended) {
        const expiresAt = await cloudCertificateExpiry(hostname);
        if (certificateDue({ now, expiresAt, retryAt: status.certRetryAt })) {
            // Written first: an order takes a while, and the screen should say so.
            await Store.writeStatus(status);
            try {
                await orderCloudCertificate(credential, hostname);
                status = { ...status, certFailures: 0, certRetryAt: null, certError: null };
                certificate = "ordered";
                await republish();
            } catch (error) {
                const failures = status.certFailures + 1;
                const message = error instanceof Error ? error.message : "The certificate order failed.";
                console.error("polaris: the Polaris Cloud certificate order failed:", message);
                status = {
                    ...status,
                    certFailures: failures,
                    certRetryAt: certificateRetryAt(now, failures, Math.random()),
                    certError: Store.problem(error instanceof CloudApiError ? error.code : "order", message, now)
                };
                certificate = "failed";
            }
        }
    }

    await Store.writeStatus(status);
    return { heartbeat: reason, certificate };
}

async function failPass(link: Store.StoredLink, status: Store.CloudStatus, error: unknown, now: number): Promise<CloudPassResult> {
    if (error instanceof CloudApiError && error.code === "revoked") {
        await Store.writeLink({ ...link, revoked: true });
        await Store.writeStatus({ ...status, error: Store.problem("revoked", error.message, now), published: false });
        await removeCloudCertificate();
        await republish();
        return { error: "revoked" };
    }
    const failures = status.failures + 1;
    const code = error instanceof CloudApiError ? error.code : "unavailable";
    await Store.writeStatus({
        ...status,
        failures,
        retryAt: now + backoffMs(failures, Math.random()),
        error: Store.problem(code, sentence(error, "Polaris Cloud could not be reached. It is tried again shortly."), now)
    });
    return { error: code };
}

async function syncGames(credential: CloudCredential, status: Store.CloudStatus, now: number): Promise<Store.CloudStatus> {
    const games = await localCloudGames().catch(() => null);
    if (!games) return status;
    const hash = gamesHash(games);
    if (hash === status.gamesHash) return status;
    try {
        const answer = await cloudCall({
            method: "PUT",
            path: "/instance/games",
            body: { minecraft: games },
            credential,
            schema: gamesResponseSchema
        });
        return { ...status, games: answer.minecraft, gamesHash: hash, gamesError: null };
    } catch (error) {
        const transient = error instanceof CloudApiError && error.transient;
        // A refusal for this list (over the plan) is not retried until the list changes.
        return {
            ...status,
            gamesHash: transient ? status.gamesHash : hash,
            gamesError: Store.problem(error instanceof CloudApiError ? error.code : "unavailable", sentence(error, "The game servers could not be published."), now)
        };
    }
}

// ---------------------------------------------------------------------------
// What the screen shows
// ---------------------------------------------------------------------------

export type CloudState = "unlinked" | "pending" | "linked" | "revoked";

export interface CloudView {
    readonly state: CloudState;
    readonly edition: CloudEdition;
    readonly pending: { readonly authorizeUrl: string; readonly expiresAt: string; readonly redirect: boolean } | null;
    readonly hostname: string | null;
    readonly linkedAt: string | null;
    readonly plan: string | null;
    readonly published: boolean;
    readonly suspended: string | null;
    readonly addresses: { readonly ipv4: string | null; readonly ipv6: string | null };
    readonly lastHeartbeatAt: string | null;
    readonly error: Store.CloudProblem | null;
    readonly warnings: Store.CloudStatus["warnings"];
    readonly certificate: { readonly expiresAt: string | null; readonly error: Store.CloudProblem | null; readonly retryAt: string | null };
    /** Whether the Game servers app is installed; without it the card says nothing about games. */
    readonly gamesApp: boolean;
    readonly games: { readonly label: string; readonly port: number; readonly hostname: string | null }[];
    readonly gamesError: Store.CloudProblem | null;
}

const iso = (value: number | null): string | null => (value === null ? null : new Date(value).toISOString());

export async function cloudView(): Promise<CloudView> {
    const [link, pending, status, gamesApp] = await Promise.all([
        Store.readLink(),
        Store.readPending(),
        Store.readStatus(),
        gamesAppInstalled()
    ]);
    const livePending = pending && Date.parse(pending.expiresAt) > Date.now() ? pending : null;
    // A link started again after the account unlinked this one is pending, not revoked.
    const state: CloudState =
        link && !link.revoked ? "linked" : livePending ? "pending" : link ? "revoked" : "unlinked";
    const expiresAt = link && !link.revoked ? await cloudCertificateExpiry(link.hostname) : null;
    return {
        state,
        edition: cloudEdition(),
        pending: livePending
            ? { authorizeUrl: livePending.authorizeUrl, expiresAt: livePending.expiresAt, redirect: livePending.redirect }
            : null,
        hostname: link?.hostname ?? null,
        linkedAt: link?.linkedAt ?? null,
        plan: status.plan,
        published: status.published,
        suspended: status.suspended,
        addresses: { ipv4: status.ipv4, ipv6: status.ipv6 },
        lastHeartbeatAt: iso(status.lastHeartbeatAt),
        error: status.error,
        warnings: status.warnings,
        certificate: { expiresAt: iso(expiresAt), error: status.certError, retryAt: iso(status.certRetryAt) },
        gamesApp,
        games: status.games,
        gamesError: status.gamesError
    };
}
