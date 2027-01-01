/**
 * Passkeys, QR sign-in, emailed links, several accounts and the app-proved
 * sign-ins side by side with the library: each scenario is the same ordered
 * list of requests sent to both over identical tables, and every answer, cookie
 * and row must match. Deleted with the library (docs/own-auth-migration.md,
 * phase 8).
 */

import * as sides from "../helpers/phase5-sides.js";
import { beforeAll, describe, expect, it } from "vitest";
import { hashPassword } from "../../src/core/password.js";
import { authenticator } from "../helpers/authenticator.js";
import { differences, run, type Step, type World } from "../helpers/differential.js";
import {
    ALICE,
    APP,
    CAROL,
    PASSWORD,
    comparedRow,
    tables,
    totpOf
} from "../helpers/two-factor-sides.js";

let passwordHash = "";
beforeAll(async () => {
    passwordHash = await hashPassword(PASSWORD);
});

/** Random values of shapes the runner does not name on its own. */
function scrub(text: string): string {
    return text
        .replace(/([cC]hallenge\\*":\\*")[A-Za-z0-9_-]{16,}/g, "$1<challenge>")
        .replace(/((?:device_code|deviceCode)\\*":\\*")[A-Za-z0-9]{40}/g, "$1<device-code>")
        .replace(/((?:user_code|userCode)\\*":\\*")[A-Za-z0-9-]{8,12}/g, "$1<user-code>")
        .replace(/(user_code=)[A-Za-z0-9]{8}/g, "$1<user-code>")
        .replace(/("user":\{"id":")[A-Za-z0-9_-]+/g, "$1<handle>")
        .replace(/("identifier":")[A-Za-z0-9_-]{32}(?=")/g, "$1<ceremony>")
        .replace(/magic-link-binding:[0-9a-f]{64}/g, "magic-link-binding:<digest>")
        .replace(/(cookie\\*":\\*")[0-9a-f]{64}/g, "$1<digest>")
        .replace(/("expires_in":)259\d{4}/g, "$1<lifetime>");
}

const present = (table: string, row: Record<string, unknown>) =>
    Object.fromEntries(
        Object.entries(comparedRow(table, row)).filter(
            ([, value]) => value !== null && value !== undefined
        )
    );

const COMPARED = {
    app: APP,
    kept: (id: string) => [ALICE, CAROL].includes(id) || id.startsWith("55555555"),
    row: present,
    scrub
};

async function compare(
    steps: () => Step[],
    prepare: (fake: ReturnType<typeof tables>) => void = () => {},
    options: sides.Phase5Options = {}
) {
    const make = () => {
        const fake = tables(passwordHash);
        prepare(fake);
        return fake;
    };
    const theirs = await run(sides.libraryPhase5(make(), options), steps(), COMPARED);
    const ours = await run(sides.ownPhase5(make(), options), steps(), COMPARED);
    expect(differences(theirs.log, ours.log)).toEqual([]);
    expect(ours.tables).toEqual(theirs.tables);
    return ours;
}

const statuses = (result: { log: unknown[] }) =>
    (result.log as { status: number }[]).map((entry) => entry.status);

const SERVER = { [sides.SERVER_CALL]: "1" };
const post = (path: string, body?: unknown, more: Partial<Step> = {}): Step => ({
    method: "POST",
    path,
    body,
    ...more
});
const get = (path: string, more: Partial<Step> = {}): Step => ({ method: "GET", path, ...more });
const call = (path: string, from?: (world: World) => unknown, more: Partial<Step> = {}): Step => ({
    method: "POST",
    path,
    from,
    headers: SERVER,
    ...more
});
const callGet = (path: string, more: Partial<Step> = {}): Step =>
    get(path, { headers: SERVER, ...more });
const signIn = (who = "alice", more: Partial<Step> = {}): Step =>
    post("/sign-in/email", { email: `${who}@example.test`, password: PASSWORD }, more);
const keep = (key: string, value: (world: World) => unknown): Partial<Step> => ({
    after: (world) => {
        world.bag[key] = value(world);
    }
});
const rows = (world: World, table: string) => (world.side.fake.tables[table] ??= []);
const past = () => new Date(Date.now() - 1000);
const setCookie = (world: World, line: string) =>
    world.jar.apply(new Response(null, { headers: { "set-cookie": line } }));

/** A step made with the cookies kept under `key`, whatever the jar holds. */
function as(key: string, step: Step): Step {
    return {
        ...step,
        before: (world) => {
            step.before?.(world);
            step.headers = { ...step.headers, cookie: world.bag[key] as string };
        }
    };
}

const TOKEN = (key: string) => (world: World) => ({ sessionToken: world.bag[key] });

describe("sealed paths", () => {
    it("answers the same 404 off the wire, signed in or not", async () => {
        const paths: [string, "GET" | "POST"][] = [
            ["/device/code", "POST"],
            ["/device?user_code=AAAAAAAA", "GET"],
            ["/device/approve", "POST"],
            ["/device/deny", "POST"],
            ["/device/token", "POST"],
            ["/multi-session/list-device-sessions", "GET"],
            ["/multi-session/set-active", "POST"],
            ["/multi-session/revoke", "POST"],
            ["/polaris/device-accounts/enroll", "POST"],
            ["/polaris/connection-sign-in", "POST"],
            ["/polaris/opaque-sign-in", "POST"]
        ];
        const each = () =>
            paths.map(([path, method]) => ({
                method,
                path,
                body: method === "POST" ? { userId: ALICE } : undefined
            }));
        const result = await compare(() => [...each(), signIn(), ...each()]);
        expect(statuses(result).filter((status) => status === 404)).toHaveLength(22);
    });
});

describe("several accounts on one browser", () => {
    const LIST = "/multi-session/list-device-sessions";

    it("adds, switches and signs out one account without touching the others", async () => {
        const result = await compare(() => [
            callGet(LIST),
            signIn("alice", keep("alice", (world) => world.last.token)),
            signIn("carol", keep("carol", (world) => world.last.token)),
            callGet(LIST),
            call("/multi-session/set-active", TOKEN("alice")),
            get("/get-session"),
            call("/multi-session/revoke", TOKEN("carol")),
            callGet(LIST),
            call("/multi-session/set-active", TOKEN("carol")),
            signIn("carol", keep("carol", (world) => world.last.token)),
            call("/multi-session/revoke", TOKEN("carol")),
            get("/get-session"),
            call("/multi-session/revoke", TOKEN("alice")),
            get("/get-session"),
            callGet(LIST)
        ]);
        expect(result.tables.session).toHaveLength(0);
    });

    it("replaces the older session of the same account, and sign-out ends every one", async () => {
        const result = await compare(() => [
            signIn("alice"),
            signIn("carol"),
            signIn("alice"),
            callGet(LIST),
            post("/sign-out", {}),
            get("/get-session"),
            callGet(LIST)
        ]);
        expect(result.tables.session).toHaveLength(0);
    });

    it("refuses cookies that are tampered with, name another token, or have expired", async () => {
        await compare(() => [
            signIn("alice", keep("alice", (world) => world.last.token)),
            signIn("carol", keep("carol", (world) => world.last.token)),
            call("/multi-session/set-active", () => ({ sessionToken: "nobodys-token" })),
            call("/multi-session/revoke", () => ({ sessionToken: "nobodys-token" })),
            call("/multi-session/set-active", () => ({})),
            call("/multi-session/set-active", TOKEN("alice"), {
                before: (world) =>
                    setCookie(
                        world,
                        `polaris.session_token_multi-${String(world.bag.alice).toLowerCase()}=${world.bag.alice}.AAAA`
                    )
            }),
            callGet(LIST),
            call("/multi-session/set-active", TOKEN("carol"), {
                before: (world) => {
                    for (const row of rows(world, "session"))
                        if (row.token === world.bag.carol) row.expiresAt = past();
                }
            }),
            callGet(LIST),
            call("/multi-session/revoke", TOKEN("carol"), { headers: SERVER, cookies: false })
        ]);
    });

    it("enrolls the session already open, once signed in", async () => {
        await compare(() => [
            call("/polaris/device-accounts/enroll"),
            signIn("alice"),
            call("/polaris/device-accounts/enroll"),
            callGet(LIST)
        ]);
    });

    it("keeps no cookie for an account past the limit", async () => {
        const others = ["dora", "erin", "finn", "gale", "hana"];
        await compare(
            () => [
                signIn("alice"),
                ...others.map((who) => signIn(who)),
                callGet(LIST),
                get("/get-session")
            ],
            (fake) => {
                others.forEach((who, index) => {
                    const id = `aaaaaaaa-1111-4111-8111-11111111111${index}`;
                    fake.tables.user!.push({
                        ...fake.tables.user![0],
                        id,
                        email: `${who}@example.test`,
                        name: who,
                        username: who
                    });
                    fake.tables.account!.push({
                        ...fake.tables.account![0],
                        id: `55555555-5555-4555-8555-55555555556${index}`,
                        accountId: id,
                        userId: id
                    });
                });
            }
        );
    });
});

describe("QR sign-in", () => {
    const grant = "urn:ietf:params:oauth:grant-type:device_code";
    const open = (): Step =>
        call("/device/code", () => ({ client_id: sides.CLIENT_ID }), {
            cookies: false,
            ...keep("code", (world) => world.last)
        });
    const exchange = (more: object = {}, options: Partial<Step> = {}): Step =>
        call(
            "/device/token",
            (world) => ({
                grant_type: grant,
                device_code: world.bag.code.device_code,
                client_id: sides.CLIENT_ID,
                ...more
            }),
            options
        );
    const scan = (transform: (code: string) => string = (code) => code): Step =>
        callGet("/device", {
            at: (world) =>
                `/device?user_code=${encodeURIComponent(transform(world.bag.code.user_code))}`
        });
    const answer = (path: "approve" | "deny"): Step =>
        call(`/device/${path}`, (world) => ({ userCode: world.bag.code.user_code }));
    /** Lets the next poll through, as three seconds passing would. */
    const waited: Partial<Step> = {
        before: (world) => {
            for (const row of rows(world, "deviceCode")) row.lastPolledAt = past3();
        }
    };
    const past3 = () => new Date(Date.now() - 4000);

    it("opens, claims, approves and exchanges a code exactly once", async () => {
        const result = await compare(() => [
            open(),
            exchange(),
            exchange(),
            signIn("alice", keep("alice", (world) => world.jar.header())),
            answer("approve"),
            scan((code) => `${code.slice(0, 4).toLowerCase()}-${code.slice(4).toLowerCase()}`),
            answer("approve"),
            answer("approve"),
            answer("deny"),
            exchange({}, { ...waited, cookies: false }),
            exchange({}, { cookies: false }),
            get("/get-session")
        ]);
        expect(result.tables.deviceCode ?? []).toHaveLength(0);
        expect(result.tables.session).toHaveLength(2);
    });

    it("lets only the account that claimed a code answer it", async () => {
        await compare(() => [
            open(),
            scan(),
            signIn("alice", keep("alice", (world) => world.jar.header())),
            scan(),
            signIn("carol"),
            scan(),
            answer("approve"),
            answer("deny"),
            as("alice", answer("deny")),
            exchange({}, { cookies: false }),
            exchange({}, { cookies: false, ...waited })
        ]);
    });

    it("refuses an expired, unknown or mismatched code", async () => {
        const expire: Partial<Step> = {
            before: (world) => {
                for (const row of rows(world, "deviceCode")) row.expiresAt = past();
            }
        };
        await compare(() => [
            call("/device/code", () => ({ client_id: "someone-else" })),
            call("/device/code", () => ({ client_id: "" })),
            open(),
            exchange({ client_id: "someone-else" }),
            exchange({ device_code: "x".repeat(40) }),
            exchange({ grant_type: "password" }),
            signIn(),
            scan(() => "ZZZZZZZZ"),
            call("/device/approve", () => ({ userCode: "ZZZZZZZZ" })),
            { ...scan(), ...expire },
            answer("approve"),
            answer("deny"),
            exchange()
        ]);
    });
});

describe("passkeys", () => {
    const LIST = "/passkey/list-user-passkeys";
    const key = authenticator();
    const ceremony = (world: World, origin = `https://${sides.RP_ID}`, rpID = sides.RP_ID) => ({
        challenge: world.bag.options.challenge as string,
        origin,
        rpID
    });
    const registerOptions = (): Step =>
        get("/passkey/generate-register-options", keep("options", (world) => world.last));
    const register = (name: string | undefined, origin?: string, using = key): Step =>
        post("/passkey/verify-registration", undefined, {
            from: (world) => ({ name, response: using.register(ceremony(world, origin)) }),
            ...keep("passkey", (world) => world.last?.id)
        });
    const authOptions = (): Step =>
        get("/passkey/generate-authenticate-options", keep("options", (world) => world.last));
    const prove = (
        options: { origin?: string; rpID?: string; counter?: number; using?: typeof key } = {},
        more: Partial<Step> = {}
    ): Step =>
        post("/passkey/verify-authentication", undefined, {
            from: (world) => {
                world.bag.assertion ??= null;
                const response = (options.using ?? key).assert({
                    ...ceremony(world, options.origin, options.rpID),
                    counter: options.counter
                });
                world.bag.assertion = response;
                return { response };
            },
            ...more
        });
    const replay = (more: Partial<Step> = {}): Step =>
        post("/passkey/verify-authentication", undefined, {
            from: (world) => ({ response: world.bag.assertion }),
            ...more
        });
    const challengeCookie = "polaris.better-auth-passkey";
    const holdChallenge: Partial<Step> = keep("held", (world) => world.jar.get(challengeCookie));
    const restoreChallenge: Partial<Step> = {
        before: (world) => setCookie(world, `${challengeCookie}=${world.bag.held}`)
    };

    it("registers, lists, renames, signs in and removes", async () => {
        const result = await compare(() => [
            registerOptions(),
            signIn(),
            registerOptions(),
            { ...register("Laptop"), ...{} },
            get(LIST),
            registerOptions(),
            post("/passkey/update-passkey", undefined, {
                from: (world) => ({ id: world.bag.passkey, name: "  Work key " })
            }),
            post("/sign-out", {}),
            authOptions(),
            { ...prove(), ...{} },
            get("/get-session"),
            authOptions(),
            post("/passkey/delete-passkey", undefined, {
                from: (world) => ({ id: world.bag.passkey ?? "none" })
            }),
            get(LIST)
        ]);
        expect(statuses(result)[9]).toBe(200);
    });

    it("accepts the Android app's origin and refuses another site's", async () => {
        await compare(() => [
            signIn(),
            registerOptions(),
            register("Elsewhere", "https://evil.example"),
            registerOptions(),
            register("Phone", sides.APK_ORIGIN),
            authOptions(),
            prove({ origin: "android:apk-key-hash:bm90LXRoaXMtYXBw" }),
            authOptions(),
            prove({ rpID: "evil.example" }),
            authOptions(),
            prove({ using: authenticator("fixture-credential-9") }),
            authOptions(),
            prove({ origin: sides.APK_ORIGIN, counter: 5 }),
            authOptions(),
            prove({ counter: 5 }),
            authOptions(),
            prove({ counter: 4 })
        ]);
    });

    it("spends a challenge once, and refuses a tampered, expired or swapped one", async () => {
        await compare(() => [
            signIn(),
            { ...registerOptions(), ...{} },
            register("Laptop"),
            register("Again"),
            authOptions(),
            register("Wrong ceremony"),
            registerOptions(),
            prove(),
            { ...authOptions(), ...holdChallenge },
            prove({ counter: 2 }),
            replay(),
            replay(restoreChallenge),
            authOptions(),
            prove(
                { counter: 3 },
                {
                    before: (world) => setCookie(world, `${challengeCookie}=forged.AAAA`)
                }
            ),
            authOptions(),
            prove(
                { counter: 3 },
                {
                    before: (world) => {
                        for (const row of rows(world, "verification")) row.expiresAt = past();
                    }
                }
            ),
            post("/passkey/verify-authentication", { response: "text" }),
            post("/passkey/verify-authentication", {})
        ]);
    });

    it("refuses an unnamed, duplicate or turned-off passkey", async () => {
        const other = authenticator("fixture-credential-2");
        await compare(() => [
            signIn(),
            registerOptions(),
            register(undefined),
            registerOptions(),
            register("Laptop"),
            registerOptions(),
            register(" laptop ", undefined, other),
            authOptions(),
            prove(
                {},
                {
                    before: (world) => {
                        for (const row of rows(world, "passkey")) row.disabledAt = new Date();
                    }
                }
            ),
            get(LIST)
        ]);
    });

    it("never lets another account rename, remove or finish registering a passkey", async () => {
        await compare(() => [
            signIn("alice", keep("alice", (world) => world.jar.header())),
            registerOptions(),
            register("Laptop"),
            signIn("carol"),
            post("/passkey/update-passkey", undefined, {
                from: (world) => ({ id: world.bag.passkey, name: "Mine now" })
            }),
            post("/passkey/delete-passkey", undefined, {
                from: (world) => ({ id: world.bag.passkey })
            }),
            post("/passkey/delete-passkey", { id: "aaaaaaaa-0000-4000-8000-000000000000" }),
            post("/passkey/update-passkey", { id: "x", name: "   " }),
            get(LIST),
            // Carol's browser opens the ceremony; Alice's session finishes it.
            registerOptions(),
            {
                ...register("Crossed", undefined, authenticator("fixture-credential-3")),
                before: (world) => {
                    const challenge = world.jar.get(challengeCookie);
                    const alice = String(world.bag.alice);
                    for (const pair of alice.split("; ")) setCookie(world, pair);
                    setCookie(world, `${challengeCookie}=${challenge}`);
                }
            }
        ]);
    });
});

describe("emailed links", () => {
    const FROM = { "x-forwarded-for": "203.0.113.7" };
    const ask = (body: object = { email: "alice@example.test" }, more: Partial<Step> = {}): Step =>
        post("/sign-in/magic-link", body, {
            headers: FROM,
            after: (world) => {
                const text = (world.side as sides.Phase5Side).mail.at(-1)?.text ?? "";
                world.bag.token = /token=([A-Za-z]{32})/.exec(text)?.[1] ?? world.bag.token;
            },
            ...more
        });
    const open = (more: Partial<Step> = {}, query = "&callbackURL=%2F"): Step =>
        get("/magic-link/verify", {
            headers: FROM,
            at: (world) => `/magic-link/verify?token=${world.bag.token}${query}`,
            ...more
        });

    it("signs in once, where it was asked for", async () => {
        const result = await compare(() => [
            ask(),
            open({ cookies: false }),
            open({ headers: { "x-forwarded-for": "198.51.100.9" } }),
            open(),
            open(),
            get("/get-session"),
            ask(),
            open({}, ""),
            open({}, "")
        ]);
        expect(statuses(result)[3]).toBe(302);
    });

    it("refuses unknown, tampered, expired and untrusted links", async () => {
        await compare(
            () => [
                ask({ email: "nobody@example.test" }),
                open(),
                ask({ email: "carol@example.test" }),
                ask({ email: "not-an-address" }),
                ask({}),
                ask({ email: "alice@example.test", callbackURL: "https://evil.example/" }),
                ask(),
                open({}, "&callbackURL=https%3A%2F%2Fevil.example%2F"),
                open({}, "&errorCallbackURL=%2F%2Fevil.example"),
                get("/magic-link/verify?token=nothing", { headers: FROM }),
                get("/magic-link/verify", { headers: FROM }),
                open({
                    before: (world) => {
                        for (const row of rows(world, "verification")) row.expiresAt = past();
                    }
                })
            ],
            undefined,
            { linkAllowed: (email) => email !== "carol@example.test" }
        );
    });

    it("drops what an unproven address had gathered before", async () => {
        await compare(
            () => [signIn(), ask(), open(), get("/get-session")],
            (fake) => {
                fake.tables.user![0]!.emailVerified = false;
            }
        );
    });
});

describe("app-proved sign-ins", () => {
    const connect = (userId: string, challenge: boolean): Step =>
        call(
            "/polaris/connection-sign-in",
            () => ({ userId, provider: "fixture", challenge }),
            {}
        );
    const opaque = (userId: string): Step => call("/polaris/opaque-sign-in", () => ({ userId }));

    it("issues a session, adds the account, and refuses a deleted one", async () => {
        await compare(() => [
            connect(ALICE, true),
            opaque(CAROL),
            callGet("/multi-session/list-device-sessions"),
            connect("99999999-9999-4999-8999-999999999999", false),
            opaque("99999999-9999-4999-8999-999999999999"),
            call("/polaris/opaque-sign-in", () => ({})),
            call("/polaris/connection-sign-in", () => ({ userId: ALICE }))
        ]);
    });

    it("holds an account with a second factor to its challenge, on every path that owes it", async () => {
        const result = await compare(() => [
            signIn(),
            post("/two-factor/enable", { password: PASSWORD }),
            post("/two-factor/verify-totp", undefined, {
                from: (world) => ({ code: totpOf(world) })
            }),
            post("/sign-out", {}),
            opaque(ALICE),
            connect(ALICE, true),
            post("/sign-in/magic-link", { email: "alice@example.test" }, {
                after: (world) => {
                    const text = (world.side as sides.Phase5Side).mail.at(-1)!.text;
                    world.bag.token = /token=([A-Za-z]{32})/.exec(text)![1];
                }
            }),
            get("/magic-link/verify", {
                at: (world) => `/magic-link/verify?token=${world.bag.token}&callbackURL=%2F`
            }),
            get("/get-session"),
            callGet("/multi-session/list-device-sessions"),
            connect(ALICE, false),
            get("/get-session")
        ]);
        expect(result.tables.session).toHaveLength(1);
    });
});
