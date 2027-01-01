/**
 * What the side-by-side suite cannot show: two requests racing for one
 * single-use value, what one side wrote read by the other (an old and a new
 * version answering together), and a database that fails for a moment.
 */

import * as sides from "../helpers/phase5-sides.js";
import { CookieJar } from "../helpers/cookie-jar.js";
import { beforeAll, describe, expect, it } from "vitest";
import { hashPassword } from "../../src/core/password.js";
import { authenticator } from "../helpers/authenticator.js";
import { ALICE, APP, CAROL, PASSWORD, tables } from "../helpers/two-factor-sides.js";

let passwordHash = "";
beforeAll(async () => {
    passwordHash = await hashPassword(PASSWORD);
});

type Side = sides.Phase5Side;

interface Ask {
    body?: unknown;
    server?: boolean;
    cookie?: string;
    headers?: Record<string, string>;
}

/** One request with the jar's cookies; what it set is kept in the jar. */
async function send(side: Side, jar: CookieJar, path: string, ask: Ask = {}): Promise<Response> {
    const headers = new Headers(ask.headers);
    const cookie = ask.cookie ?? jar.header();
    if (cookie) headers.set("cookie", cookie);
    if (ask.server) headers.set(sides.SERVER_CALL, "1");
    const post = ask.body !== undefined;
    if (post) {
        headers.set("content-type", "application/json");
        headers.set("origin", APP);
    }
    const response = await side.handle(
        new Request(`${APP}/api/auth${path}`, {
            method: post ? "POST" : "GET",
            headers,
            body: post ? JSON.stringify(ask.body) : undefined
        })
    );
    jar.apply(response);
    return response;
}

const json = async (response: Response) => (await response.json()) as any;
const signIn = (side: Side, jar: CookieJar, who = "alice") =>
    send(side, jar, "/sign-in/email", {
        body: { email: `${who}@example.test`, password: PASSWORD }
    });
const who = async (side: Side, jar: CookieJar) =>
    (await json(await send(side, jar, "/get-session")))?.user?.id ?? null;

const GRANT = "urn:ietf:params:oauth:grant-type:device_code";

/** A code opened by a waiting screen and approved from `phone`. */
async function approvedCode(opener: Side, approver: Side, phone: CookieJar) {
    const opened = await json(
        await send(opener, new CookieJar(), "/device/code", {
            server: true,
            body: { client_id: sides.CLIENT_ID }
        })
    );
    await send(approver, phone, `/device?user_code=${opened.user_code}`, { server: true });
    const answered = await send(approver, phone, "/device/approve", {
        server: true,
        body: { userCode: opened.user_code }
    });
    expect(answered.status).toBe(200);
    return {
        grant_type: GRANT,
        device_code: opened.device_code as string,
        client_id: sides.CLIENT_ID
    };
}

async function emailedLink(side: Side, jar: CookieJar): Promise<string> {
    await send(side, jar, "/sign-in/magic-link", { body: { email: "alice@example.test" } });
    const token = /token=([A-Za-z]{32})/.exec(side.mail.at(-1)!.text)![1];
    return `/magic-link/verify?token=${token}&callbackURL=%2F`;
}

const key = authenticator();
const ceremony = (challenge: string) => ({
    challenge,
    origin: `https://${sides.RP_ID}`,
    rpID: sides.RP_ID
});

async function addPasskey(side: Side, jar: CookieJar): Promise<void> {
    const options = await json(await send(side, jar, "/passkey/generate-register-options"));
    const answered = await send(side, jar, "/passkey/verify-registration", {
        body: { name: "Laptop", response: key.register(ceremony(options.challenge)) }
    });
    expect(answered.status).toBe(200);
}

async function assertion(side: Side, jar: CookieJar, counter: number) {
    const options = await json(await send(side, jar, "/passkey/generate-authenticate-options"));
    return { response: key.assert({ ...ceremony(options.challenge), counter }) };
}

const sessions = (side: Side) => side.fake.tables.session!.length;

describe("two requests racing for one single-use value", () => {
    it("opens one session from one emailed link", async () => {
        const side = sides.ownPhase5(tables(passwordHash));
        const jar = new CookieJar();
        const link = await emailedLink(side, jar);
        const cookie = jar.header();
        const answers = await Promise.all([
            send(side, new CookieJar(), link, { cookie }),
            send(side, new CookieJar(), link, { cookie })
        ]);
        expect(answers.filter((one) => one.headers.get("location") === `${APP}/`)).toHaveLength(1);
        expect(sessions(side)).toBe(1);
    });

    it("exchanges one approved code once", async () => {
        const side = sides.ownPhase5(tables(passwordHash));
        const phone = new CookieJar();
        await signIn(side, phone);
        const body = await approvedCode(side, side, phone);
        const answers = await Promise.all([
            send(side, new CookieJar(), "/device/token", { server: true, body }),
            send(side, new CookieJar(), "/device/token", { server: true, body })
        ]);
        expect(answers.map((one) => one.status).sort()).toEqual([200, 400]);
        expect(sessions(side)).toBe(2);
    });

    it("spends one passkey challenge once", async () => {
        const side = sides.ownPhase5(tables(passwordHash));
        const jar = new CookieJar();
        await signIn(side, jar);
        await addPasskey(side, jar);
        const fresh = new CookieJar();
        const body = await assertion(side, fresh, 1);
        const cookie = fresh.header();
        const answers = await Promise.all([
            send(side, new CookieJar(), "/passkey/verify-authentication", { body, cookie }),
            send(side, new CookieJar(), "/passkey/verify-authentication", { body, cookie })
        ]);
        expect(answers.map((one) => one.status).sort()).toEqual([200, 400]);
        expect(sessions(side)).toBe(2);
    });
});

const DIRECTIONS = [
    ["library", "own"],
    ["own", "library"]
] as const;

describe.each(DIRECTIONS)("written by the %s side, read by the %s side", (first, second) => {
    const pair = () => {
        const fake = tables(passwordHash);
        const both = { library: sides.libraryPhase5(fake), own: sides.ownPhase5(fake) };
        return { writer: both[first], reader: both[second] };
    };

    it("keeps every account on the browser, and switches and signs out between them", async () => {
        const { writer, reader } = pair();
        const jar = new CookieJar();
        const alice = (await json(await signIn(writer, jar))).token;
        await signIn(writer, jar, "carol");
        const listed = await json(
            await send(reader, jar, "/multi-session/list-device-sessions", { server: true })
        );
        expect(listed.map((one: any) => one.user.id).sort()).toEqual([ALICE, CAROL]);
        await send(reader, jar, "/multi-session/set-active", {
            server: true,
            body: { sessionToken: alice }
        });
        expect(await who(writer, jar)).toBe(ALICE);
        await send(reader, jar, "/multi-session/revoke", {
            server: true,
            body: { sessionToken: alice }
        });
        expect(await who(writer, jar)).toBe(CAROL);
        expect(sessions(reader)).toBe(1);
    });

    it("signs in with a passkey the other registered", async () => {
        const { writer, reader } = pair();
        const jar = new CookieJar();
        await signIn(writer, jar);
        await addPasskey(writer, jar);
        const fresh = new CookieJar();
        // The challenge from one, the assertion checked by the other.
        const body = await assertion(writer, fresh, 1);
        const answered = await send(reader, fresh, "/passkey/verify-authentication", { body });
        expect(answered.status).toBe(200);
        expect(await who(writer, fresh)).toBe(ALICE);
    });

    it("redeems an emailed link the other sent", async () => {
        const { writer, reader } = pair();
        const jar = new CookieJar();
        const link = await emailedLink(writer, jar);
        await send(reader, jar, link);
        expect(await who(writer, jar)).toBe(ALICE);
    });

    it("finishes a QR code the other opened", async () => {
        const { writer, reader } = pair();
        const phone = new CookieJar();
        await signIn(writer, phone);
        const body = await approvedCode(writer, reader, phone);
        const screen = new CookieJar();
        await send(reader, screen, "/device/token", { server: true, body });
        expect(await who(writer, screen)).toBe(ALICE);
    });
});

describe("a database that fails for a moment", () => {
    it("answers an error, clears no cookie, and works again after", async () => {
        const side = sides.ownPhase5(tables(passwordHash));
        const jar = new CookieJar();
        const alice = (await json(await signIn(side, jar))).token;
        await signIn(side, jar, "carol");
        const link = await emailedLink(side, jar);
        const before = jar.header();
        side.fake.failWith = new Error("database is away");
        const asks: [string, Ask][] = [
            ["/get-session", {}],
            ["/multi-session/list-device-sessions", { server: true }],
            ["/multi-session/set-active", { server: true, body: { sessionToken: alice } }],
            ["/multi-session/revoke", { server: true, body: { sessionToken: alice } }],
            [link, {}],
            ["/passkey/generate-authenticate-options", {}]
        ];
        for (const [path, ask] of asks) {
            const response = await send(side, jar, path, ask).catch(() => null);
            if (response) {
                expect(response.status, path).toBeGreaterThanOrEqual(400);
                expect(response.headers.getSetCookie(), path).toEqual([]);
            }
        }
        expect(jar.header()).toBe(before);
        side.fake.failWith = null;
        expect(await who(side, jar)).toBe(CAROL);
        await send(side, jar, link);
        expect(await who(side, jar)).toBe(ALICE);
    });
});
