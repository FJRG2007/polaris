/**
 * The two end-to-end encryption routes, as plain functions over a Request so
 * the tests drive exactly what the route files serve.
 *
 * `/api/e2ee/sign-in` runs before there is a session: the OPAQUE sign-in, and
 * the adoption that moves an account onto OPAQUE right after a password sign-in
 * succeeded. `/api/e2ee/keys` needs a session and only ever touches the
 * signed-in account's own rows.
 *
 * Both answer 404 while their switch is off (`passwordLockEnabled()` for the
 * password lock, `accountKeysServed()` for the passkey locks) - nothing about
 * them exists then - with one exception that keeps the kill switch from ever
 * locking anybody out: an account already on OPAQUE (a verified record for its
 * current password) keeps signing in, proving and setting its password over
 * OPAQUE whatever the switch says. Its password may exist nowhere else - one set
 * over OPAQUE leaves no usable hash. The switch only stops moving accounts that
 * are not on it yet. Refusals are one fixed body whatever the cause; internals
 * are logged, never returned.
 */

import { auth } from "@/lib/auth";
import * as keys from "./account-keys";
import * as rotation from "./account-key-rotation";
import * as handover from "./device-handover";
import { passwordLockEnabled } from "./flag";
// Served while sealed chat is, and while encrypted Drive is: its key is sealed under the account key.
import { accountKeysServed } from "@/lib/drive/e2ee/service";
import { NextResponse } from "next/server";
import { setOwnedResponseCookie, stemmedHeaders, transportOf } from "@/lib/host-cookies";
import * as opaque from "./opaque-service";
import { backgroundUser, passwordGateSession } from "@/lib/session";
import { clientIp } from "@/lib/request-context";
import { signInWithOpaque } from "@polaris/auth";
import { keysBody, signInBody } from "./schemas";
import type { KeysBody } from "./schemas";
import { rateLimit } from "@/lib/rate-limit-service";
import { stepUpGranted } from "@/lib/step-up-grant";

const WINDOW_MS = 15 * 60 * 1000;
const PER_ACCOUNT = 10;
const PER_ADDRESS = 60;

let decoyHash: Promise<string> | null = null;

const NOT_FOUND = { error: "Not found" } as const;
const REFUSED = { error: "refused" } as const;

function json(body: unknown, status = 200): NextResponse {
    return NextResponse.json(body, { status, headers: { "cache-control": "no-store" } });
}

/**
 * The body, only when sent as JSON. A cross-site form or `text/plain` fetch can
 * post without a preflight; `application/json` cannot, so insisting on it is
 * what keeps another site from driving these routes with the visitor's cookies
 * (or signing the visitor into an account the attacker proved).
 */
async function readBody(request: Request): Promise<unknown> {
    const type = request.headers.get("content-type") ?? "";
    if (!/^application\/json(;|$)/i.test(type.trim())) return null;
    try {
        return await request.json();
    } catch {
        return null;
    }
}

function bytes(value: string): Uint8Array {
    return new Uint8Array(Buffer.from(value, "base64url"));
}

function text(value: Uint8Array): string {
    return Buffer.from(value).toString("base64url");
}

/** Both limits must allow it; the first that refuses answers. */
async function limited(keysToCount: readonly [string, number][]): Promise<NextResponse | null> {
    const results = await Promise.all(keysToCount.map(([key, limit]) => rateLimit(key, limit, WINDOW_MS)));
    const refused = results.find((result) => !result.ok);
    return refused ? json({ error: "tooMany", retryAfterMs: refused.retryAfterMs }, 429) : null;
}

async function addressKey(): Promise<string> {
    return (await clientIp()) ?? "unknown";
}

/** Store the password envelope sent with a successful finish, for that account. */
async function storePasswordLock(
    userId: string,
    lock: { akVersion: number; envelope: string } | undefined
): Promise<void> {
    if (!lock) return;
    // The password lock of a rotation in progress waits beside it until the commit.
    if (await rotation.putPendingPasswordLock(userId, lock.akVersion, bytes(lock.envelope))) return;
    await keys.putLock(userId, {
        kind: "password",
        lockId: keys.PASSWORD_LOCK_ID,
        akVersion: lock.akVersion,
        envelope: bytes(lock.envelope)
    });
}

async function releasedEnvelope(userId: string): Promise<{ akVersion: number; envelope: string } | null> {
    const found = await keys.passwordEnvelope(userId);
    return found ? { akVersion: found.akVersion, envelope: text(found.envelope) } : null;
}

/**
 * The sign-in check (docs/auth-captcha.md) on every step that tests a password
 * before there is a session: the sign-in and verify starts (each guess needs
 * one) and the adopt finish (it compares the typed password). Lazily imported:
 * it reaches the database.
 */
async function captchaRefused(request: Request, address: string, email: string): Promise<NextResponse | null> {
    const { checkCaptcha } = await import("@/lib/captcha/guard");
    const { CAPTCHA_HEADER, decodeProof } = await import("@/lib/captcha/shared");
    const proof = decodeProof(request.headers.get(CAPTCHA_HEADER));
    const verdict = await checkCaptcha({ proof, ip: address === "unknown" ? null : address, identifier: email });
    return verdict.ok ? null : json({ error: "captcha", reason: verdict.reason }, 403);
}

export async function handleSignIn(request: Request): Promise<Response> {
    const parsed = signInBody.safeParse(await readBody(request));
    // With the kill switch the sign-in itself stays, for the accounts already on
    // OPAQUE: a start for any other address runs against no record (as it does
    // for an unknown one) and can never finish. Moving an account (adopt,
    // verify) is what the switch stops.
    const signingIn = parsed.success && (parsed.data.op === "sign-in-start" || parsed.data.op === "sign-in-finish");
    if (!passwordLockEnabled() && !signingIn) return json(NOT_FOUND, 404);
    if (!parsed.success) return json({ error: "invalid" }, 400);
    const body = parsed.data;
    const address = await addressKey();
    try {
        switch (body.op) {
            case "sign-in-start":
            case "verify-start": {
                const unproven = await captchaRefused(request, address, body.email);
                if (unproven) return unproven;
                const refusal = await limited([
                    [`e2ee-sign-in-address:${address}`, PER_ADDRESS],
                    [`e2ee-sign-in:${body.email}`, PER_ACCOUNT]
                ]);
                if (refusal) return refusal;
                void opaque.sweepLogins().catch(() => undefined);
                const identity = await opaque.identityFor(body.email);
                const started = await opaque.startLogin(
                    identity,
                    body.op === "sign-in-start" ? "sign-in" : "verify",
                    body.startLoginRequest
                );
                return json({ ...started, userId: identity.userId });
            }
            case "sign-in-finish": {
                const proved = await opaque.finishLogin(body.loginId, "sign-in", body.finishLoginRequest);
                const issued = await signInWithOpaque(auth, proved.userId, stemmedHeaders(request.headers));
                // The envelope only with a full session: an account with a second
                // factor armed gets it from the unlock after answering the
                // challenge, so the password alone never yields it.
                const response = json({
                    challenged: issued.challenged,
                    passwordLock: issued.challenged ? null : await releasedEnvelope(proved.userId)
                });
                for (const cookie of issued.cookies)
                    setOwnedResponseCookie(response, transportOf(request), cookie.name, cookie.value, cookie.options);
                return response;
            }
            case "adopt-start": {
                const refusal = await limited([
                    [`e2ee-sign-in-address:${address}`, PER_ADDRESS],
                    [`e2ee-adopt:${body.email}`, PER_ACCOUNT]
                ]);
                if (refusal) return refusal;
                const identity = await opaque.identityFor(body.email);
                return json({
                    userId: identity.userId,
                    registrationResponse: await opaque.registrationResponse(
                        identity.userId,
                        body.registrationRequest
                    )
                });
            }
            case "adopt-finish": {
                // It checks the typed password against the stored one, so it
                // is held to the same sign-in check as a sign-in.
                const unproven = await captchaRefused(request, address, body.email);
                if (unproven) return unproven;
                const refusal = await limited([
                    [`e2ee-sign-in-address:${address}`, PER_ADDRESS],
                    [`e2ee-adopt:${body.email}`, PER_ACCOUNT]
                ]);
                if (refusal) return refusal;
                const identity = await opaque.identityFor(body.email);
                const hash = identity.known ? await opaque.credentialHash(identity.userId) : null;
                const context = await auth.$context;
                // An address with no password still pays for one verification,
                // so the time taken does not say which addresses have one.
                decoyHash ??= context.password.hash("polaris-decoy-password");
                const matches = await context.password.verify({
                    hash: hash ?? (await decoyHash),
                    password: body.password
                });
                if (!hash || !matches) return json(REFUSED, 401);
                await opaque.storePendingRecord(identity.userId, hash, body.registrationRecord, body.ksfVersion);
                return json({ stored: true });
            }
            case "verify-finish": {
                const proved = await opaque.finishLogin(body.loginId, "verify", body.finishLoginRequest);
                const verified = await opaque.markVerified(proved.userId, proved.recordDigest);
                // No envelope either way: this runs before any second factor was
                // answered, and the password lock is sealed from the unlock.
                return json({ verified });
            }
        }
    } catch (caught) {
        if (caught instanceof opaque.OpaqueRefusal) return json(REFUSED, 401);
        console.error("polaris: an end-to-end encryption sign-in step failed:", caught);
        return json(REFUSED, 401);
    }
}

/**
 * `/api/e2ee/keys` for a request without a cleared session. The one thing it
 * serves is `proof-start` for a session held at a gate whose own screen checks
 * the password (the idle lock, an owed second factor or security key -
 * `passwordGateSession`), so that screen can send a proof instead of the
 * password it already accepts. Only for an account already on OPAQUE (it has no
 * state call to ask first; anything else answers as the route always did and the
 * screen falls back to the typed password), counted per account and per address
 * as a sign-in is, and bound to that session: the finish is spent by that
 * screen's own action and unlocks nothing else. Every other op, and every other
 * kind of session, gets exactly the answer it got before.
 */
async function handleGatedProof(request: Request, switchedOn: boolean): Promise<Response> {
    // i18n-ignore: a status body no screen shows
    const refused = switchedOn ? json({ error: "Unauthorized" }, 401) : json(NOT_FOUND, 404);
    const parsed = keysBody.safeParse(await readBody(request));
    if (!parsed.success || parsed.data.op !== "proof-start") return refused;
    const body = parsed.data;
    const gated = await passwordGateSession();
    if (!gated) return refused;
    try {
        if (!(await opaque.adopted(gated.id))) return json(NOT_FOUND, 404);
        const refusal = await limited([
            [`e2ee-proof:${gated.id}`, PER_ACCOUNT],
            [`e2ee-proof-address:${await addressKey()}`, PER_ADDRESS]
        ]);
        if (refusal) return refusal;
        const started = await opaque.startLogin(
            { userId: gated.id, known: true },
            "proof",
            body.startLoginRequest,
            gated.sessionId
        );
        return json({ ...started, userId: gated.id });
    } catch (caught) {
        if (!(caught instanceof opaque.OpaqueRefusal)) console.error("polaris: a gated password proof failed:", caught);
        return json(REFUSED, 401);
    }
}

/**
 * Which switch an account-key operation sits behind: the passkey PRF locks stay
 * with chat encryption's internal flag, everything the password lock needs
 * (reading the state, creating the key, the OPAQUE unlock) with the password
 * lock's own.
 */
async function opEnabled(op: KeysBody["op"], onOpaque: boolean): Promise<boolean> {
    if (
        op === "put-passkey-lock" ||
        op === "delete-passkey-lock" ||
        op === "put-recovery-code" ||
        op === "recovery-code-envelope" ||
        op === "rotate-start" ||
        op === "rotate-commit" ||
        op === "rotation-state" ||
        op === "generations" ||
        op.startsWith("handover-") ||
        op === "device-trust" ||
        op === "set-device-trust"
    )
        return await accountKeysServed();
    return passwordLockEnabled() || (await accountKeysServed()) || onOpaque;
}

type HandoverBody = Extract<KeysBody, { op: `handover-${string}` | "device-trust" | "set-device-trust" }>;

function isHandoverOp(body: KeysBody): body is HandoverBody {
    return body.op.startsWith("handover-") || body.op === "device-trust" || body.op === "set-device-trust";
}

/** How many hand-over requests an account may open in a window: a reload keeps its request, so this is generous. */
const HANDOVER_REQUESTS: readonly [number, number] = [20, 10 * 60_000];

/**
 * New devices of an account (`device-handover.ts`). Every op is about the
 * session's own account, from a session of its own.
 */
async function handleHandover(user: { id: string; sessionId: string }, body: HandoverBody): Promise<Response> {
    try {
        switch (body.op) {
            case "handover-request": {
                const limit = await rateLimit(`e2ee-handover:${user.id}`, HANDOVER_REQUESTS[0], HANDOVER_REQUESTS[1]);
                if (!limit.ok) return json({ error: "tooMany", retryAfterMs: limit.retryAfterMs }, 429);
                const opened = await handover.openRequest(user.id, user.sessionId, body.newDeviceId, bytes(body.publicKey));
                return json({ requestId: opened.requestId, otherSessions: opened.otherSessions, trust: await trustView(user.id) });
            }
            case "handover-delivery":
                return json(await handover.delivery(user.id, user.sessionId, body.requestId));
            case "handover-pending": {
                const [requests, added] = await Promise.all([handover.pending(user.id, user.sessionId), handover.added(user.id, user.sessionId)]);
                return json({
                    trust: await trustView(user.id),
                    requests: requests.map((entry) => ({
                        requestId: entry.requestId,
                        newDeviceId: entry.newDeviceId,
                        publicKey: text(entry.publicKey),
                        origin: entry.origin,
                        createdAt: entry.createdAt.toISOString()
                    })),
                    added: added.map((entry) => ({ requestId: entry.requestId, origin: entry.origin, answeredAt: entry.answeredAt.toISOString() }))
                });
            }
            case "handover-answer":
                await handover.answer(user.id, user.sessionId, body.requestId, body.transfer, body.confirmedCode);
                return json({ ok: true });
            case "handover-deny":
                await handover.deny(user.id, user.sessionId, body.requestId);
                return json({ ok: true });
            case "handover-remove":
                await handover.remove(user.id, user.sessionId, body.requestId);
                return json({ ok: true });
            case "handover-keep":
                await handover.keep(user.id, user.sessionId, body.requestId);
                return json({ ok: true });
            case "device-trust":
                return json({ trust: await trustView(user.id) });
            case "set-device-trust":
                await handover.setDeviceTrust(user.id, { mode: body.mode, revision: body.revision, akVersion: body.akVersion, signature: bytes(body.signature) });
                return json({ ok: true, trust: await trustView(user.id) });
        }
    } catch (caught) {
        if (caught instanceof handover.HandoverRefusal) return json({ error: caught.reason }, 409);
        throw caught;
    }
}

/** The stored mode as the devices check it, or null when the account never chose. */
async function trustView(userId: string): Promise<{ mode: string; revision: number; akVersion: number; signature: string } | null> {
    const stored = await handover.deviceTrust(userId);
    return stored && { mode: stored.mode, revision: stored.revision, akVersion: stored.akVersion, signature: text(stored.signature) };
}

export async function handleKeys(request: Request): Promise<Response> {
    const switchedOn = passwordLockEnabled() || (await accountKeysServed());
    const user = await backgroundUser();
    // With every switch off, the route exists only for an account already on
    // OPAQUE (its password may live nowhere else); the rest get the 404 as before.
    if (!user) return handleGatedProof(request, switchedOn);
    // An administrator viewing as somebody gets none of it (VULN-0067): every op either
    // writes this account's keys or hands out its sealed envelopes.
    if (user.viewingAs) return json(REFUSED, 403);
    const onOpaque = !switchedOn ? await opaque.adopted(user.id) : false;
    if (!switchedOn && !onOpaque) return json(NOT_FOUND, 404);
    const parsed = keysBody.safeParse(await readBody(request));
    if (!parsed.success) return json({ error: "invalid" }, 400);
    const body = parsed.data;
    if (!(await opEnabled(body.op, onOpaque))) return json(NOT_FOUND, 404);
    try {
        if (isHandoverOp(body)) return await handleHandover(user, body);
        switch (body.op) {
            case "state": {
                const state = await keys.accountKeyState(user.id);
                return json({
                    userId: user.id,
                    accountKey: state && {
                        akVersion: state.akVersion,
                        signPublicKey: text(state.signPublicKey),
                        hpkePublicKey: text(state.hpkePublicKey),
                        hasPasswordLock: state.hasPasswordLock,
                        hasRecoveryCode: state.hasRecoveryCode,
                        passkeyLocks: state.passkeyLocks.map((lock) => ({
                            lockId: lock.lockId,
                            akVersion: lock.akVersion,
                            envelope: text(lock.envelope)
                        }))
                    },
                    adopted: await opaque.adopted(user.id),
                    // What a new password must not be built from, for the rules
                    // the browser checks before registering one.
                    identity: { name: user.name, email: user.email }
                });
            }
            case "create-account-key": {
                const created = await keys.createAccountKey(user.id, {
                    akVersion: body.akVersion,
                    signPublicKey: bytes(body.signPublicKey),
                    hpkePublicKey: bytes(body.hpkePublicKey)
                });
                return created ? json({ created }) : json({ error: "exists" }, 409);
            }
            case "put-passkey-lock": {
                const stored = await keys.putLock(user.id, {
                    kind: "passkey-prf",
                    lockId: body.lockId,
                    akVersion: body.akVersion,
                    envelope: bytes(body.envelope)
                });
                return stored ? json({ stored }) : json({ error: "stale" }, 409);
            }
            case "put-recovery-code": {
                const stored = await keys.putLock(user.id, {
                    kind: "recovery-code",
                    lockId: keys.RECOVERY_CODE_LOCK_ID,
                    akVersion: body.akVersion,
                    envelope: bytes(body.envelope)
                });
                return stored ? json({ stored }) : json({ error: "stale" }, 409);
            }
            case "recovery-code-envelope": {
                const lock = await keys.recoveryCodeEnvelope(user.id);
                return json({ lock: lock && { akVersion: lock.akVersion, envelope: text(lock.envelope) } });
            }
            case "rotate-start": {
                const refusal = await limited([[`e2ee-rotate:${user.id}`, PER_ACCOUNT]]);
                if (refusal) return refusal;
                // A stolen device that holds the key could otherwise rotate it to one only it
                // keeps and leave its owner's other devices behind: the same "confirm it is you
                // first" as every other device move (Account > Sessions). The commit needs no
                // second proof - it only finishes a start that had one.
                if (!(await stepUpGranted(user.id, user.sessionId, "device-security"))) return json({ error: "step-up" }, 403);
                const result = await rotation.startRotation(user.id, {
                    fromVersion: body.fromVersion,
                    toVersion: body.toVersion,
                    signPublicKey: bytes(body.signPublicKey),
                    hpkePublicKey: bytes(body.hpkePublicKey),
                    sealedUnderNext: bytes(body.sealedUnderNext),
                    handoverSignature: bytes(body.handoverSignature),
                    drive: body.drive && {
                        dkVersion: body.drive.dkVersion,
                        signPublicKey: bytes(body.drive.signPublicKey),
                        hpkePublicKey: bytes(body.drive.hpkePublicKey),
                        envelope: bytes(body.drive.envelope),
                        rootEnvelope: bytes(body.drive.rootEnvelope),
                        sealedUnderNext: bytes(body.drive.sealedUnderNext)
                    }
                });
                return result === "started" ? json({ started: true }) : json({ error: result }, 409);
            }
            case "rotate-commit": {
                const result = await rotation.commitRotation(user.id, { toVersion: body.toVersion, confirmation: bytes(body.confirmation) });
                return result === "committed" ? json({ committed: true }) : json({ error: result }, 409);
            }
            case "rotation-state": {
                const [pending, requested] = await Promise.all([rotation.pendingRotation(user.id), rotation.rotationRequested(user.id)]);
                return json({
                    requested,
                    pending: pending && {
                        toVersion: pending.toVersion,
                        signPublicKey: text(pending.signPublicKey),
                        hpkePublicKey: text(pending.hpkePublicKey),
                        hasPasswordLock: pending.hasPasswordLock
                    }
                });
            }
            case "generations": {
                const found = await rotation.generations(user.id);
                return json({
                    account: found.account.map((g) => ({
                        akVersion: g.akVersion,
                        signPublicKey: text(g.signPublicKey),
                        hpkePublicKey: text(g.hpkePublicKey),
                        sealedUnderNext: text(g.sealedUnderNext),
                        handoverSignature: text(g.handoverSignature)
                    })),
                    drive: found.drive.map((g) => ({
                        dkVersion: g.dkVersion,
                        signPublicKey: text(g.signPublicKey),
                        hpkePublicKey: text(g.hpkePublicKey),
                        rootEnvelope: text(g.rootEnvelope),
                        rootSignature: g.rootSignature ? text(g.rootSignature) : null,
                        sealedUnderNext: text(g.sealedUnderNext)
                    }))
                });
            }
            case "delete-passkey-lock": {
                await keys.deletePasskeyLock(user.id, body.lockId);
                return json({ deleted: true });
            }
            case "unlock-start": {
                const refusal = await limited([[`e2ee-unlock:${user.id}`, PER_ACCOUNT]]);
                if (refusal) return refusal;
                const started = await opaque.startLogin(
                    { userId: user.id, known: true },
                    "unlock",
                    body.startLoginRequest
                );
                return json({ ...started, userId: user.id });
            }
            case "proof-start": {
                // An account not on OPAQUE has no record a proof could match: a
                // start would only hand out a decoy whose finish reads as a wrong
                // password, so the form is told to send the password instead.
                if (!(await opaque.adopted(user.id))) return json(NOT_FOUND, 404);
                const refusal = await limited([[`e2ee-proof:${user.id}`, PER_ACCOUNT]]);
                if (refusal) return refusal;
                const started = await opaque.startLogin(
                    { userId: user.id, known: true },
                    "proof",
                    body.startLoginRequest,
                    user.sessionId
                );
                return json({ ...started, userId: user.id });
            }
            case "set-start": {
                const refusal = await limited([[`e2ee-set:${user.id}`, PER_ACCOUNT]]);
                if (refusal) return refusal;
                return json({
                    userId: user.id,
                    registrationResponse: await opaque.registrationResponse(user.id, body.registrationRequest)
                });
            }
            case "set-verify": {
                const refusal = await limited([[`e2ee-set:${user.id}`, PER_ACCOUNT]]);
                if (refusal) return refusal;
                const started = await opaque.startSetLogin(
                    user.id,
                    body.registrationRecord,
                    body.ksfVersion,
                    body.startLoginRequest,
                    user.sessionId
                );
                return json({ ...started, userId: user.id });
            }
            case "unlock-finish": {
                const proved = await opaque.finishLogin(
                    body.loginId,
                    "unlock",
                    body.finishLoginRequest,
                    user.id
                );
                await storePasswordLock(proved.userId, body.passwordLock);
                return json({ passwordLock: await releasedEnvelope(proved.userId) });
            }
            case "recovery-state":
            case "put-recovery-shares":
            case "recovery-own":
            case "recovery-open":
            case "recovery-inbox":
            case "recovery-approve":
            case "recovery-decline":
            case "recovery-complete":
            case "recovery-key-state":
            case "put-recovery-key":
            case "recovery-key-open":
            case "recovery-key-release":
            case "recovery-key-decline":
            case "recovery-key-work":
            case "recovery-key-seal":
            case "recovery-key-resplit":
            case "recovery-key-complete":
                // Organization recovery was removed: nobody but the participants opens a sealed chat.
                return json({ error: "retired" }, 410);
        }
    } catch (caught) {
        if (caught instanceof opaque.OpaqueRefusal) return json(REFUSED, 401);
        console.error("polaris: an end-to-end encryption key step failed:", caught);
        return json(REFUSED, 401);
    }
}

