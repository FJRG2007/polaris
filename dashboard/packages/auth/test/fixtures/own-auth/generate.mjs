/**
 * Writes golden.json: the bytes the auth library Polaris has shipped with
 * produces today for every low-level format an installed Polaris already holds
 * - signed cookies, Set-Cookie lines, password hashes, encrypted second-factor
 * secrets and backup codes, trust-device cookies, hashed one-time codes, device
 * codes and verification tokens, and how a session cookie is read, refreshed
 * and ended.
 *
 * Polaris's own implementation (src/core) is proven against this file, so it
 * keeps answering every existing cookie, hash and ciphertext the same way after
 * the library is gone. Re-run only while the library is still installed:
 *
 *     node packages/auth/test/fixtures/own-auth/generate.mjs
 *
 * Every secret, address and password here is fixture data.
 */

import { z } from "zod";
import { writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { betterAuth } from "better-auth";
import { createHMAC } from "@better-auth/utils/hmac";
import { createAuthEndpoint } from "better-auth/api";
import { memoryAdapter } from "better-auth/adapters/memory";
import { deviceAuthorization, twoFactor } from "better-auth/plugins";
import { parseCookies, parseSetCookieHeader, toCookieOptions } from "better-auth/cookies";
import {
    hashPassword,
    symmetricDecrypt,
    symmetricEncrypt,
    verifyPassword
} from "better-auth/crypto";

const SECRET = "fixture-secret-not-a-real-instance-secret-0001";
const OTHER_SECRET = "fixture-secret-not-a-real-instance-secret-0002";
const BASE_URL = "http://polaris.fixture.test";
const EXPIRES_IN = 60 * 60 * 24 * 30;
const UPDATE_AGE = 60 * 60 * 24;
const DAY = 24 * 60 * 60 * 1000;

/** Endpoints that hand the library's own cookie handling back for recording. */
const probe = {
    id: "fixture-probe",
    endpoints: {
        fixtureReadSigned: createAuthEndpoint(
            "/fixture/read-signed",
            { method: "POST", body: z.object({ name: z.string(), secret: z.string() }) },
            async (ctx) =>
                ctx.json({ value: await ctx.getSignedCookie(ctx.body.name, ctx.body.secret) })
        ),
        fixtureReadPlain: createAuthEndpoint(
            "/fixture/read-plain",
            { method: "POST", body: z.object({ name: z.string() }) },
            async (ctx) => ctx.json({ value: ctx.getCookie(ctx.body.name) })
        ),
        fixtureSetSigned: createAuthEndpoint(
            "/fixture/set-signed",
            {
                method: "POST",
                body: z.object({
                    name: z.string(),
                    value: z.string(),
                    options: z.record(z.string(), z.any())
                })
            },
            async (ctx) => {
                await ctx.setSignedCookie(
                    ctx.body.name,
                    ctx.body.value,
                    ctx.context.secret,
                    ctx.body.options
                );
                return ctx.json({ ok: true });
            }
        ),
        fixtureSetPlain: createAuthEndpoint(
            "/fixture/set-plain",
            {
                method: "POST",
                body: z.object({
                    name: z.string(),
                    value: z.string(),
                    options: z.record(z.string(), z.any())
                })
            },
            async (ctx) => {
                ctx.setCookie(ctx.body.name, ctx.body.value, ctx.body.options);
                return ctx.json({ ok: true });
            }
        ),
        fixtureCookies: createAuthEndpoint("/fixture/cookies", { method: "GET" }, async (ctx) =>
            ctx.json({
                authCookies: ctx.context.authCookies,
                twoFactor: ctx.context.createAuthCookie("two_factor", { maxAge: 600 }),
                trustDevice: ctx.context.createAuthCookie("trust_device", { maxAge: 2592000 }),
                sessionConfig: ctx.context.sessionConfig
            })
        )
    }
};

const otps = [];
const db = { user: [], session: [], account: [], verification: [], twoFactor: [], deviceCode: [] };
const auth = betterAuth({
    appName: "Polaris",
    secret: SECRET,
    baseURL: BASE_URL,
    database: memoryAdapter(db),
    emailAndPassword: { enabled: true, minPasswordLength: 10 },
    session: { expiresIn: EXPIRES_IN, updateAge: UPDATE_AGE, freshAge: 0 },
    plugins: [
        twoFactor({
            issuer: "Polaris",
            otpOptions: {
                period: 10,
                allowedAttempts: 5,
                storeOTP: "hashed",
                sendOTP: async ({ otp }) => {
                    otps.push(otp);
                }
            }
        }),
        deviceAuthorization({
            expiresIn: "120s",
            interval: "3s",
            validateClient: (id) => id === "polaris-dashboard"
        }),
        probe
    ],
    advanced: {
        cookiePrefix: "polaris",
        useSecureCookies: false,
        database: { generateId: () => randomUUID() }
    }
});

const headersOf = (cookie) => (cookie === null ? new Headers() : new Headers({ cookie }));
const setCookies = (headers) => headers.getSetCookie();

// ----- signed cookie values and Set-Cookie lines ---------------------------------

const signValues = [
    "",
    "a",
    "token.with.dots",
    "ünïcödé ✓",
    "x".repeat(4000),
    "a!b",
    "%41",
    "space value"
];
const signing = [];
for (const secret of [SECRET, "", "ü-secret", "s".repeat(300)]) {
    for (const value of signValues) {
        const local = betterAuth({
            secret: secret || OTHER_SECRET,
            baseURL: BASE_URL,
            database: memoryAdapter({}),
            plugins: [probe],
            logger: { disabled: true }
        });
        // An empty secret cannot configure an instance; sign with it directly instead.
        if (secret === "") continue;
        const { headers } = await local.api.fixtureSetSigned({
            body: { name: "polaris.session_token", value, options: {} },
            returnHeaders: true
        });
        const line = setCookies(headers)[0];
        signing.push({
            secret,
            value,
            setCookie: line,
            wire: line.slice("polaris.session_token=".length)
        });
    }
}

const setCookieCases = [
    {
        name: "polaris.session_token",
        value: "tok",
        options: { maxAge: EXPIRES_IN, path: "/", httpOnly: true, sameSite: "lax", secure: false }
    },
    {
        name: "polaris.dont_remember",
        value: "true",
        options: { path: "/", httpOnly: true, sameSite: "lax", secure: false }
    },
    {
        name: "__Host-polaris.session_token",
        value: "tok",
        options: { maxAge: 10, domain: "fixture.test", path: "/x" }
    },
    { name: "__Secure-polaris.session_token", value: "tok", options: { maxAge: 10 } },
    { name: "__HOST-polaris.x", value: "tok", options: {} },
    { name: "polaris.x", value: "tok", options: { sameSite: "none" } },
    { name: "polaris.x", value: "tok", options: { partitioned: true } },
    { name: "polaris.x", value: "tok", options: { maxAge: 0 } },
    { name: "polaris.x", value: "tok", options: { maxAge: -1 } },
    { name: "polaris.x", value: "tok", options: { maxAge: 12.9 } },
    { name: "polaris.x", value: "tok", options: { maxAge: 34560000 } },
    { name: "polaris.x", value: "tok", options: { maxAge: 34560001 } },
    { name: "polaris.x", value: "tok", options: { sameSite: "strict", httpOnly: false } }
];
const setCookieLines = [];
for (const kind of ["signed", "plain"]) {
    for (const cookie of [
        ...setCookieCases,
        { name: "polaris.x", value: "a b;c=d ü", options: {} }
    ]) {
        try {
            const call = kind === "signed" ? auth.api.fixtureSetSigned : auth.api.fixtureSetPlain;
            const { headers } = await call({ body: cookie, returnHeaders: true });
            setCookieLines.push({ kind, ...cookie, setCookie: setCookies(headers)[0] });
        } catch (error) {
            setCookieLines.push({ kind, ...cookie, throws: String(error?.message ?? error) });
        }
    }
}

// ----- reading a signed cookie the way an endpoint does ------------------------

const good = signing.find((entry) => entry.secret === SECRET && entry.value === "a").wire;
const [goodValue, goodSignature] = decodeURIComponent(good).split(/\.(?=[^.]*$)/);
const flip = (text, at) => text.slice(0, at) + (text[at] === "A" ? "B" : "A") + text.slice(at + 1);
const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
/** The same 32 bytes under another spelling: the last character's two spare bits flipped. */
const discardedBits = (tag) => tag.slice(0, 42) + BASE64[BASE64.indexOf(tag[42]) ^ 1] + "=";
const readCases = [
    { header: null, name: "polaris.session_token" },
    { header: `polaris.session_token=${good}`, name: "polaris.session_token" },
    { header: `polaris.session_token=${decodeURIComponent(good)}`, name: "polaris.session_token" },
    { header: `polaris.session_token="${good}"`, name: "polaris.session_token" },
    {
        header: `polaris.session_token=${good}`,
        name: "polaris.session_token",
        secret: OTHER_SECRET
    },
    {
        header: `polaris.session_token=${goodValue}.${flip(goodSignature, 0)}`,
        name: "polaris.session_token"
    },
    {
        header: `polaris.session_token=${goodValue}.${flip(goodSignature, 42)}`,
        name: "polaris.session_token"
    },
    { header: `polaris.session_token=b.${goodSignature}`, name: "polaris.session_token" },
    {
        header: `polaris.session_token=${goodValue}.${goodSignature.slice(0, -1)}`,
        name: "polaris.session_token"
    },
    {
        header: `polaris.session_token=${goodValue}.${goodSignature.slice(0, -1)}A`,
        name: "polaris.session_token"
    },
    { header: `polaris.session_token=.${goodSignature}`, name: "polaris.session_token" },
    { header: `polaris.session_token=${goodValue}`, name: "polaris.session_token" },
    { header: `polaris.session_token=${goodValue}.`, name: "polaris.session_token" },
    {
        header: `polaris.session_token=${goodValue}.${"*".repeat(43)}=`,
        name: "polaris.session_token"
    },
    { header: "polaris.session_token=", name: "polaris.session_token" },
    {
        header: `polaris.session_token=${good}; polaris.session_token=other.x`,
        name: "polaris.session_token"
    },
    {
        header: `polaris.session_token=other.x; polaris.session_token=${good}`,
        name: "polaris.session_token"
    },
    { header: `__Secure-polaris.session_token=${good}`, name: "polaris.session_token" },
    { header: `__Secure-polaris.session_token=${good}`, name: "__Secure-polaris.session_token" },
    { header: `  polaris.session_token = ${good} ;x=1`, name: "polaris.session_token" },
    { header: `x;polaris.session_token=${good}`, name: "polaris.session_token" },
    { header: `a=1;b;polaris.session_token=${good}`, name: "polaris.session_token" },
    {
        header: `polaris.session_token=${goodValue}.${discardedBits(goodSignature)}`,
        name: "polaris.session_token"
    },
    { header: "polaris.session_token=%E0%A4%A", name: "polaris.session_token" }
];
for (const entry of signing.filter((item) => item.secret === SECRET)) {
    readCases.push({
        header: `polaris.session_token=${entry.wire}`,
        name: "polaris.session_token"
    });
}
const signedReads = [];
for (const read of readCases) {
    const secret = read.secret ?? SECRET;
    const signed = await auth.api.fixtureReadSigned({
        headers: headersOf(read.header),
        body: { name: read.name, secret }
    });
    const plain = await auth.api.fixtureReadPlain({
        headers: headersOf(read.header),
        body: { name: read.name }
    });
    signedReads.push({ ...read, secret, signed: signed.value, plain: plain.value });
}

// ----- the helper parsers Polaris calls directly -------------------------------

const cookieHeaders = [
    "",
    "a",
    "a=1",
    "a=1; b=2",
    "a=1;b=2",
    "a=1; a=2",
    'a="quoted"',
    'a="',
    "a=%41%42",
    "a=%E0%A4%A",
    "a=x y",
    "a=x,y",
    "a=x\\y",
    'a=x"y',
    "bad name=1; good=2",
    "a=1;;b=2",
    "=novalue; c=3",
    "\ta\t=\t1\t",
    "a=1\r\n",
    "__Host-polaris.session_token=v.s%3D; polaris.ended=d1"
];
const parsedHeaders = cookieHeaders.map((header) => ({
    header,
    cookies: Object.fromEntries(parseCookies(header))
}));

const setCookieHeaders = [
    "a=1",
    "a=1; Max-Age=60; Path=/; HttpOnly; Secure; SameSite=Lax",
    "a=1; Expires=Wed, 21 Oct 2015 07:28:00 GMT; Domain=fixture.test",
    "a=1, b=2; Path=/",
    "a=1; Expires=Wed, 21 Oct 2015 07:28:00 GMT, b=2",
    'a="x%20y"; Partitioned; Priority=High; Flag',
    "a=b=c; max-age=; samesite=",
    "=x; Path=/",
    "a=%E0%A4%A; Max-Age=abc"
];
const parsedSetCookies = setCookieHeaders.map((header) => ({
    header,
    cookies: Array.from(parseSetCookieHeader(header), ([name, attributes]) => ({
        name,
        attributes: {
            ...attributes,
            expires: attributes.expires ? String(attributes.expires.valueOf()) : attributes.expires
        },
        options: (() => {
            const options = toCookieOptions(attributes);
            return {
                ...options,
                expires: options.expires ? String(options.expires.valueOf()) : options.expires
            };
        })()
    }))
}));

// ----- password hashes ---------------------------------------------------------

const passwords = [
    "Fixture-Password-123",
    "",
    "a",
    ":",
    "with:colon:inside",
    "pässwörd-ünïcödé",
    "Å-decomposed",
    "Å-composed",
    "ﬁ-ligature",
    "😀🔐 emoji",
    " leading and trailing ",
    "x".repeat(128),
    "y".repeat(1024)
];
const hashes = [];
for (const password of passwords) {
    const hash = await hashPassword(password);
    hashes.push({ password, hash, verifies: await verifyPassword({ hash, password }) });
}
const malformedHashes = [];
for (const hash of ["", "nocolon", ":", "salt:", ":key", "a:b:c", "00:zz"]) {
    try {
        malformedHashes.push({ hash, verifies: await verifyPassword({ hash, password: "x" }) });
    } catch (error) {
        malformedHashes.push({ hash, throws: String(error?.message ?? error) });
    }
}

// ----- symmetric encryption ----------------------------------------------------

const plaintexts = [
    "",
    "a",
    "JBSWY3DPEHPK3PXP",
    "ünïcödé ✓ 😀",
    JSON.stringify(["abcde-fghij"]),
    "z".repeat(5000)
];
const ciphertexts = [];
for (const key of [SECRET, "ü-key", "k".repeat(300)]) {
    for (const data of plaintexts) {
        const cipher = await symmetricEncrypt({ key, data });
        ciphertexts.push({
            key,
            data,
            cipher,
            decrypts: await symmetricDecrypt({ key, data: cipher })
        });
    }
}
const sample = ciphertexts[2].cipher;
const brokenCiphers = [];
for (const [label, key, data] of [
    ["wrong key", OTHER_SECRET, sample],
    ["tampered tag", SECRET, sample.slice(0, -2) + (sample.endsWith("00") ? "11" : "00")],
    ["tampered nonce", SECRET, (sample.startsWith("00") ? "11" : "00") + sample.slice(2)],
    ["truncated", SECRET, sample.slice(0, 40)],
    ["empty", SECRET, ""],
    ["odd hex", SECRET, sample.slice(0, -1)],
    ["not hex", SECRET, "zz".repeat(50)],
    ["uppercase hex", SECRET, sample.toUpperCase()]
]) {
    try {
        brokenCiphers.push({ label, key, data, decrypts: await symmetricDecrypt({ key, data }) });
    } catch (error) {
        brokenCiphers.push({ label, key, data, throws: String(error?.message ?? error) });
    }
}

// ----- an account through the real endpoints -----------------------------------

const PASSWORD = "Fixture-Password-123";
const signUp = await auth.api.signUpEmail({
    body: { email: "fixture.user@example.test", password: PASSWORD, name: "Fixture User" },
    returnHeaders: true
});
const userId = signUp.response.user.id;
const signUpCookies = setCookies(signUp.headers);
const sessionCookie = (lines) => {
    const line = lines.find((entry) => entry.startsWith("polaris.session_token="));
    return line ? line.split(";")[0] : null;
};
let cookie = sessionCookie(signUpCookies);

const enabled = await auth.api.enableTwoFactor({
    headers: headersOf(cookie),
    body: { password: PASSWORD },
    returnHeaders: true
});
const totpURI = new URL(enabled.response.totpURI);
const twoFactorRow = db.twoFactor.find((row) => row.userId === userId);
const twoFactorRecord = {
    totpURI: enabled.response.totpURI,
    secret: totpURI.searchParams.get("secret"),
    storedSecret: twoFactorRow.secret,
    decryptedSecret: await symmetricDecrypt({ key: SECRET, data: twoFactorRow.secret }),
    backupCodes: enabled.response.backupCodes,
    storedBackupCodes: twoFactorRow.backupCodes,
    decryptedBackupCodes: await symmetricDecrypt({ key: SECRET, data: twoFactorRow.backupCodes })
};
const userRow = db.user.find((row) => row.id === userId);
userRow.twoFactorEnabled = true;

// A challenged password sign-in, a sent code, and the trust-device cookie it earns.
const challenged = await auth.api.signInEmail({
    body: { email: "fixture.user@example.test", password: PASSWORD },
    returnHeaders: true
});
const challengeLines = setCookies(challenged.headers);
const twoFactorCookie = challengeLines
    .find((line) => line.startsWith("polaris.two_factor="))
    .split(";")[0];
const sent = await auth.api.sendTwoFactorOTP({
    headers: headersOf(twoFactorCookie),
    body: {},
    returnHeaders: true
});
const otp = otps.at(-1);
const otpRow = db.verification.find((row) => row.identifier.startsWith("2fa-otp-"));
const verified = await auth.api.verifyTwoFactorOTP({
    headers: headersOf(twoFactorCookie),
    body: { code: otp, trustDevice: true },
    returnHeaders: true
});
const verifiedLines = setCookies(verified.headers);
const trustLine = verifiedLines.find((line) => line.startsWith("polaris.trust_device="));
const trustValue = decodeURIComponent(
    trustLine.split(";")[0].slice("polaris.trust_device=".length)
);
const trustSigned = trustValue.slice(0, trustValue.lastIndexOf("."));
const [trustToken, trustIdentifier] = trustSigned.split("!");
const trustDevice = {
    userId,
    identifier: trustIdentifier,
    token: trustToken,
    expected: await createHMAC("SHA-256", "base64urlnopad").sign(
        SECRET,
        `${userId}!${trustIdentifier}`
    ),
    setCookie: trustLine,
    verificationRow: db.verification.find((row) => row.identifier === trustIdentifier)
};
const oneTimeCode = {
    otp,
    stored: otpRow?.value ?? null,
    identifierPrefix: "2fa-otp-",
    twoFactorCookie,
    challengeSetCookies: challengeLines,
    sentStatus: sent.response
};
cookie = sessionCookie(verifiedLines);

// Device codes, as the QR sign-in asks for them.
const deviceCodes = [];
for (let i = 0; i < 5; i += 1) {
    deviceCodes.push(await auth.api.deviceCode({ body: { client_id: "polaris-dashboard" } }));
}

// ----- a session cookie, read at every point of its life -----------------------

const definitions = await auth.api.fixtureCookies({});
const signedSession = decodeURIComponent(cookie.slice("polaris.session_token=".length));
const sessionToken = signedSession.slice(0, signedSession.lastIndexOf("."));
const row = () => db.session.find((entry) => entry.token === sessionToken);
const elsewhere = betterAuth({
    secret: OTHER_SECRET,
    baseURL: BASE_URL,
    database: memoryAdapter({}),
    plugins: [probe]
});
const foreign = await elsewhere.api.fixtureSetSigned({
    body: { name: "polaris.session_token", value: sessionToken, options: {} },
    returnHeaders: true
});
const scenarios = [
    { label: "fresh", expiresInMs: EXPIRES_IN * 1000 },
    {
        label: "renewed a moment short of a day ago",
        expiresInMs: EXPIRES_IN * 1000 - UPDATE_AGE * 1000 + 60_000
    },
    {
        label: "renewed just over a day ago",
        expiresInMs: EXPIRES_IN * 1000 - UPDATE_AGE * 1000 - 60_000
    },
    { label: "a minute from running out", expiresInMs: 60_000 },
    { label: "ran out a minute ago", expiresInMs: -60_000 },
    { label: "ran out a long time ago", expiresInMs: -400 * DAY }
];
const sessionReads = [];
for (const scenario of scenarios) {
    for (const extra of [null, "dont_remember", "session_data", "disableRefresh"]) {
        // Restore the row each time: an expired read deletes it.
        if (!row()) db.session.push({ ...db.session[0], token: sessionToken, id: randomUUID() });
        const target = row();
        target.expiresAt = new Date(Date.now() + scenario.expiresInMs);
        const before = target.expiresAt.valueOf();
        let header = cookie;
        if (extra === "dont_remember") {
            const { headers } = await auth.api.fixtureSetSigned({
                body: { name: "polaris.dont_remember", value: "true", options: {} },
                returnHeaders: true
            });
            header += `; ${setCookies(headers)[0].split(";")[0]}`;
        }
        if (extra === "session_data")
            header += "; polaris.session_data=stale; polaris.session_data.0=chunk";
        const { headers, response } = await auth.api.getSession({
            headers: headersOf(header),
            query: extra === "disableRefresh" ? { disableRefresh: true } : undefined,
            returnHeaders: true
        });
        const after = row();
        sessionReads.push({
            scenario: scenario.label,
            expiresInMs: scenario.expiresInMs,
            extra,
            cookie: header,
            answered: response !== null,
            refreshed: Boolean(after && after.expiresAt.valueOf() !== before),
            rowDeleted: !after,
            setCookies: setCookies(headers)
        });
    }
}
const tokenCases = [];
for (const [label, header] of [
    ["no cookie", null],
    [
        "unknown token",
        `polaris.session_token=${signing.find((entry) => entry.secret === SECRET && entry.value === "a").wire}`
    ],
    [
        "tampered signature",
        cookie.replace(/.(%3D)$/, (match, tail) => (match.startsWith("A") ? "B" : "A") + tail)
    ],
    ["signed with another secret", setCookies(foreign.headers)[0].split(";")[0]],
    ["session data without a token", "polaris.session_data=x; polaris.session_data.0=y"],
    ["empty session data", `${cookie}; polaris.session_data=`],
    [
        "odd chunk names",
        `${cookie}; polaris.session_data.1=x; polaris.session_data.01=y; polaris.session_data.a=z`
    ],
    ["two session cookies, the real one first", `${cookie}; polaris.session_token=zz.x`],
    ["two session cookies, a stray one first", `polaris.session_token=zz.x; ${cookie}`],
    [
        "the real token with its tag respelled",
        cookie.replace(
            /(.)(%3D)$/,
            (match, last, tail) => discardedBits(`${"A".repeat(42)}${last}=`).slice(42, 43) + tail
        )
    ]
]) {
    if (!row()) db.session.push({ ...db.session[0], token: sessionToken, id: randomUUID() });
    row().expiresAt = new Date(Date.now() + EXPIRES_IN * 1000);
    const { headers, response } = await auth.api.getSession({
        headers: headersOf(header),
        returnHeaders: true
    });
    tokenCases.push({
        label,
        cookie: header,
        answered: response !== null,
        rowDeleted: !row(),
        setCookies: setCookies(headers)
    });
}

const golden = {
    note: "Fixture data recorded from the auth library Polaris shipped with. Every secret here is fake.",
    secret: SECRET,
    otherSecret: OTHER_SECRET,
    session: { expiresIn: EXPIRES_IN, updateAge: UPDATE_AGE, token: sessionToken, cookie },
    cookieDefinitions: definitions,
    signing,
    setCookieLines,
    signedReads,
    parsedHeaders,
    parsedSetCookies,
    hashes,
    malformedHashes,
    ciphertexts,
    brokenCiphers,
    twoFactor: twoFactorRecord,
    trustDevice,
    oneTimeCode,
    deviceCodes,
    signUpSetCookies: signUpCookies,
    sessionReads,
    tokenCases,
    sessionRow: { ...row(), user: undefined }
};

const out = fileURLToPath(new URL("./golden.json", import.meta.url));
writeFileSync(out, `${JSON.stringify(golden, null, 4)}\n`);
console.log(`wrote ${out}`);
