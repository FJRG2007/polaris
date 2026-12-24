/**
 * Reading the session a request carries, with the rules every installed
 * Polaris already runs:
 *
 * - The `polaris.session_token` cookie is the stored `Session.token`, signed.
 *   No cookie, or one whose tag does not verify, is no session and changes
 *   nothing.
 * - A token with no row, or a row past `expiresAt`, is no session: the session
 *   cookies are ended and the row is deleted.
 * - A session renewed more than `updateAge` ago is renewed again: `expiresAt`
 *   moves to `expiresIn` from now and the cookie is written again for as long.
 *   Not when the caller asks for a read without renewal, and not for a browser
 *   that holds a valid `polaris.dont_remember`.
 * - A leftover `polaris.session_data` cookie, or its `.N` chunks, is ended on
 *   every read; nothing here writes it.
 *
 * The store is injected, so this runs over the database in the app and over a
 * map in tests.
 */

import { AuthError, ERROR_CODES } from "./errors.js";
import {
    authCookie,
    parseCookieHeader,
    readRequestCookies,
    readSignedCookie,
    SetCookieList,
    type AuthCookie
} from "./cookies.js";

export const SESSION_TOKEN_COOKIE = "session_token";
export const SESSION_DATA_COOKIE = "session_data";
export const DONT_REMEMBER_COOKIE = "dont_remember";

export interface SessionPolicy {
    /** Seconds a session lasts from its last renewal. */
    readonly expiresIn: number;
    /** Seconds between renewals. */
    readonly updateAge: number;
}

export interface StoredSession {
    readonly token: string;
    readonly expiresAt: Date;
}

export interface SessionStore<S extends StoredSession, U> {
    find(token: string): Promise<{ session: S; user: U } | null>;
    /** The row after the update, or null when it is gone. */
    renew(token: string, change: { expiresAt: Date; updatedAt: Date }): Promise<S | null>;
    remove(token: string): Promise<void>;
}

export interface SessionCookies {
    readonly sessionToken: AuthCookie;
    readonly sessionData: AuthCookie;
    readonly dontRemember: AuthCookie;
}

export function sessionCookies(policy: SessionPolicy): SessionCookies {
    return {
        sessionToken: authCookie(SESSION_TOKEN_COOKIE, { maxAge: policy.expiresIn }),
        sessionData: authCookie(SESSION_DATA_COOKIE, { maxAge: 300 }),
        dontRemember: authCookie(DONT_REMEMBER_COOKIE)
    };
}

/** Whether a session expiring at `expiresAt` is due for renewal at `now`. */
export function renewalDue(expiresAt: Date, now: Date, policy: SessionPolicy): boolean {
    return expiresAt.valueOf() - policy.expiresIn * 1000 + policy.updateAge * 1000 <= now.valueOf();
}

/** Whether a session expiring at `expiresAt` has ended by `now`. */
export function sessionEnded(expiresAt: Date, now: Date): boolean {
    return expiresAt < now;
}

export interface SessionReadInput<S extends StoredSession, U> {
    readonly cookieHeader: string | null;
    readonly secret: string;
    readonly policy: SessionPolicy;
    readonly store: SessionStore<S, U>;
    /** Read without renewing. */
    readonly disableRefresh?: boolean;
    readonly now?: () => Date;
}

export type SessionReadResult<S, U> = {
    /** The Set-Cookie lines the response must carry, in order. */
    readonly setCookies: string[];
} & (
    | { readonly status: "none" }
    | {
          readonly status: "active";
          readonly session: S;
          readonly user: U;
          readonly renewed: boolean;
      }
    /** Renewal found the row gone between the read and the write. */
    | { readonly status: "lost" }
);

function isChunkOf(cookie: string, name: string): boolean {
    if (!cookie.startsWith(`${name}.`)) return false;
    const suffix = cookie.slice(name.length + 1);
    const index = Number(suffix);
    return Number.isSafeInteger(index) && index >= 0 && String(index) === suffix;
}

/** The leftover `session_data` cookie and its chunks, in the order they were sent. */
function sessionDataNames(header: string, name: string): string[] {
    return [...parseCookieHeader(header).keys()].filter(
        (cookie) => cookie === name || isChunkOf(cookie, name)
    );
}

/** Whether the request holds a non-empty `session_data`, or any chunk of one. */
function heldSessionData(
    header: string,
    request: ReadonlyMap<string, string>,
    name: string
): boolean {
    if (request.get(name)) return true;
    return [...parseCookieHeader(header).keys()].some((cookie) => isChunkOf(cookie, name));
}

/**
 * The store failed partway through a read. Carries the Set-Cookie lines queued
 * before the failure, which still go out: a database hiccup answers 500 and
 * never ends the session cookie on its own.
 */
export class SessionStoreFailure extends Error {
    constructor(
        readonly setCookies: string[],
        cause: unknown
    ) {
        super("The session store failed", { cause });
        this.name = "SessionStoreFailure";
    }
}

/**
 * A session read as an endpoint answers it: a store failure is 500
 * `FAILED_TO_GET_SESSION` with the cookies already queued, and a session lost
 * to a concurrent end while it was being renewed is 401 `FAILED_TO_GET_SESSION`
 * with the session cookies ended.
 */
export async function readSessionOrFail<S extends StoredSession, U>(
    input: SessionReadInput<S, U>
): Promise<SessionReadResult<S, U> & { readonly status: "none" | "active" }> {
    let result: SessionReadResult<S, U>;
    try {
        result = await readSession(input);
    } catch (error) {
        if (!(error instanceof SessionStoreFailure)) throw error;
        throw withCookies(
            AuthError.of("INTERNAL_SERVER_ERROR", ERROR_CODES.FAILED_TO_GET_SESSION, error.cause),
            error.setCookies
        );
    }
    if (result.status === "lost") {
        throw withCookies(
            AuthError.of("UNAUTHORIZED", ERROR_CODES.FAILED_TO_GET_SESSION),
            result.setCookies
        );
    }
    return result;
}

function withCookies(error: AuthError, lines: readonly string[]): AuthError {
    for (const line of lines) error.headers.append("set-cookie", line);
    return error;
}

export async function readSession<S extends StoredSession, U>(
    input: SessionReadInput<S, U>
): Promise<SessionReadResult<S, U>> {
    const now = input.now ?? (() => new Date());
    const header = input.cookieHeader ?? "";
    const request = readRequestCookies(header);
    const names = sessionCookies(input.policy);
    const out = new SetCookieList();
    const endSessionData = () => {
        for (const name of sessionDataNames(header, names.sessionData.name)) {
            out.set(name, "", { ...names.sessionData.attributes, maxAge: 0 });
        }
    };
    const endSession = () => {
        out.expire(names.sessionToken);
        out.expire(names.sessionData);
        endSessionData();
        out.expire(names.dontRemember);
    };

    const guarded = async <T>(work: () => Promise<T>): Promise<T> => {
        try {
            return await work();
        } catch (error) {
            throw new SessionStoreFailure([...out.lines], error);
        }
    };

    const token = readSignedCookie(request, names.sessionToken.name, input.secret);
    if (heldSessionData(header, request, names.sessionData.name)) endSessionData();
    if (token.status !== "valid") return { status: "none", setCookies: out.lines };

    const dontRemember =
        readSignedCookie(request, names.dontRemember.name, input.secret).status === "valid";
    const found = await guarded(() => input.store.find(token.value));
    if (!found || sessionEnded(found.session.expiresAt, now())) {
        endSession();
        if (found) await guarded(() => input.store.remove(found.session.token));
        return { status: "none", setCookies: out.lines };
    }

    if (
        dontRemember ||
        input.disableRefresh ||
        !renewalDue(found.session.expiresAt, now(), input.policy)
    ) {
        return {
            status: "active",
            session: found.session,
            user: found.user,
            renewed: false,
            setCookies: out.lines
        };
    }

    const at = now();
    const renewed = await guarded(() =>
        input.store.renew(found.session.token, {
            expiresAt: new Date(at.valueOf() + input.policy.expiresIn * 1000),
            updatedAt: at
        })
    );
    if (!renewed) {
        endSession();
        return { status: "lost", setCookies: out.lines };
    }
    out.setSigned(names.sessionToken.name, renewed.token, input.secret, {
        ...names.sessionToken.attributes,
        maxAge: input.policy.expiresIn
    });
    return {
        status: "active",
        session: renewed,
        user: found.user,
        renewed: true,
        setCookies: out.lines
    };
}
