/** What a running app gets when it asks for its feature flags. */

import * as core from "@polaris/core";
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
    environment: null as Record<string, unknown> | null,
    reads: 0,
    broken: false,
    noted: [] as unknown[]
}));
vi.mock("@polaris/config", () => ({ loadEnv: () => ({ POLARIS_MASTER_KEY: "test-master-key" }) }));
vi.mock("@polaris/db", () => ({
    Prisma: { PrismaClientKnownRequestError: class extends Error {} },
    prisma: {
        environment: {
            findUnique: async () => {
                db.reads += 1;
                if (db.broken) throw new Error("down");
                return db.environment;
            }
        },
        appFlag: {
            updateMany: async (input: unknown) => {
                db.noted.push(input);
                return { count: 1 };
            }
        }
    }
}));

import * as serve from "@/lib/deploy/app-flag-serve";
import { POST as one } from "@/app/api/flags/ofrep/v1/evaluate/flags/[key]/route";
import { OPTIONS, POST as all } from "@/app/api/flags/ofrep/v1/evaluate/flags/route";

const ENVIRONMENT = "00000000-0000-4000-8000-0000000000e1";
const definition = (enabled: boolean): core.FlagDefinition => ({
    type: "boolean",
    variants: core.BOOLEAN_VARIANTS,
    everywhere: {
        enabled,
        off: "off",
        rules: [],
        serve: [{ variant: "on", percent: 100 }]
    },
    environments: {}
});
const row = (key: string, clientVisible: boolean, enabled = true) => ({
    id: `id-${key}`,
    key,
    salt: "s",
    clientVisible,
    definition: JSON.stringify(definition(enabled))
});

function ask(key: string | null, body: unknown = { context: {} }, headers = {}) {
    return new Request("https://polaris.test/api/flags/ofrep/v1/evaluate/flags", {
        method: "POST",
        headers: { ...(key ? { "x-api-key": key } : {}), ...headers },
        body: typeof body === "string" ? body : JSON.stringify(body)
    });
}
const params = (key: string) => ({ params: Promise.resolve({ key }) });
const server = serve.flagKeyOf("server", ENVIRONMENT, 0);
const client = serve.flagKeyOf("client", ENVIRONMENT, 0);

beforeEach(() => {
    vi.useRealTimers();
    serve.forgetFlagSets();
    db.reads = 0;
    db.broken = false;
    db.noted.length = 0;
    db.environment = {
        flagKeyVersion: 0,
        flagKeyRotatedAt: null,
        project: { appFlags: [row("checkout", true), row("secret-plan", false)] }
    };
});

describe("asking for flags", () => {
    it("answers one in the protocol's shape, with the key in either header", async () => {
        const answer = { key: "checkout", value: true, variant: "on", reason: "STATIC" };
        const first = await one(ask(server), params("checkout"));
        expect(first.status).toBe(200);
        expect(await first.json()).toEqual(answer);
        const bearer = await one(
            ask(null, {}, { authorization: `Bearer ${server}` }),
            params("checkout")
        );
        expect(await bearer.json()).toEqual(answer);
    });

    it("tells a page only about the flags marked for browsers", async () => {
        const { flags } = await (await all(ask(client))).json();
        expect(flags.map((flag: { key: string }) => flag.key)).toEqual(["checkout"]);
        const hidden = await one(ask(client), params("secret-plan"));
        const unknown = await one(ask(client), params("nothing"));
        expect([hidden.status, unknown.status]).toEqual([404, 404]);
        expect(await hidden.json()).toMatchObject({ errorCode: "FLAG_NOT_FOUND" });
        expect((await one(ask(server), params("secret-plan"))).status).toBe(200);
    });

    it("turns away a key nobody made without asking the database", async () => {
        const forged = server.replace(/.$/, (last) => (last === "A" ? "B" : "A"));
        const asServer = client.replace("pfc_", "pfs_");
        for (const key of [null, "x", forged, asServer]) {
            expect((await all(ask(key))).status).toBe(401);
        }
        expect(db.reads).toBe(0);
    });

    it("keeps the replaced key working for a day, and no longer", async () => {
        Object.assign(db.environment!, { flagKeyVersion: 1, flagKeyRotatedAt: new Date() });
        expect((await all(ask(server))).status).toBe(200);
        expect((await all(ask(serve.flagKeyOf("server", ENVIRONMENT, 1)))).status).toBe(200);
        serve.forgetFlagSets();
        db.environment!.flagKeyRotatedAt = new Date(Date.now() - serve.OLD_KEY_MS - 1000);
        expect((await all(ask(server))).status).toBe(401);
        expect((await all(ask(serve.flagKeyOf("server", ENVIRONMENT, 2)))).status).toBe(401);
    });

    it("says nothing changed to somebody who already has the answer", async () => {
        const first = await all(ask(server));
        const etag = first.headers.get("etag")!;
        const again = await all(ask(server, {}, { "if-none-match": etag }));
        expect(again.status).toBe(304);
        const compressed = await all(ask(server, {}, { "if-none-match": `W/${etag}` }));
        expect(compressed.status).toBe(304);
    });

    it("reads the database once for many, and answers from what it had while it is down", async () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        await Promise.all(Array.from({ length: 50 }, () => all(ask(server))));
        expect(db.reads).toBe(1);
        db.broken = true;
        vi.setSystemTime(Date.now() + 60_000);
        const answers = await all(ask(server));
        expect(answers.status).toBe(200);
        expect((await answers.json()).flags).toHaveLength(2);
        // With nothing held there is nothing to answer.
        serve.forgetFlagSets();
        expect((await all(ask(server))).status).toBe(500);
    });

    it("shows a change within seconds", async () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        await all(ask(server));
        db.environment = {
            ...db.environment,
            project: { appFlags: [row("checkout", true, false)] }
        };
        vi.setSystemTime(Date.now() + 3_000);
        const answer = await (await one(ask(server), params("checkout"))).json();
        expect(answer).toMatchObject({ value: false, reason: "DISABLED" });
    });

    it("refuses what is not a context", async () => {
        expect(await (await all(ask(server, "{"))).json()).toMatchObject({
            errorCode: "PARSE_ERROR"
        });
        const huge = { context: { it: "x".repeat(40_000) } };
        expect((await all(ask(server, huge))).status).toBe(400);
        expect((await all(ask(server, { context: [1] }))).status).toBe(400);
        expect((await all(ask(server, ""))).status).toBe(200);
    });

    it("slows down one address asking with a page's key, and never a server", async () => {
        const from = (key: string) => all(ask(key, {}, { "x-forwarded-for": "203.0.113.9" }));
        let last = 200;
        for (let count = 0; count < 601; count++) last = (await from(client)).status;
        expect(last).toBe(429);
        expect((await from(server)).status).toBe(200);
    });

    it("lets a page on any site ask", () => {
        const headers = OPTIONS().headers;
        expect(headers.get("access-control-allow-origin")).toBe("*");
        expect(headers.get("access-control-allow-headers")).toContain("x-api-key");
    });

    it("writes down that a flag is read, once in a while", async () => {
        await all(ask(server));
        await all(ask(server));
        expect(db.noted).toHaveLength(1);
    });
});

describe("what a service is deployed with", () => {
    const ours = serve.flagEnv("https://polaris.test", ENVIRONMENT, 0);

    it("is an address and a key the clients read by themselves", () => {
        expect(ours).toEqual({
            OFREP_ENDPOINT: "https://polaris.test/api/flags",
            OFREP_HEADERS: `X-API-Key=${server}`
        });
        // Read as `name=value` separated by commas, after decoding it as a URL.
        expect(decodeURIComponent(ours.OFREP_HEADERS!).split(/[=,]/)).toHaveLength(2);
    });

    it("never sends our key to a flag server of their own", () => {
        const theirs = { ...ours, OFREP_ENDPOINT: "https://flags.example.com" };
        expect(serve.withoutOurFlagKey(theirs, ours)).toEqual({
            OFREP_ENDPOINT: "https://flags.example.com"
        });
        const both = { ...theirs, OFREP_HEADERS: "Authorization=mine" };
        expect(serve.withoutOurFlagKey(both, ours)).toEqual(both);
        expect(serve.withoutOurFlagKey(ours, ours)).toEqual(ours);
    });
});
