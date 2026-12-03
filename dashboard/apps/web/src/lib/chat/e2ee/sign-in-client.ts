/**
 * The browser half of the OPAQUE password sign-in and of the adoption that
 * moves an existing account onto it (docs/chat-e2ee-phase1.md).
 *
 * Called by the sign-in form when the server rendered it with the password
 * lock on; with the kill switch the form loads it only to retry a password the
 * old route refused (`signInWithOpaque` alone, never the adoption), for the
 * accounts whose password was set over OPAQUE and exists nowhere else.
 *
 * Neither function can make a sign-in fail or slow it down by more than one
 * Argon2id run. `signInWithOpaque` returns null for anything short of a
 * session - a wrong password, an account not moved yet, a worker that did not
 * start, a network error - and the form then signs in the old way. Everything
 * after the session exists (the adoption, opening or sealing the account key)
 * is queued here in the background and never awaited by the form: the
 * redirect does not wait for it, it swallows every failure, and the next
 * sign-in tries again. Every Argon2id runs in the password worker.
 */

import type { SignInBody } from "@/lib/chat/e2ee/schemas";
import { captchaProof } from "@/lib/captcha/client";
import { CAPTCHA_HEADER } from "@/lib/captcha/shared";
import type { PasswordKsfVersion } from "@polaris/chat-crypto/password-lock";
import { preloadPasswordLock, settleAfterPassword } from "@/lib/chat/e2ee/account-key-client";
import * as passwordLock from "@/lib/chat/e2ee/password-worker-client";

const ROUTE = "/api/e2ee/sign-in";
const PROVEN_OPS: ReadonlySet<SignInBody["op"]> = new Set(["sign-in-start", "verify-start", "adopt-finish"]);

async function post<T>(body: SignInBody): Promise<T | null> {
    try {
        // The steps the server holds to the sign-in check (handlers.ts `captchaRefused`).
        const proof = PROVEN_OPS.has(body.op) && "email" in body ? await captchaProof(body.email) : null;
        const response = await fetch(ROUTE, {
            method: "POST",
            headers: { "content-type": "application/json", ...(proof ? { [CAPTCHA_HEADER]: proof } : {}) },
            credentials: "same-origin",
            body: JSON.stringify(body)
        });
        if (response.status === 403 && PROVEN_OPS.has(body.op)) {
            const answer = (await response.json().catch(() => null)) as { error?: unknown } | null;
            if (answer?.error === "captcha") checkRefusedAt = Date.now();
        }
        return response.ok ? ((await response.json()) as T) : null;
    } catch {
        return null;
    }
}

let checkRefusedAt = 0;

/**
 * Whether the sign-in check refused the last OPAQUE sign-in this tab tried,
 * rather than the password: the form then says so instead of "wrong password".
 */
export function refusedByCheck(): boolean {
    return Date.now() - checkRefusedAt < 60_000;
}

interface Started {
    readonly loginId: string;
    readonly loginResponse: string;
    readonly userId: string;
    /** The record's key-stretching profile; absent from a host that predates v2. */
    readonly ksfVersion?: PasswordKsfVersion;
}

interface ReleasedLock {
    readonly akVersion: number;
    readonly envelope: string;
}

/** Accounts this browser has seen sign in over OPAQUE, by a hash of the address. */
const ON_OPAQUE_KEY = "polaris.e2ee.on-opaque";
const MAX_REMEMBERED = 20;

async function addressTag(email: string): Promise<string> {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(email.trim().toLowerCase()));
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function remembered(): string[] {
    try {
        const parsed: unknown = JSON.parse(window.localStorage.getItem(ON_OPAQUE_KEY) ?? "[]");
        return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === "string") : [];
    } catch {
        return [];
    }
}

async function rememberOnOpaque(email: string): Promise<void> {
    try {
        const tag = await addressTag(email);
        const kept = [tag, ...remembered().filter((entry) => entry !== tag)].slice(0, MAX_REMEMBERED);
        window.localStorage.setItem(ON_OPAQUE_KEY, JSON.stringify(kept));
    } catch {
        // Storage off: the server still refuses a clear password for such an account.
    }
}

/**
 * Whether this browser has seen the account sign in over OPAQUE. The sign-in
 * form then never falls back to sending the password itself (VULN-0057): a
 * server that pretended not to know the account would otherwise be handed it.
 */
export async function knownOnOpaque(email: string): Promise<boolean> {
    try {
        return remembered().includes(await addressTag(email));
    } catch {
        return false;
    }
}

/** The background work after a sign-in, one job after another. */
let queue: Promise<unknown> = Promise.resolve();

function inBackground(job: () => Promise<unknown>): Promise<void> {
    const next = queue.then(job).then(
        () => undefined,
        () => undefined
    );
    queue = next;
    return next;
}

/** Settles once every queued background job has. For tests and the sign-out path. */
export function backgroundIdle(): Promise<void> {
    return queue.then(() => undefined);
}

/**
 * Sign in over OPAQUE: one Argon2id run, in the worker. Returns whether a second
 * factor is still owed, or null when the old password sign-in should run
 * instead. With a full session, the account key is settled in the background.
 */
export async function signInWithOpaque(
    email: string,
    password: string,
    onStretching?: () => void
): Promise<{ challenged: boolean } | null> {
    checkRefusedAt = 0;
    // The key is opened with it after the session exists, while the page moves on.
    preloadPasswordLock();
    try {
        const started = await passwordLock.startPasswordLogin(password);
        const step = await post<Started>({
            op: "sign-in-start",
            email,
            startLoginRequest: started.startLoginRequest
        });
        if (!step) return null;
        onStretching?.();
        const finished = await passwordLock.finishPasswordLogin({
            state: started.state,
            loginResponse: step.loginResponse,
            password,
            userId: step.userId,
            ksfVersion: step.ksfVersion
        });
        const done = await post<{ challenged: boolean; passwordLock: ReleasedLock | null }>({
            op: "sign-in-finish",
            loginId: step.loginId,
            finishLoginRequest: finished.finishLoginRequest
        });
        if (!done) return null;
        void rememberOnOpaque(email);
        // The released envelope opens with this login's own lock key, so the
        // usual case needs no second login at all.
        if (done.challenged !== true)
            void inBackground(() =>
                settleAfterPassword(password, {
                    lockKey: finished.lockKey,
                    userId: step.userId,
                    lock: done.passwordLock
                })
            );
        return { challenged: done.challenged === true };
    } catch {
        return null;
    }
}

/**
 * Move the account onto OPAQUE, right after the old password sign-in accepted
 * this password: register a record, then prove it with a full login before the
 * server will ever sign in with it. With a full session already issued, the
 * account key is then settled on the adopted record. Never throws.
 */
export async function adoptOpaque(email: string, password: string, fullSession = false): Promise<boolean> {
    const adopted = await adopt(email, password);
    if (adopted) void rememberOnOpaque(email);
    if (adopted && fullSession) await settleAfterPassword(password, null);
    return adopted;
}

/** `adoptOpaque` queued behind the sign-in, so the redirect never waits for it. */
export function adoptInBackground(email: string, password: string, fullSession: boolean): Promise<void> {
    preloadPasswordLock();
    return inBackground(() => adoptOpaque(email, password, fullSession));
}

/**
 * After the second factor was answered: settle the account key with the held
 * password, once any adoption queued by the sign-in has finished.
 */
export function settleInBackground(password: string): Promise<void> {
    preloadPasswordLock();
    return inBackground(() => settleAfterPassword(password, null));
}

async function adopt(email: string, password: string): Promise<boolean> {
    try {
        const registration = await passwordLock.startPasswordRegistration(password);
        const answered = await post<{ userId: string; registrationResponse: string }>({
            op: "adopt-start",
            email,
            registrationRequest: registration.registrationRequest
        });
        if (!answered) return false;
        const made = await passwordLock.finishPasswordRegistration({
            state: registration.state,
            registrationResponse: answered.registrationResponse,
            password,
            userId: answered.userId
        });
        const stored = await post<{ stored: boolean }>({
            op: "adopt-finish",
            email,
            password,
            registrationRecord: made.registrationRecord,
            ksfVersion: made.ksfVersion
        });
        if (!stored) return false;

        const login = await passwordLock.startPasswordLogin(password);
        const step = await post<Started>({ op: "verify-start", email, startLoginRequest: login.startLoginRequest });
        if (!step) return false;
        const finished = await passwordLock.finishPasswordLogin({
            state: login.state,
            loginResponse: step.loginResponse,
            password,
            userId: step.userId,
            ksfVersion: step.ksfVersion
        });
        const verified = await post<{ verified: boolean }>({
            op: "verify-finish",
            loginId: step.loginId,
            finishLoginRequest: finished.finishLoginRequest
        });
        return verified?.verified === true;
    } catch {
        return false;
    }
}
