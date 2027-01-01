/**
 * Second-factor guarantees that outlive the library: single use under a race,
 * nothing secret in answers or logs, and the regressions of
 * docs/own-auth-migration.md that the endpoints can reach.
 *
 * The "moving between the two" block is deleted with the library (phase 8):
 * until then it proves a switch, and a switch back, sign nobody out.
 */

import { unseal } from "../../src/core/cipher.js";
import { AuthError } from "../../src/core/errors.js";
import { CookieJar } from "../helpers/cookie-jar.js";
import { beforeAll, describe, expect, it } from "vitest";
import { hashPassword } from "../../src/core/password.js";
import type { Side, World } from "../helpers/differential.js";
import {
    ALICE,
    APP,
    PASSWORD,
    SECRET,
    librarySide,
    ownSide,
    tables,
    totpOf,
    wrongTotp
} from "../helpers/two-factor-sides.js";

let passwordHash = "";
beforeAll(async () => {
    passwordHash = await hashPassword(PASSWORD);
});

interface Answer {
    status: number;
    body: any;
    cookies: string[];
    text: string;
}

async function call(
    side: Side,
    jar: CookieJar,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {}
): Promise<Answer> {
    const sent = new Headers({ origin: APP, ...headers });
    const cookie = jar.header();
    if (cookie) sent.set("cookie", cookie);
    if (body !== undefined) sent.set("content-type", "application/json");
    const response = await side.handle(
        new Request(`${APP}/api/auth${path}`, {
            method: body === undefined ? "GET" : "POST",
            headers: sent,
            body: body === undefined ? undefined : JSON.stringify(body)
        })
    );
    const text = await response.text();
    jar.apply(response);
    return {
        status: response.status,
        body: text ? JSON.parse(text) : null,
        cookies: response.headers.getSetCookie(),
        text
    };
}

const world = (side: Side, jar: CookieJar) => ({ side, jar }) as World;
const signIn = (side: Side, jar: CookieJar) =>
    call(side, jar, "/sign-in/email", { email: "alice@example.test", password: PASSWORD });

/** Sign in, arm the authenticator and return its backup codes, signed in. */
async function enroll(side: Side, jar: CookieJar): Promise<string[]> {
    await signIn(side, jar);
    const armed = await call(side, jar, "/two-factor/enable", { password: PASSWORD });
    await call(side, jar, "/two-factor/verify-totp", { code: totpOf(world(side, jar)) });
    return armed.body.backupCodes;
}

const signedInAs = async (side: Side, jar: CookieJar) =>
    (await call(side, jar, "/get-session")).body?.user?.id ?? null;

const copyOf = (jar: CookieJar) => {
    const copy = new CookieJar();
    for (const pair of jar.header().split("; ").filter(Boolean))
        copy.apply(new Response(null, { headers: { "set-cookie": pair } }));
    return copy;
};

describe("single use", () => {
    it("spends a backup code once when two requests race for it", async () => {
        const side = ownSide(tables(passwordHash));
        const jar = new CookieJar();
        const codes = await enroll(side, jar);
        const both = await Promise.all(
            [copyOf(jar), copyOf(jar)].map((one) =>
                call(side, one, "/two-factor/verify-backup-code", {
                    code: codes[0],
                    disableSession: true
                })
            )
        );
        expect(both.filter((answer) => answer.status === 200)).toHaveLength(1);
        const row = side.fake.tables.twoFactor![0]!;
        expect(JSON.parse(unseal(SECRET, String(row.backupCodes)))).toHaveLength(9);
    });

    it("gives one session when two requests answer one challenge", async () => {
        const side = ownSide(tables(passwordHash));
        const jar = new CookieJar();
        const codes = await enroll(side, jar);
        await call(side, jar, "/sign-out", {});
        await signIn(side, jar);
        const both = await Promise.all(
            [0, 1].map((index) =>
                call(side, copyOf(jar), "/two-factor/verify-backup-code", { code: codes[index] })
            )
        );
        expect(both.filter((answer) => answer.status === 200)).toHaveLength(1);
        expect(side.fake.tables.session).toHaveLength(1);
    });
});

describe("secrets", () => {
    it("keeps codes, keys and passwords out of the logs and refusals", async () => {
        const logged: unknown[] = [];
        const side = ownSide(tables(passwordHash), {
            log: (message, ...details) => logged.push(message, ...details)
        });
        const jar = new CookieJar();
        const codes = await enroll(side, jar);
        await call(side, jar, "/sign-out", {});
        await signIn(side, jar);
        const authenticator = unseal(SECRET, String(side.fake.tables.twoFactor![0]!.secret));
        const live = totpOf(world(side, jar));
        const refusals = [
            await call(side, jar, "/two-factor/verify-totp", {
                code: wrongTotp(world(side, jar))
            }),
            await call(side, jar, "/two-factor/verify-backup-code", { code: "aaaaa-aaaaa" }),
            await call(side, jar, "/two-factor/send-otp", {}),
            await call(side, jar, "/two-factor/verify-otp", { code: "x" })
        ];
        const seen = JSON.stringify([logged.map(String), refusals.map((answer) => answer.text)]);
        for (const secret of [authenticator, live, PASSWORD, SECRET, side.sent[0]!, ...codes])
            expect(seen).not.toContain(secret);
    });

    it("stores a sent code only as its hash", async () => {
        const side = ownSide(tables(passwordHash));
        const jar = new CookieJar();
        await enroll(side, jar);
        await call(side, jar, "/two-factor/send-otp", {});
        expect(JSON.stringify(side.fake.tables.verification)).not.toContain(side.sent[0]!);
    });
});

describe("regressions", () => {
    it("runs the held-session gate before every second-factor path (VULN-0006)", async () => {
        const fake = tables(passwordHash);
        const enrolled = new CookieJar();
        const codes = await enroll(ownSide(fake), enrolled);
        const held = ownSide(fake, {
            before: [
                {
                    matcher: (context) => context.path.startsWith("/two-factor/"),
                    handler: () => {
                        throw new AuthError("FORBIDDEN", { message: "Held" });
                    }
                }
            ]
        });
        const before = JSON.stringify(fake.tables);
        for (const [path, body] of [
            ["enable", { password: PASSWORD }],
            ["disable", { password: PASSWORD }],
            ["generate-backup-codes", { password: PASSWORD }],
            ["verify-backup-code", { code: codes[0] }]
        ] as const) {
            expect((await call(held, copyOf(enrolled), `/two-factor/${path}`, body)).status).toBe(
                403
            );
        }
        expect(JSON.stringify(fake.tables)).toBe(before);
    });

    it("continues the session it replaces when arming (BUG-0178)", async () => {
        const side = ownSide(tables(passwordHash));
        const jar = new CookieJar();
        await call(
            side,
            jar,
            "/sign-in/email",
            { email: "alice@example.test", password: PASSWORD },
            { "user-agent": "Fixture-Phone" }
        );
        const first = { ...side.fake.tables.session![0]! };
        await call(side, jar, "/two-factor/enable", { password: PASSWORD });
        await call(
            side,
            jar,
            "/two-factor/verify-totp",
            { code: totpOf(world(side, jar)) },
            { "user-agent": "Fixture-Updated", "x-forwarded-for": "198.51.100.9" }
        );
        expect(side.fake.tables.session).toHaveLength(1);
        const next = side.fake.tables.session![0]!;
        expect(next.id).not.toBe(first.id);
        expect(next.createdAt).toEqual(first.createdAt);
        expect(next.userAgent).toBe("Fixture-Phone");
        expect(next.ipAddress).toBe(first.ipAddress);
    });

    it("keeps a session across an address change, an app update and a restart", async () => {
        const fake = tables(passwordHash);
        const jar = new CookieJar();
        await enroll(ownSide(fake), jar);
        const restarted = ownSide(fake);
        const moved = await call(restarted, jar, "/get-session", undefined, {
            "x-forwarded-for": "2001:db8::7",
            "user-agent": "Fixture-Next-Version"
        });
        expect(moved.body.user.id).toBe(ALICE);
        expect(moved.cookies.filter((line) => line.includes("Max-Age=0"))).toEqual(
            moved.cookies.filter((line) => line.startsWith("polaris.session_data"))
        );
    });

    it("answers a database failure as an error and clears nothing", async () => {
        const side = ownSide(tables(passwordHash));
        const jar = new CookieJar();
        await enroll(side, jar);
        const held = jar.header();
        side.fake.failWith = new Error("database is away");
        for (const [path, body] of [
            ["/get-session", undefined],
            ["/two-factor/verify-totp", { code: "000000" }],
            ["/two-factor/disable", { password: PASSWORD }]
        ] as const) {
            const answer = await call(side, jar, path, body);
            expect(answer.status).toBeGreaterThanOrEqual(400);
            expect(answer.cookies.join()).not.toMatch(/session_token=;|trust_device=;/);
        }
        expect(jar.header()).toBe(held);
        side.fake.failWith = null;
        expect(await signedInAs(side, jar)).toBe(ALICE);
    });
});

describe("moving between the two", () => {
    const pairs = [
        ["the library", "ours", librarySide, ownSide],
        ["ours", "the library", ownSide, librarySide]
    ] as const;

    for (const [from, to, writer, reader] of pairs) {
        describe(`written by ${from}, read by ${to}`, () => {
            const both = () => {
                const fake = tables(passwordHash);
                return { first: writer(fake), second: reader(fake) };
            };

            it("keeps the session and its authenticator", async () => {
                const { first, second } = both();
                const jar = new CookieJar();
                await enroll(first, jar);
                expect(await signedInAs(second, jar)).toBe(ALICE);
                await call(second, jar, "/sign-out", {});
                await signIn(second, jar);
                const answer = await call(second, jar, "/two-factor/verify-totp", {
                    code: totpOf(world(second, jar))
                });
                expect(answer.status).toBe(200);
                expect(await signedInAs(first, jar)).toBe(ALICE);
            });

            it("finishes a pending second step", async () => {
                const { first, second } = both();
                const jar = new CookieJar();
                await enroll(first, jar);
                await call(first, jar, "/sign-out", {});
                await signIn(first, jar);
                await call(first, jar, "/two-factor/verify-totp", {
                    code: wrongTotp(world(first, jar))
                });
                const answer = await call(second, jar, "/two-factor/verify-totp", {
                    code: totpOf(world(second, jar))
                });
                expect(answer.status).toBe(200);
                expect(await signedInAs(second, jar)).toBe(ALICE);
            });

            it("honors a remembered device", async () => {
                const { first, second } = both();
                const jar = new CookieJar();
                await enroll(first, jar);
                await call(first, jar, "/sign-out", {});
                await signIn(first, jar);
                await call(first, jar, "/two-factor/verify-totp", {
                    code: totpOf(world(first, jar)),
                    trustDevice: true
                });
                await call(first, jar, "/sign-out", {});
                const answer = await signIn(second, jar);
                expect(answer.body.twoFactorRedirect).toBeUndefined();
                expect(await signedInAs(first, jar)).toBe(ALICE);
            });

            it("spends a backup code and a sent code", async () => {
                const { first, second } = both();
                const jar = new CookieJar();
                const codes = await enroll(first, jar);
                await call(first, jar, "/sign-out", {});
                await signIn(first, jar);
                await call(first, jar, "/two-factor/send-otp", {});
                const sent = await call(second, jar, "/two-factor/verify-otp", {
                    code: first.sent[0]
                });
                expect(sent.status).toBe(200);
                await call(second, jar, "/sign-out", {});
                await signIn(second, jar);
                const spent = await call(second, jar, "/two-factor/verify-backup-code", {
                    code: codes[0]
                });
                expect(spent.status).toBe(200);
                await call(second, jar, "/sign-out", {});
                await signIn(first, jar);
                const again = await call(first, jar, "/two-factor/verify-backup-code", {
                    code: codes[0]
                });
                expect(again.status).toBe(401);
            });
        });
    }
});
