/**
 * The second factor side by side with the library: each scenario is the same
 * ordered list of requests sent to both over identical tables, and every
 * answer, cookie and row must match. Deleted with the library
 * (docs/own-auth-migration.md, phase 8).
 */

import { unseal } from "../../src/core/cipher.js";
import { hashPassword } from "../../src/core/password.js";
import { createAuthStore } from "../../src/core/store.js";
import { viewBackupCodes } from "../../src/core/endpoints/two-factor/index.js";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { differences, run, type Step, type World } from "../helpers/differential.js";
import {
    ALICE,
    APP,
    CAROL,
    PASSWORD,
    SECRET,
    comparedRow,
    librarySide,
    ownSide,
    tables,
    totpOf,
    wrongTotp
} from "../helpers/two-factor-sides.js";

let passwordHash = "";

const COMPARED = {
    app: APP,
    kept: (id: string) => [ALICE, CAROL].includes(id) || id.startsWith("55555555"),
    row: comparedRow
};

const post = (path: string, body?: unknown, more: Partial<Step> = {}): Step => ({
    method: "POST",
    path,
    body,
    ...more
});
const get = (path: string): Step => ({ method: "GET", path });
const answer = (path: string, from: (world: World) => unknown, more: Partial<Step> = {}): Step => ({
    method: "POST",
    path,
    from,
    ...more
});

const signIn = (who = "alice", more: object = {}): Step =>
    post("/sign-in/email", { email: `${who}@example.test`, password: PASSWORD, ...more });
const totp = (userId = ALICE, offset = 0, trustDevice?: boolean): Step =>
    answer("/two-factor/verify-totp", (world) => ({
        code: totpOf(world, userId, offset),
        trustDevice
    }));
const badTotp = (): Step =>
    answer("/two-factor/verify-totp", (world) => ({ code: wrongTotp(world) }));
const enroll = (who = "alice", userId = ALICE): Step[] => [
    signIn(who),
    post("/two-factor/enable", { password: PASSWORD }),
    totp(userId),
    post("/sign-out", {})
];
const backup = (index: number, more: object = {}): Step =>
    answer("/two-factor/verify-backup-code", (world) => ({ code: world.codes[index], ...more }));
const sentCode = (more: object = {}): Step =>
    answer("/two-factor/verify-otp", (world) => ({ code: world.side.sent.at(-1), ...more }));
const otherCode = (): Step =>
    answer("/two-factor/verify-otp", (world) => ({
        code: world.side.sent.at(-1) === "000000" ? "111111" : "000000"
    }));

const cookie = (line: string) => (world: World) =>
    world.jar.apply(new Response(null, { headers: { "set-cookie": line } }));
const rows = (world: World, table: string) => world.side.fake.tables[table]!;
const expire = (prefix: string) => (world: World) => {
    for (const row of rows(world, "verification"))
        if (String(row.identifier).startsWith(prefix)) row.expiresAt = new Date(Date.now() - 1000);
};
const unlock = (world: World) => {
    for (const row of rows(world, "twoFactor"))
        if (row.lockedUntil) row.lockedUntil = new Date(Date.now() - 1000);
};

const SCENARIOS: Record<string, Step[]> = {
    "signed out": [
        post("/two-factor/enable", { password: PASSWORD }),
        post("/two-factor/disable", { password: PASSWORD }),
        post("/two-factor/get-totp-uri", { password: PASSWORD }),
        post("/two-factor/verify-totp", { code: "000000" }),
        post("/two-factor/send-otp", {}),
        post("/two-factor/verify-otp", { code: "000000" }),
        post("/two-factor/verify-backup-code", { code: "aaaaa-aaaaa" }),
        post("/two-factor/generate-backup-codes", { password: PASSWORD })
    ],
    "shapes refused": [
        signIn(),
        post("/two-factor/enable", {}),
        post("/two-factor/enable", { password: 5 }),
        post("/two-factor/enable", { password: PASSWORD, method: "sms" }),
        post("/two-factor/enable", { password: PASSWORD, issuer: 4 }),
        post("/two-factor/enable", "text"),
        post("/two-factor/disable", {}),
        post("/two-factor/verify-totp", {}),
        post("/two-factor/verify-totp", { code: 123456 }),
        post("/two-factor/verify-totp", { code: "123456", trustDevice: "yes" }),
        post("/two-factor/verify-otp", {}),
        post("/two-factor/verify-backup-code", {}),
        post("/two-factor/generate-backup-codes", {})
    ],
    "enrolling, reading and removing": [
        signIn(),
        post("/two-factor/get-totp-uri", { password: PASSWORD }),
        post("/two-factor/verify-totp", { code: "000000" }),
        post("/two-factor/generate-backup-codes", { password: PASSWORD }),
        post("/two-factor/enable", { password: "wrong-password-1" }),
        post("/two-factor/enable", { password: "x".repeat(129) }),
        post("/two-factor/enable", { password: PASSWORD, issuer: "Other Name" }),
        post("/two-factor/enable", { password: PASSWORD }),
        post("/two-factor/get-totp-uri", { password: "wrong-password-1" }),
        post("/two-factor/get-totp-uri", { password: PASSWORD }),
        badTotp(),
        totp(),
        get("/get-session"),
        get("/list-sessions"),
        totp(),
        post("/two-factor/enable", { password: PASSWORD }),
        post("/two-factor/generate-backup-codes", { password: "wrong-password-1" }),
        post("/two-factor/generate-backup-codes", { password: PASSWORD }),
        post("/two-factor/disable", { password: "wrong-password-1" }),
        post("/two-factor/disable", { password: PASSWORD }),
        get("/get-session"),
        post("/two-factor/disable", { password: PASSWORD })
    ],
    "challenge, remembered browser and its rotation": [
        ...enroll(),
        signIn(),
        get("/get-session"),
        badTotp(),
        totp(ALICE, 0, true),
        get("/get-session"),
        post("/sign-out", {}),
        signIn(),
        get("/get-session"),
        post("/sign-out", {}),
        signIn(),
        post("/two-factor/disable", { password: PASSWORD }),
        get("/get-session")
    ],
    "clock edges": [
        ...enroll(),
        signIn(),
        totp(ALICE, -2),
        totp(ALICE, 2),
        totp(ALICE, -1),
        post("/sign-out", {}),
        signIn(),
        totp(ALICE, 1),
        post("/sign-out", {}),
        // The same code again inside its window.
        signIn(),
        totp(ALICE, 1)
    ],
    "a challenge runs out of attempts": [
        ...enroll(),
        signIn(),
        badTotp(),
        badTotp(),
        badTotp(),
        badTotp(),
        badTotp(),
        totp(),
        totp()
    ],
    "an account is locked, then the lock runs out": [
        ...enroll(),
        ...[0, 1, 2].flatMap(() => [signIn(), badTotp(), badTotp(), badTotp(), badTotp()]),
        signIn(),
        totp(),
        backup(0),
        post("/two-factor/send-otp", {}),
        sentCode(),
        { ...totp(), before: unlock }
    ],
    "a challenge expired, missing or tampered": [
        ...enroll(),
        signIn(),
        { ...totp(), before: expire("2fa-2fa") },
        signIn(),
        { ...totp(), before: expire("2fa-") },
        signIn(),
        { ...totp(), before: cookie("polaris.two_factor=2fa-forged.AAAA") },
        post("/two-factor/send-otp", {}),
        { ...totp(), before: cookie("polaris.two_factor=; Max-Age=0") }
    ],
    "a remembered browser expired, tampered or not this account's": [
        ...enroll(),
        ...enroll("carol", CAROL),
        signIn(),
        totp(ALICE, 0, true),
        post("/sign-out", {}),
        { ...signIn(), before: expire("trust-device-") },
        totp(ALICE, 0, true),
        post("/sign-out", {}),
        signIn("carol"),
        signIn(),
        totp(ALICE, 0, true),
        post("/sign-out", {}),
        { ...signIn(), before: cookie("polaris.trust_device=nonsense") }
    ],
    "one day sessions": [
        ...enroll(),
        signIn("alice", { rememberMe: false }),
        totp(),
        post("/sign-out", {}),
        signIn("alice", { rememberMe: false }),
        totp(ALICE, 0, true)
    ],
    "backup codes": [
        ...enroll(),
        signIn(),
        answer("/two-factor/verify-backup-code", () => ({ code: "aaaaa-aaaaa" })),
        backup(0),
        post("/sign-out", {}),
        signIn(),
        backup(0),
        backup(1, { trustDevice: true }),
        get("/get-session"),
        backup(2, { disableSession: true }),
        backup(2, { disableSession: true }),
        answer("/two-factor/verify-backup-code", (world) => ({
            code: world.codes[3]!.toUpperCase(),
            disableSession: true
        })),
        post("/two-factor/generate-backup-codes", { password: PASSWORD }),
        backup(9, { disableSession: true })
    ],
    "sent codes at a challenge": [
        ...enroll(),
        signIn(),
        post("/two-factor/verify-otp", { code: "000000" }),
        post("/two-factor/send-otp", {}),
        otherCode(),
        sentCode(),
        get("/get-session"),
        post("/sign-out", {}),
        signIn(),
        post("/two-factor/send-otp"),
        { ...sentCode(), before: expire("2fa-otp-") },
        post("/two-factor/send-otp", {}),
        otherCode(),
        otherCode(),
        otherCode(),
        otherCode(),
        otherCode(),
        sentCode(),
        post("/two-factor/send-otp", {}),
        sentCode({ trustDevice: true })
    ],
    "sent codes as the only factor": [
        signIn(),
        post("/two-factor/enable", { password: PASSWORD, method: "otp" }),
        get("/get-session"),
        post("/two-factor/send-otp", {}),
        sentCode(),
        post("/sign-out", {}),
        signIn(),
        post("/two-factor/send-otp", {}),
        sentCode()
    ]
};

beforeAll(async () => {
    passwordHash = await hashPassword(PASSWORD);
});

// The middle of a 30-second step, so a code does not turn over mid-scenario.
beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
    vi.setSystemTime(Math.floor(Date.now() / 30_000) * 30_000 + 5_000);
});
afterEach(() => {
    vi.useRealTimers();
});

async function compare(steps: Step[], sends: boolean) {
    const theirs = await run(librarySide(tables(passwordHash), { sends }), steps, COMPARED);
    vi.setSystemTime(Math.floor(Date.now() / 30_000) * 30_000 + 5_000);
    const ours = await run(ownSide(tables(passwordHash), { sends }), steps, COMPARED);
    expect(differences(theirs.log, ours.log)).toEqual([]);
    expect(ours.log).toHaveLength(theirs.log.length);
    expect(ours.tables).toEqual(theirs.tables);
}

describe("the second factor", () => {
    for (const [title, steps] of Object.entries(SCENARIOS)) {
        it(`answers "${title}" the same as the library`, () => compare(steps, true), 60_000);
    }

    it("refuses sent codes the same way when nothing can send", async () => {
        await compare(
            [
                signIn(),
                post("/two-factor/enable", { password: PASSWORD, method: "otp" }),
                post("/two-factor/send-otp", {}),
                post("/two-factor/enable", { password: PASSWORD }),
                totp(),
                post("/sign-out", {}),
                signIn()
            ],
            false
        );
    }, 60_000);

    it("reads the same remaining codes as the library's server call", async () => {
        const fake = tables(passwordHash);
        await run(ownSide(fake), [...enroll(), signIn(), backup(0)], COMPARED);
        const store = createAuthStore(fake.client as never, { expiresIn: 60 });
        const mine = await viewBackupCodes(store, SECRET, ALICE);
        const stored = JSON.parse(unseal(SECRET, String(fake.tables.twoFactor![0]!.backupCodes)));
        expect(mine).toEqual(stored);
        expect(mine).toHaveLength(9);
        await expect(viewBackupCodes(store, SECRET, CAROL)).rejects.toThrow();
    }, 60_000);
});
