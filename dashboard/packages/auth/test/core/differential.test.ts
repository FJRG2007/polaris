/**
 * Polaris's own auth primitives side by side with the library they replace,
 * on generated inputs: each side must accept what the other wrote and answer
 * every read the same. The golden vectors (golden.test.ts) pin the formats for
 * good; this file goes wider while the library is still installed, and is
 * deleted with it (docs/own-auth-migration.md).
 */

import { z } from "zod";
import { randomUUID } from "node:crypto";
import { betterAuth } from "better-auth";
import * as library from "better-auth/crypto";
import { createAuthEndpoint } from "better-auth/api";
import * as cookies from "../../src/core/cookies.js";
import * as libraryCookies from "better-auth/cookies";
import { seal, unseal } from "../../src/core/cipher.js";
import { memoryAdapter } from "better-auth/adapters/memory";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hashPassword, verifyPassword } from "../../src/core/password.js";
import { readSession, type SessionStore } from "../../src/core/session.js";

const SECRET = "fixture-secret-not-a-real-instance-secret-0001";
const POLICY = { expiresIn: 60 * 60 * 24 * 30, updateAge: 60 * 60 * 24 };
const DAY = 24 * 60 * 60 * 1000;

/** A deterministic generator, so a failure names the seed that reproduces it. */
function generator(seed: number) {
    let state = seed >>> 0;
    const next = () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const int = (max: number) => Math.floor(next() * max);
    const pick = <T>(items: readonly T[]): T => items[int(items.length)] as T;
    const text = (max: number) => {
        const pools = [
            "abcXYZ019",
            "-_.!~*'()",
            ' ;=,"%\\',
            "üñïçødé",
            "😀🔐",
            "\t\r\n\u0000",
            "+/="
        ];
        let out = "";
        const length = int(max + 1);
        while (out.length < length) out += pick(pick(pools).split(""));
        return out;
    };
    return { next, int, pick, text };
}

const probe = {
    id: "fixture-probe",
    endpoints: {
        fixtureReadSigned: createAuthEndpoint(
            "/fixture/read-signed",
            { method: "POST", body: z.object({ name: z.string() }) },
            async (ctx) =>
                ctx.json({ value: await ctx.getSignedCookie(ctx.body.name, ctx.context.secret) })
        )
    }
};

type Row = Record<string, unknown>;
type Db = { user: Row[]; session: Row[]; account: Row[]; verification: Row[] };

function libraryAuth(db: Db) {
    return betterAuth({
        secret: SECRET,
        baseURL: "http://polaris.fixture.test",
        database: memoryAdapter(db),
        emailAndPassword: { enabled: true },
        session: { expiresIn: POLICY.expiresIn, updateAge: POLICY.updateAge, freshAge: 0 },
        plugins: [probe],
        advanced: {
            cookiePrefix: "polaris",
            useSecureCookies: false,
            database: { generateId: () => randomUUID() }
        },
        logger: { disabled: true }
    });
}

afterEach(() => {
    vi.useRealTimers();
});

describe("signing", () => {
    it("signs every generated value the same, under every generated secret", async () => {
        const random = generator(1);
        for (let i = 0; i < 300; i += 1) {
            const value = random.text(60);
            const secret = random.text(40) || "s";
            let expected: string;
            try {
                expected = encodeURIComponent(
                    `${value}.${await library.makeSignature(value, secret)}`
                );
            } catch (error) {
                expect(() => cookies.signCookieValue(value, secret)).toThrow(
                    (error as Error).message
                );
                continue;
            }
            expect(cookies.signCookieValue(value, secret), `seed 1 case ${i}`).toBe(expected);
        }
    });

    it("reads every generated Cookie header the same as an endpoint does", async () => {
        const auth = libraryAuth({ user: [], session: [], account: [], verification: [] });
        const random = generator(2);
        const good = cookies.signCookieValue("token", SECRET);
        const pieces = [
            `polaris.session_token=${good}`,
            `polaris.session_token=${decodeURIComponent(good)}`,
            `polaris.session_token="${good}"`,
            "polaris.session_token=token.AAAA",
            `polaris.session_token=token.${"A".repeat(43)}=`,
            "polaris.session_token=",
            "polaris.session_token",
            "other=1",
            " ",
            "=",
            "polaris.session_token=%zz",
            `polaris.session_token=${cookies.signCookieValue("x", "other secret")}`
        ];
        for (let i = 0; i < 300; i += 1) {
            const parts = Array.from({ length: random.int(4) + 1 }, () =>
                random.next() < 0.7 ? random.pick(pieces) : random.text(20)
            );
            const header = parts.join(random.pick(["; ", ";", " ; "]));
            let expected: unknown;
            try {
                expected = (
                    await auth.api.fixtureReadSigned({
                        headers: new Headers({ cookie: header }),
                        body: { name: "polaris.session_token" }
                    })
                ).value;
            } catch {
                continue; // A header the platform itself refuses never reaches either reader.
            }
            const read = cookies.readSignedCookie(
                cookies.readRequestCookies(header),
                "polaris.session_token",
                SECRET
            );
            const actual =
                read.status === "valid" ? read.value : read.status === "absent" ? null : false;
            expect(actual, `seed 2 case ${i}: ${JSON.stringify(header)}`).toBe(expected);
        }
    });

    it("parses every generated header the same as the helpers Polaris calls", () => {
        const random = generator(3);
        for (let i = 0; i < 500; i += 1) {
            const header = Array.from(
                { length: random.int(5) },
                () => `${random.text(8)}=${random.text(12)}`
            ).join(random.pick([";", "; ", ","]));
            expect(
                Object.fromEntries(cookies.parseCookieHeader(header)),
                `seed 3 case ${i}`
            ).toEqual(Object.fromEntries(libraryCookies.parseCookies(header)));
            const ours = Array.from(cookies.parseSetCookieHeader(header), ([name, value]) => [
                name,
                cookies.toCookieOptions(value),
                value.value
            ]);
            const theirs = Array.from(
                libraryCookies.parseSetCookieHeader(header),
                ([name, value]) => [name, libraryCookies.toCookieOptions(value), value.value]
            );
            expect(ours, `seed 3 case ${i}`).toEqual(theirs);
        }
    });
});

describe("passwords", () => {
    it("opens what the library hashed, and the library opens what Polaris hashes", async () => {
        const random = generator(4);
        for (let i = 0; i < 24; i += 1) {
            const password = random.text(80);
            const theirs = await library.hashPassword(password);
            const ours = await hashPassword(password);
            expect(ours).toMatch(/^[0-9a-f]{32}:[0-9a-f]{128}$/);
            expect(await verifyPassword(theirs, password), `seed 4 case ${i}`).toBe(true);
            expect(await library.verifyPassword({ hash: ours, password })).toBe(true);
            const wrong = `${password}!`;
            expect(await verifyPassword(theirs, wrong)).toBe(
                await library.verifyPassword({ hash: theirs, password: wrong })
            );
        }
    }, 120_000);
});

describe("sealing", () => {
    it("opens what the library sealed, and the library opens what Polaris seals", async () => {
        const random = generator(5);
        for (let i = 0; i < 200; i += 1) {
            const key = random.text(40) || "k";
            const data = random.text(200);
            const theirs = await library.symmetricEncrypt({ key, data });
            const ours = seal(key, data);
            expect(ours).toMatch(/^[0-9a-f]+$/);
            expect(ours.length).toBe(theirs.length);
            expect(unseal(key, theirs), `seed 5 case ${i}`).toBe(
                await library.symmetricDecrypt({ key, data: theirs })
            );
            expect(await library.symmetricDecrypt({ key, data: ours })).toBe(unseal(key, ours));
        }
    });
});

describe("sessions", () => {
    it("reads, renews and ends every generated session the same", async () => {
        const db: Db = { user: [], session: [], account: [], verification: [] };
        const auth = libraryAuth(db);
        const signUp = await auth.api.signUpEmail({
            body: {
                email: "fixture.user@example.test",
                password: "Fixture-Password-123",
                name: "Fixture User"
            },
            returnHeaders: true
        });
        const cookie = signUp.headers.getSetCookie()[0]!.split(";")[0]!;
        const original = { ...db.session[0]! };
        const token = original.token as string;
        const dontRemember = cookies
            .serializeSignedCookie("polaris.dont_remember", "true", SECRET)
            .split(";")[0];
        const store: SessionStore<{ token: string; expiresAt: Date }, unknown> = {
            find: async (wanted) => {
                const row = db.session.find((entry) => entry.token === wanted);
                return row
                    ? {
                          session: { ...row } as { token: string; expiresAt: Date },
                          user: { id: row.userId }
                      }
                    : null;
            },
            renew: async (wanted, change) => {
                const row = db.session.find((entry) => entry.token === wanted);
                if (!row) return null;
                Object.assign(row, change);
                return { ...row } as { token: string; expiresAt: Date };
            },
            remove: async (wanted) => {
                db.session = db.session.filter((entry) => entry.token !== wanted);
            }
        };
        const random = generator(6);
        vi.useFakeTimers({ toFake: ["Date"] });
        const now = new Date("2026-06-01T12:00:00.000Z");
        vi.setSystemTime(now);

        const seen = new Set<string>();
        for (let i = 0; i < 200; i += 1) {
            const offset = Math.round((random.next() * 32 - 1) * DAY);
            const extras = [
                random.next() < 0.3 ? dontRemember : null,
                random.next() < 0.3 ? "polaris.session_data=x; polaris.session_data.0=y" : null,
                random.next() < 0.2 ? "polaris.session_token=stray.value" : null
            ].filter(Boolean);
            const header =
                random.next() < 0.5
                    ? [cookie, ...extras].join("; ")
                    : [...extras, cookie].join("; ");
            const disableRefresh = random.next() < 0.2;
            const reset = () => {
                db.session = [{ ...original, expiresAt: new Date(now.valueOf() + offset) }];
            };

            reset();
            const theirs = await auth.api.getSession({
                headers: new Headers({ cookie: header }),
                query: disableRefresh ? { disableRefresh: true } : undefined,
                returnHeaders: true
            });
            const theirRow = db.session.find((entry) => entry.token === token);

            reset();
            const ours = await readSession({
                cookieHeader: header,
                secret: SECRET,
                policy: POLICY,
                store,
                disableRefresh
            });
            const ourRow = db.session.find((entry) => entry.token === token);

            const label = `seed 6 case ${i}: offset ${offset} ${JSON.stringify(header)} disableRefresh=${disableRefresh}`;
            expect(ours.status === "active", label).toBe(theirs.response !== null);
            seen.add(
                ours.status === "active" ? (ours.renewed ? "renewed" : "active") : ours.status
            );
            expect(ours.setCookies, label).toEqual(theirs.headers.getSetCookie());
            expect((ourRow?.expiresAt as Date | undefined)?.valueOf(), label).toBe(
                (theirRow?.expiresAt as Date | undefined)?.valueOf()
            );
        }
        expect(seen).toEqual(new Set(["active", "renewed", "none"]));
    });
});
