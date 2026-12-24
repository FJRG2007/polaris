/**
 * The session read at its edges: the exact instants a session is renewed and
 * ends, a row that vanishes mid-renewal, and a store that fails.
 */

import { describe, expect, it } from "vitest";
import { fakeSessionStore } from "../helpers/session-store.js";
import { serializeSignedCookie } from "../../src/core/cookies.js";
import { AuthError } from "../../src/core/errors.js";
import {
    readSession,
    readSessionOrFail,
    renewalDue,
    SessionStoreFailure,
    sessionEnded
} from "../../src/core/session.js";

const SECRET = "fixture-secret-not-a-real-instance-secret-0001";
const POLICY = { expiresIn: 60 * 60 * 24 * 30, updateAge: 60 * 60 * 24 };
const NOW = new Date("2026-06-01T12:00:00.000Z");
const TOKEN = "FixtureSessionToken0123456789abc";
const COOKIE = serializeSignedCookie("polaris.session_token", TOKEN, SECRET).split(";")[0]!;

function at(ms: number): Date {
    return new Date(NOW.valueOf() + ms);
}

describe("renewal and expiry instants", () => {
    const renewedAt = POLICY.expiresIn * 1000 - POLICY.updateAge * 1000;

    it("renews exactly when a day has passed since the last renewal, not a millisecond before", () => {
        expect(renewalDue(at(renewedAt), NOW, POLICY)).toBe(true);
        expect(renewalDue(at(renewedAt + 1), NOW, POLICY)).toBe(false);
    });

    it("keeps a session alive at the instant it expires and ends it a millisecond later", () => {
        expect(sessionEnded(NOW, NOW)).toBe(false);
        expect(sessionEnded(at(-1), NOW)).toBe(true);
    });
});

describe("readSession", () => {
    it("answers a live session without touching the cookie", async () => {
        const { store } = fakeSessionStore([
            { token: TOKEN, expiresAt: at(POLICY.expiresIn * 1000), updatedAt: NOW, userId: "u1" }
        ]);
        const result = await readSession({
            cookieHeader: COOKIE,
            secret: SECRET,
            policy: POLICY,
            store,
            now: () => NOW
        });
        expect(result).toMatchObject({
            status: "active",
            renewed: false,
            setCookies: [],
            user: { id: "u1" }
        });
    });

    it("signs a renewed session out cleanly when its row is gone before the write", async () => {
        const { store, sessions } = fakeSessionStore([
            { token: TOKEN, expiresAt: at(60_000), updatedAt: NOW, userId: "u1" }
        ]);
        const vanishing = { ...store, renew: async () => (sessions.clear(), null) };
        const result = await readSession({
            cookieHeader: COOKIE,
            secret: SECRET,
            policy: POLICY,
            store: vanishing,
            now: () => NOW
        });
        expect(result.status).toBe("lost");
        expect(result.setCookies.map((line) => line.split(";")[0])).toEqual([
            "polaris.session_token=",
            "polaris.session_data=",
            "polaris.dont_remember="
        ]);
    });

    it("lets a store failure reach the caller instead of answering no session", async () => {
        const { store } = fakeSessionStore();
        const failing = {
            ...store,
            find: async () => Promise.reject(new Error("database unavailable"))
        };
        const failure = await readSession({
            cookieHeader: `${COOKIE}; polaris.session_data=x`,
            secret: SECRET,
            policy: POLICY,
            store: failing
        }).catch((error: unknown) => error);
        expect(failure).toBeInstanceOf(SessionStoreFailure);
        expect(((failure as SessionStoreFailure).cause as Error).message).toBe(
            "database unavailable"
        );
        // Only the leftover cleanup was queued; the session cookie is untouched.
        expect((failure as SessionStoreFailure).setCookies).toEqual([
            "polaris.session_data=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax"
        ]);
    });

    it("answers a store failure 500 and a renewal race 401, both FAILED_TO_GET_SESSION", async () => {
        const { store } = fakeSessionStore();
        const failing = { ...store, find: async () => Promise.reject(new Error("down")) };
        const failed = await readSessionOrFail({
            cookieHeader: COOKIE,
            secret: SECRET,
            policy: POLICY,
            store: failing
        }).catch((error: unknown) => error);
        expect(failed).toBeInstanceOf(AuthError);
        expect((failed as AuthError).statusCode).toBe(500);
        expect((failed as AuthError).body).toEqual({
            message: "Failed to get session",
            code: "FAILED_TO_GET_SESSION"
        });
        expect(JSON.stringify((failed as AuthError).body)).not.toContain("down");
        expect((failed as AuthError).headers.getSetCookie()).toEqual([]);

        const due = new Date(NOW.valueOf() + POLICY.expiresIn * 1000 - POLICY.updateAge * 1000);
        const { store: racing } = fakeSessionStore([
            { token: TOKEN, expiresAt: due, updatedAt: NOW, userId: "user-1" }
        ]);
        const lost = await readSessionOrFail({
            cookieHeader: COOKIE,
            secret: SECRET,
            policy: POLICY,
            store: { ...racing, renew: async () => null },
            now: () => NOW
        }).catch((error: unknown) => error);
        expect((lost as AuthError).statusCode).toBe(401);
        expect((lost as AuthError).body?.code).toBe("FAILED_TO_GET_SESSION");
        expect(
            (lost as AuthError).headers.getSetCookie().map((line) => line.split("=")[0])
        ).toEqual(["polaris.session_token", "polaris.session_data", "polaris.dont_remember"]);
    });

    it("never asks the store about a cookie whose tag does not verify", async () => {
        const { store } = fakeSessionStore();
        let asked = false;
        const watching = {
            ...store,
            find: async (token: string) => ((asked = true), store.find(token))
        };
        const forged = serializeSignedCookie(
            "polaris.session_token",
            TOKEN,
            "another secret"
        ).split(";")[0]!;
        const result = await readSession({
            cookieHeader: forged,
            secret: SECRET,
            policy: POLICY,
            store: watching
        });
        expect(result).toEqual({ status: "none", setCookies: [] });
        expect(asked).toBe(false);
    });

    it("answers no session for an empty or absent Cookie header", async () => {
        const { store } = fakeSessionStore();
        for (const header of [null, "", ";", "polaris.session_token="]) {
            expect(
                await readSession({ cookieHeader: header, secret: SECRET, policy: POLICY, store })
            ).toEqual({ status: "none", setCookies: [] });
        }
    });

    it("renews a session read at its last valid instant for the full lifetime", async () => {
        const { store, sessions } = fakeSessionStore([
            { token: TOKEN, expiresAt: NOW, updatedAt: at(-POLICY.expiresIn * 1000), userId: "u1" }
        ]);
        const result = await readSession({
            cookieHeader: COOKIE,
            secret: SECRET,
            policy: POLICY,
            store,
            now: () => NOW
        });
        expect(result).toMatchObject({ status: "active", renewed: true });
        expect(sessions.get(TOKEN)!.expiresAt).toEqual(at(POLICY.expiresIn * 1000));
        expect(result.setCookies).toEqual([
            serializeSignedCookie("polaris.session_token", TOKEN, SECRET, {
                secure: false,
                sameSite: "lax",
                path: "/",
                httpOnly: true,
                maxAge: POLICY.expiresIn
            })
        ]);
    });
});
