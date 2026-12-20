/**
 * The two cookies the session risk engine adds beside the session's own:
 *
 * - The rotor: the session token's rotating half. `<generation>.<mac>`, the mac
 *   binding the generation to the session, so a value cannot be made up or
 *   moved to another session. Rotated by the browser's proof call
 *   (`/api/session/risk`), checked by the session guard on every request.
 * - The DBSC cookie: the short-lived credential a browser with Device Bound
 *   Session Credentials keeps refreshed by signing with a key its hardware
 *   holds. `<expiry>.<mac>`.
 *
 * Both HttpOnly, SameSite=Lax, host-only, and written under the same `__Host-`
 * rules every other Polaris cookie follows (`@polaris/core/host-cookies`).
 *
 * Server-only.
 */

import { headers } from "next/headers";
import { loadEnv } from "@polaris/config";
import { riskMac, sameText } from "./keys";
import { heldOwnCookie } from "@/lib/device-sessions/browser-mark";
import {
    DBSC_COOKIE,
    ROTOR_COOKIE,
    wireCookies,
    cookieTransport,
    type WireCookie,
    type CookieTransport
} from "@polaris/core/host-cookies";

/** Stems from `HELD_AS_SENT`, which the middleware forwards with their prefix. */
export { DBSC_COOKIE, ROTOR_COOKIE };

/** As long as a session can last. */
const ROTOR_MAX_AGE_S = 30 * 24 * 60 * 60;

/** How long one DBSC cookie stands before the browser must sign for another. */
export const DBSC_COOKIE_TTL_S = 10 * 60;

const ROTOR_PATTERN = /^(\d{1,9})\.([A-Za-z0-9_-]{43})$/;
const DBSC_PATTERN = /^(\d{13})\.([A-Za-z0-9_-]{43})$/;

/** The transport the current request came over. */
export async function requestTransport(): Promise<CookieTransport> {
    return cookieTransport(await headers(), loadEnv().POLARIS_SECURE_COOKIES);
}

function rotorMac(sessionId: string, generation: number): string {
    return riskMac("rotor", `${sessionId}\u0000${generation}`).slice(0, 43);
}

/** The rotor value for one generation of one session. */
export function rotorValue(sessionId: string, generation: number): string {
    return `${generation}.${rotorMac(sessionId, generation)}`;
}

/** The generation a rotor value carries, when it was made for this session. */
export function readRotorValue(sessionId: string, value: string | null | undefined): number | null {
    const match = value ? ROTOR_PATTERN.exec(value) : null;
    if (!match) return null;
    const generation = Number(match[1]);
    return sameText(rotorMac(sessionId, generation), match[2] as string) ? generation : null;
}

/**
 * The rotor generation this request carries for the session, or null, and
 * whether it carried a rotor cookie at all - another session's one included, as
 * a browser holding several accounts does after switching between them.
 */
export async function requestRotor(
    sessionId: string
): Promise<{ generation: number | null; sent: boolean }> {
    try {
        const sent = await headers();
        const held = heldOwnCookie(
            sent.get("cookie"),
            ROTOR_COOKIE,
            await requestTransport(),
            (value) => value
        );
        return { generation: readRotorValue(sessionId, held), sent: held !== null };
    } catch {
        return { generation: null, sent: true };
    }
}

/** The cookies that hand the browser a generation. */
export function rotorCookies(
    sessionId: string,
    generation: number,
    transport: CookieTransport
): WireCookie[] {
    return wireCookies(
        {
            name: ROTOR_COOKIE,
            value: rotorValue(sessionId, generation),
            options: { httpOnly: true, sameSite: "lax", path: "/", maxAge: ROTOR_MAX_AGE_S }
        },
        transport
    );
}

/** The DBSC cookie value for a session, standing until `expiresAt`. */
export function dbscValue(sessionId: string, dbscId: string, expiresAt: number): string {
    return `${expiresAt}.${riskMac("dbsc-cookie", `${sessionId}\u0000${dbscId}\u0000${expiresAt}`).slice(0, 43)}`;
}

/**
 * No "forged" state: a value that does not answer for this session is read as
 * missing. One browser holds one DBSC cookie for every account signed in on it,
 * so after switching accounts the cookie is the other account's, and calling
 * that theft ended the session and banned the operator's own address. An
 * attacker gains nothing from it either: one who cannot mint the value simply
 * sends none, which was always the missing path.
 */
export type DbscCookieState = "valid" | "missing";

/** Whether a DBSC cookie value stands for this session right now. */
export function readDbscValue(
    sessionId: string,
    dbscId: string,
    value: string | null | undefined,
    now = Date.now()
): DbscCookieState {
    if (!value) return "missing";
    const match = DBSC_PATTERN.exec(value);
    if (!match) return "missing";
    const expiresAt = Number(match[1]);
    if (!sameText(dbscValue(sessionId, dbscId, expiresAt), value)) return "missing";
    return expiresAt > now ? "valid" : "missing";
}

/** The DBSC cookie this request carries, read as-is. */
export async function requestDbscCookie(): Promise<string | null> {
    try {
        const sent = await headers();
        return heldOwnCookie(
            sent.get("cookie"),
            DBSC_COOKIE,
            await requestTransport(),
            (value) => value
        );
    } catch {
        return null;
    }
}

/** The DBSC cookie's name and attributes on the wire, as the session
 *  instructions must name them for the browser to match the cookie. */
export const DBSC_WIRE_NAME = `__Host-${DBSC_COOKIE}`;
export const DBSC_ATTRIBUTES = "Path=/; Secure; HttpOnly; SameSite=Lax";

/** The Set-Cookie line for a fresh DBSC cookie (HTTPS only, like DBSC itself). */
export function dbscSetCookie(sessionId: string, dbscId: string, now = Date.now()): string {
    const value = dbscValue(sessionId, dbscId, now + DBSC_COOKIE_TTL_S * 1000);
    return `${DBSC_WIRE_NAME}=${value}; ${DBSC_ATTRIBUTES}; Max-Age=${DBSC_COOKIE_TTL_S}`;
}
