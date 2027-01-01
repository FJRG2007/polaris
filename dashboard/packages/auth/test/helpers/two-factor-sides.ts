/**
 * The library and Polaris's own router, configured alike with the second
 * factor, over in-memory tables. Give both the same tables to check that what
 * one wrote the other reads.
 */

import { betterAuth } from "better-auth";
import { randomUUID } from "node:crypto";
import { twoFactor } from "better-auth/plugins";
import { unseal } from "../../src/core/cipher.js";
import type { Side, World } from "./differential.js";
import { hotp, totpKey } from "../../src/core/totp.js";
import { authCookie } from "../../src/core/cookies.js";
import { createAuthStore } from "../../src/core/store.js";
import { sessionCookies } from "../../src/core/session.js";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { trustedOriginsFor } from "../../src/core/origin.js";
import { fakePrisma, type FakePrisma } from "./fake-prisma.js";
import { createAuthRouter, type Hook } from "../../src/core/router.js";
import { twoFactorPlugin } from "../../src/core/endpoints/two-factor/index.js";
import { ACCOUNT_ENDPOINTS, createAccountContext } from "../../src/core/endpoints/index.js";

export const SECRET = "fixture-secret-not-a-real-instance-secret-0001";
export const APP = "http://polaris.fixture.test";
export const ALICE = "11111111-1111-4111-8111-111111111111";
export const CAROL = "33333333-3333-4333-8333-333333333333";
export const PASSWORD = "Fixture-Password-1";
const POLICY = { expiresIn: 60 * 60 * 24 * 30, updateAge: 60 * 60 * 24 };
const COOKIES = sessionCookies(POLICY);
const AT = new Date("2026-01-01T00:00:00.000Z");

type Row = Record<string, unknown>;

export function tables(passwordHash: string): FakePrisma {
    const person = (id: string, name: string): Row => ({
        id,
        name,
        email: `${name.toLowerCase()}@example.test`,
        emailVerified: true,
        image: null,
        createdAt: AT,
        updatedAt: AT,
        twoFactorEnabled: false,
        isAdmin: false,
        username: name.toLowerCase()
    });
    const credential = (id: string, userId: string): Row => ({
        id,
        accountId: userId,
        providerId: "credential",
        userId,
        password: passwordHash,
        createdAt: AT,
        updatedAt: AT
    });
    return fakePrisma(
        {
            user: [person(ALICE, "Alice"), person(CAROL, "Carol")],
            account: [
                credential("55555555-5555-4555-8555-555555555551", ALICE),
                credential("55555555-5555-4555-8555-555555555554", CAROL)
            ]
        },
        { lazyTables: true }
    );
}

export function librarySide(fake: FakePrisma, options: { sends?: boolean } = {}): Side {
    const sent: string[] = [];
    const auth = betterAuth({
        secret: SECRET,
        baseURL: APP,
        database: prismaAdapter(fake.client as never, { provider: "postgresql" }),
        emailAndPassword: { enabled: true, disableSignUp: true, minPasswordLength: 10 },
        session: { expiresIn: POLICY.expiresIn, updateAge: POLICY.updateAge, freshAge: 0 },
        trustedOrigins: [APP],
        plugins: [
            twoFactor({
                issuer: "Polaris",
                ...(options.sends === false
                    ? {}
                    : {
                          otpOptions: {
                              period: 10,
                              allowedAttempts: 5,
                              storeOTP: "hashed",
                              sendOTP: async ({ otp }: { otp: string }) => {
                                  sent.push(otp);
                              }
                          }
                      })
            })
        ],
        user: {
            additionalFields: {
                isAdmin: { type: "boolean", required: false, defaultValue: false, input: false },
                username: { type: "string", required: false, input: false }
            }
        },
        advanced: {
            cookiePrefix: "polaris",
            useSecureCookies: false,
            disableOriginCheck: false,
            database: { generateId: () => randomUUID() }
        },
        logger: { disabled: true }
    } as never);
    return { fake, sent, handle: (request) => auth.handler(request) };
}

export function ownSide(
    fake: FakePrisma,
    options: {
        sends?: boolean;
        before?: readonly Hook[];
        log?: (message: string, ...details: unknown[]) => void;
    } = {}
): Side {
    const sent: string[] = [];
    const store = createAuthStore(fake.client as never, { expiresIn: POLICY.expiresIn });
    const plugin = twoFactorPlugin({
        issuer: "Polaris",
        sentCode:
            options.sends === false
                ? undefined
                : {
                      periodMinutes: 10,
                      allowedAttempts: 5,
                      send: ({ otp }) => {
                          sent.push(otp);
                      }
                  }
    });
    const log = options.log ?? (() => {});
    const router = createAuthRouter({
        basePath: "/api/auth",
        endpoints: [...ACCOUNT_ENDPOINTS, ...plugin.endpoints],
        hooks: { before: options.before, after: [plugin.gate] },
        skipOriginCheck: false,
        context: async (request) =>
            createAccountContext({
                secret: SECRET,
                baseURL: `${APP}/api/auth`,
                trustedOrigins: await trustedOriginsFor(APP, undefined, request),
                store,
                policy: POLICY,
                authCookies: COOKIES,
                createAuthCookie: authCookie,
                logger: { error: log, warn: log, info: log }
            }) as never
    });
    return { fake, sent, handle: (request) => router.handle(request) };
}

/** The account's authenticator code `offset` steps from now, as its app shows it. */
export function totpOf(world: World, userId = ALICE, offset = 0): string {
    const row = world.side.fake.tables.twoFactor!.find((one) => one.userId === userId)!;
    const key = totpKey(unseal(SECRET, String(row.secret)));
    return hotp(key, Math.floor(Date.now() / 30_000) + offset);
}

/** A code that no step of the window gives. */
export function wrongTotp(world: World, userId = ALICE): string {
    const near = [-2, -1, 0, 1, 2].map((offset) => totpOf(world, userId, offset));
    return ["000000", "111111", "222222", "333333", "444444", "555555"].find(
        (code) => !near.includes(code)
    )!;
}

/** Sealed columns are random bytes: compare what they hold instead. */
export function comparedRow(table: string, row: Row): Row {
    if (table !== "twoFactor") return row;
    return {
        ...row,
        secret: unseal(SECRET, String(row.secret)).length,
        backupCodes: (JSON.parse(unseal(SECRET, String(row.backupCodes))) as string[]).length
    };
}
