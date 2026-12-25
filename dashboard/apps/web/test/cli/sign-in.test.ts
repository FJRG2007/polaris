/**
 * Signing in the command-line client (`plr login`).
 *
 * What this pins: the secret the CLI polls with is stored only as its hash; an
 * approval is collected exactly once, as an API key of kind "cli"; the key never
 * carries more than the approving account holds; a request that is turned away,
 * expires or belongs to a shut account hands over nothing; and logging out ends
 * only a CLI sign-in, never a key made for something else.
 */

import { hashToken } from "@polaris/core/tokens";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ADA = "11111111-1111-4111-8111-111111111111";

interface Row {
    [key: string]: unknown;
}

let authorizations: Row[] = [];
let users: Row[] = [];
let held: string[] = [];
let blocked: Row[] = [];
const minted: { userId: string; input: Row; kind?: string; client?: Row }[] = [];
const revoked: { userId: string; id: string }[] = [];

function match(row: Row, where: Row): boolean {
    return Object.entries(where).every(([key, value]) => {
        if (key === "expiresAt" && typeof value === "object" && value !== null) {
            const rule = value as { lt?: Date; gt?: Date };
            const at = row["expiresAt"] as Date;
            if (rule.lt) return at < rule.lt;
            if (rule.gt) return at > rule.gt;
        }
        return row[key] === value;
    });
}

vi.mock("@polaris/db", () => ({
    prisma: {
        cliAuthorization: {
            findUnique: async ({ where }: { where: Row }) =>
                authorizations.find((row) => match(row, where)) ?? null,
            create: async ({ data }: { data: Row }) => {
                if (authorizations.some((row) => row["userCode"] === data["userCode"])) {
                    throw Object.assign(new Error("unique"), { code: "P2002" });
                }
                const made = {
                    id: `a-${authorizations.length + 1}`,
                    createdAt: new Date(),
                    ...data
                };
                authorizations.push(made);
                return made;
            },
            updateMany: async ({ where, data }: { where: Row; data: Row }) => {
                const found = authorizations.filter((row) => match(row, where));
                for (const row of found) Object.assign(row, data);
                return { count: found.length };
            },
            deleteMany: async ({ where }: { where: Row }) => {
                const before = authorizations.length;
                authorizations = authorizations.filter((row) => !match(row, where));
                return { count: before - authorizations.length };
            }
        },
        user: {
            findUnique: async ({ where }: { where: Row }) =>
                users.find((row) => row["id"] === where["id"]) ?? null
        },
        blockedDevice: {
            findUnique: async ({ where }: { where: { userId_deviceKey: Row } }) =>
                blocked.find((row) => match(row, where.userId_deviceKey)) ?? null
        }
    }
}));

vi.mock("@polaris/auth", () => ({
    scopesAvailableTo: async () => held,
    createApiKey: async (
        userId: string,
        input: Row,
        options: { kind?: string; client?: Row } = {}
    ) => {
        minted.push({ userId, input, kind: options.kind, client: options.client });
        return {
            id: `key-${minted.length}`,
            prefix: "plk_abc",
            secret: `plk_abc.secret-${minted.length}`
        };
    }
}));

vi.mock("@/lib/device-sessions/sessions", () => ({
    revokeDeviceSession: async (userId: string, id: string) => {
        revoked.push({ userId, id });
        return true;
    }
}));

const { answerCliSignIn, claimCliSignIn, describeCliSignIn, endCliSignIn, openCliSignIn } =
    await import("@/lib/cli/sign-in");
const { cliOs } = await import("@/lib/device-sessions/client-os");

const { deviceKeyFor } = await import("@/lib/device-sessions/device-key");

const fixedRandom = (size: number) => new Uint8Array(size).fill(3);

const REQUEST = {
    deviceName: "ada-laptop",
    clientVersion: "0.4.6",
    scopes: ["deploy.read", "deploy.manage"] as const,
    requestIp: "203.0.113.4",
    requestUserAgent: "polaris-cli/0.4.6 (darwin; arm64; node 22.11.0)",
    requestHost: "polaris.example"
};

beforeEach(() => {
    authorizations = [];
    users = [
        {
            id: ADA,
            name: "Ada",
            email: "ada@example.com",
            bannedAt: null,
            disabledAt: null,
            isAdmin: false
        }
    ];
    held = ["deploy.read", "deploy.manage", "drive.read"];
    blocked = [];
    minted.length = 0;
    revoked.length = 0;
});

describe("a TV's request", () => {
    const TV = { ...REQUEST, deviceName: "Sample TV", scopes: [], kind: "tv" as const };

    it("names Companion for a deck sign-in Companion made, so Sessions lists it as such", async () => {
        const made: Record<string, unknown>[] = [];
        for (const agent of [
            "polaris-companion/1.2.0 (linux; x64; node 22.11.0)",
            "polaris-streamdeck/0.9.0 (win32; x64; node 24.0.0)"
        ]) {
            const opened = await openCliSignIn(
                { ...REQUEST, deviceName: "DRAGON", requestUserAgent: agent, kind: "streamdeck" },
                (size) => crypto.getRandomValues(new Uint8Array(size))
            );
            await answerCliSignIn({
                userId: ADA,
                userCode: opened!.userCode,
                approve: true,
                kind: "streamdeck"
            });
            expect(await claimCliSignIn(opened!.deviceCode)).toMatchObject({ status: "approved" });
            made.push(minted.at(-1)!.input);
        }
        expect(made.map((input) => [input["name"], input["description"]])).toEqual([
            ["Companion - DRAGON", "Connected from the Companion module."],
            ["Stream Deck - DRAGON", "Connected from the Stream Deck plugin."]
        ]);
        expect(minted.map((key) => key.kind)).toEqual(["streamdeck", "streamdeck"]);
    });

    it("mints a key of its own kind that carries no scope", async () => {
        const opened = await openCliSignIn(TV, fixedRandom);
        await answerCliSignIn({
            userId: ADA,
            userCode: opened!.userCode,
            approve: true,
            kind: "tv"
        });
        const claimed = await claimCliSignIn(opened!.deviceCode);
        expect(claimed).toMatchObject({ status: "approved", scopes: [] });
        expect(minted).toHaveLength(1);
        expect(minted[0]).toMatchObject({ userId: ADA, kind: "tv" });
        expect(minted[0]?.input["scopes"]).toEqual([]);
        expect(minted[0]?.input["name"]).toBe("TV - Sample TV");
    });

    it("drops any scope stored on the row", async () => {
        const opened = await openCliSignIn({ ...TV, scopes: ["deploy.read"] }, fixedRandom);
        await answerCliSignIn({
            userId: ADA,
            userCode: opened!.userCode,
            approve: true,
            kind: "tv"
        });
        expect(await claimCliSignIn(opened!.deviceCode)).toMatchObject({ scopes: [] });
        expect(minted[0]?.input["scopes"]).toEqual([]);
    });

    it("is not found on another kind's screen", async () => {
        const opened = await openCliSignIn(TV, fixedRandom);
        expect(await describeCliSignIn(opened!.userCode)).toBeNull();
        expect(await describeCliSignIn(opened!.userCode, new Date(), "tv")).toMatchObject({
            kind: "tv",
            scopes: []
        });
    });
});

describe("Polaris Terminal's request", () => {
    const TERMINAL = {
        ...REQUEST,
        deviceName: "ada-desktop",
        clientVersion: "0.2026.11.23.10.00.oss_00",
        scopes: ["polar.use", "polar.spend"] as const,
        requestUserAgent: "polaris-terminal/0.2026.11.23 (win32; x64)",
        kind: "terminal" as const
    };

    async function approved(scopes: readonly string[] = TERMINAL.scopes) {
        const opened = await openCliSignIn({ ...TERMINAL, scopes: scopes as never }, fixedRandom);
        await answerCliSignIn({
            userId: ADA,
            userCode: opened!.userCode,
            approve: true,
            kind: "terminal"
        });
        return claimCliSignIn(opened!.deviceCode);
    }

    it("mints a terminal key carrying the Polar scopes the account holds", async () => {
        held = ["polar.use", "polar.spend", "deploy.read"];
        expect(await approved()).toMatchObject({
            status: "approved",
            scopes: ["polar.use", "polar.spend"]
        });
        expect(minted[0]).toMatchObject({ userId: ADA, kind: "terminal" });
        expect(minted[0]!.input).toMatchObject({
            name: "Terminal - ada-desktop",
            description: "Signed in from Polaris Terminal.",
            environment: "production",
            scopes: ["polar.use", "polar.spend"],
            expiresInDays: 365
        });
        expect(minted[0]!.client).toMatchObject({ os: "Windows" });
    });

    it("narrows to what the account holds, and still signs in without polar.spend", async () => {
        held = ["polar.use"];
        expect(await approved()).toMatchObject({ status: "approved", scopes: ["polar.use"] });
    });

    it("links an account that cannot use Polar, with a key that carries nothing", async () => {
        held = ["deploy.read", "deploy.manage"];
        expect(await approved()).toMatchObject({ status: "approved", scopes: [] });
        expect(minted[0]).toMatchObject({ userId: ADA, kind: "terminal" });
        expect(minted[0]!.input).toMatchObject({ scopes: [] });
    });

    it("drops scopes that are not the terminal's, even if stored on the row", async () => {
        held = ["polar.use", "deploy.manage"];
        expect(await approved(["polar.use", "deploy.manage"])).toMatchObject({
            status: "approved",
            scopes: ["polar.use"]
        });
    });

    it("is found only on the terminal's own screen, and answered only from it", async () => {
        const opened = await openCliSignIn(TERMINAL, fixedRandom);
        expect(await describeCliSignIn(opened!.userCode)).toBeNull();
        expect(await describeCliSignIn(opened!.userCode, new Date(), "streamdeck")).toBeNull();
        expect(await describeCliSignIn(opened!.userCode, new Date(), "terminal")).toMatchObject({
            kind: "terminal",
            os: "Windows",
            scopes: ["polar.use", "polar.spend"]
        });
        expect(
            await answerCliSignIn({ userId: ADA, userCode: opened!.userCode, approve: true })
        ).toBe(false);
    });

    it("signs out only a terminal key, and a CLI sign-out leaves it alone", async () => {
        const key = { keyId: "key-9", userId: ADA, kind: "terminal" };
        expect(await endCliSignIn(key)).toBe(false);
        expect(await endCliSignIn({ ...key, kind: "cli" }, "terminal")).toBe(false);
        expect(await endCliSignIn(key, "terminal")).toBe(true);
    });
});

describe("opening a request", () => {
    it("keeps only the hash of the CLI's secret and hands back a short code", async () => {
        const opened = await openCliSignIn(REQUEST, fixedRandom);
        expect(opened?.userCode).toMatch(/^[BCDFGHJKMNPQRSTVWXYZ2-9]{8}$/);
        const row = authorizations[0]!;
        expect(row["codeHash"]).toBe(hashToken(opened!.deviceCode));
        expect(JSON.stringify(row)).not.toContain(opened!.deviceCode);
        expect(row["status"]).toBe("pending");
    });

    it("describes it to the person deciding, with the system the CLI runs on", async () => {
        const opened = await openCliSignIn(REQUEST, fixedRandom);
        const pending = await describeCliSignIn(opened!.userCode);
        expect(pending).toMatchObject({
            device: "ada-laptop",
            os: "macOS",
            clientVersion: "0.4.6",
            scopes: ["deploy.read", "deploy.manage"],
            requestIp: "203.0.113.4"
        });
    });

    it("draws another code when the first is taken", async () => {
        const first = await openCliSignIn(REQUEST, fixedRandom);
        let calls = 0;
        const second = await openCliSignIn(REQUEST, (size) =>
            new Uint8Array(size).fill(calls++ === 0 ? 3 : 4)
        );
        expect(second?.userCode).not.toBe(first?.userCode);
    });
});

describe("collecting it", () => {
    it("waits while nobody has answered", async () => {
        const opened = await openCliSignIn(REQUEST, fixedRandom);
        expect(await claimCliSignIn(opened!.deviceCode)).toEqual({ status: "pending" });
    });

    it("hands over a CLI key exactly once after approval", async () => {
        const opened = await openCliSignIn(REQUEST, fixedRandom);
        expect(
            await answerCliSignIn({ userId: ADA, userCode: opened!.userCode, approve: true })
        ).toBe(true);

        const claimed = await claimCliSignIn(opened!.deviceCode);
        expect(claimed).toMatchObject({
            status: "approved",
            token: "plk_abc.secret-1",
            keyId: "key-1",
            scopes: ["deploy.read", "deploy.manage"],
            account: { id: ADA, email: "ada@example.com" }
        });
        expect(minted[0]).toMatchObject({ userId: ADA, kind: "cli" });
        // What the sessions screen lists it by.
        // A client that reports no device (every CLI before it did) still signs
        // in, and its key carries no device: it is listed on its own.
        expect(minted[0]!.client).toEqual({
            name: "ada-laptop",
            os: "macOS",
            version: "0.4.6",
            ip: "203.0.113.4",
            deviceKey: null,
            osVersion: null,
            host: "polaris.example"
        });
        expect(minted[0]!.input).toMatchObject({
            name: "CLI - ada-laptop",
            scopes: ["deploy.read", "deploy.manage"],
            expiresInDays: 365
        });

        // Spent: a second poll gets nothing.
        expect(await claimCliSignIn(opened!.deviceCode)).toEqual({ status: "expired" });
        expect(minted).toHaveLength(1);
    });

    it("never carries more than the approving account holds", async () => {
        held = ["deploy.read"];
        const opened = await openCliSignIn(REQUEST, fixedRandom);
        await answerCliSignIn({ userId: ADA, userCode: opened!.userCode, approve: true });
        const claimed = await claimCliSignIn(opened!.deviceCode);
        expect(claimed).toMatchObject({ status: "approved", scopes: ["deploy.read"] });
    });

    it("hands over nothing to an account that holds none of what was asked", async () => {
        held = ["drive.read"];
        const opened = await openCliSignIn(REQUEST, fixedRandom);
        await answerCliSignIn({ userId: ADA, userCode: opened!.userCode, approve: true });
        expect(await claimCliSignIn(opened!.deviceCode)).toEqual({ status: "denied" });
        expect(minted).toHaveLength(0);
    });

    it("hands over nothing once turned away", async () => {
        const opened = await openCliSignIn(REQUEST, fixedRandom);
        await answerCliSignIn({ userId: ADA, userCode: opened!.userCode, approve: false });
        expect(await claimCliSignIn(opened!.deviceCode)).toEqual({ status: "denied" });
        expect(authorizations).toHaveLength(0);
        expect(minted).toHaveLength(0);
    });

    it("hands over nothing to an account shut after it approved", async () => {
        const opened = await openCliSignIn(REQUEST, fixedRandom);
        await answerCliSignIn({ userId: ADA, userCode: opened!.userCode, approve: true });
        users[0]!["bannedAt"] = new Date();
        expect(await claimCliSignIn(opened!.deviceCode)).toEqual({ status: "denied" });
        expect(minted).toHaveLength(0);
    });

    it("expires, and an expired code can neither be described nor answered", async () => {
        const start = new Date("2026-10-04T10:00:00Z");
        const opened = await openCliSignIn(REQUEST, fixedRandom, start);
        const later = new Date(start.getTime() + 6 * 60_000);
        expect(await describeCliSignIn(opened!.userCode, later)).toBeNull();
        expect(await claimCliSignIn(opened!.deviceCode, later)).toEqual({ status: "expired" });
        expect(
            await answerCliSignIn({ userId: ADA, userCode: opened!.userCode, approve: true })
        ).toBe(false);
    });

    it("answers an unknown secret as expired, like any other dead code", async () => {
        expect(await claimCliSignIn("not-a-code-anyone-was-given")).toEqual({ status: "expired" });
    });
});

describe("signing out", () => {
    it("revokes a CLI key", async () => {
        expect(await endCliSignIn({ keyId: "key-1", userId: ADA, kind: "cli" })).toBe(true);
        expect(revoked).toEqual([{ userId: ADA, id: "key-1" }]);
    });

    it("leaves a key made for something else alone", async () => {
        expect(await endCliSignIn({ keyId: "key-2", userId: ADA, kind: "key" })).toBe(false);
        expect(revoked).toEqual([]);
    });
});

it("names the system from the CLI's user-agent, and from a browser's otherwise", () => {
    expect(cliOs("polaris-cli/0.4.6 (win32; x64; node 22.0.0)")).toBe("Windows");
    expect(cliOs("polaris-cli/0.4.6 (linux; arm64; node 22.0.0)")).toBe("Linux");
    expect(cliOs("polaris-streamdeck/0.1.0 (darwin; arm64; node 24.0.0)")).toBe("macOS");
    expect(cliOs("polaris-companion/0.1.0 (linux; x64; node 22.20.0)")).toBe("Linux");
    expect(cliOs("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)")).toBe("macOS");
    // Polaris Terminal names its system the way Rust does.
    expect(cliOs("polaris-terminal/v0.2026.11.29.20.57.oss_00 (windows; x86_64)")).toBe("Windows");
    expect(cliOs("polaris-terminal/v0.2026.11.29.20.57.oss_00 (macos; aarch64)")).toBe("macOS");
    expect(cliOs("polaris-terminal/dev (linux; x86_64)")).toBe("Linux");
    expect(cliOs(null)).toBe("Unknown OS");
});

describe("a sign-in that reports its device", () => {
    const DEVICE = "d".repeat(64);
    const withDevice = { ...REQUEST, deviceId: DEVICE, deviceOsVersion: "macOS 15.1" };

    it("carries a per-account key, never the claimed id itself", async () => {
        const opened = await openCliSignIn(withDevice, fixedRandom);
        await answerCliSignIn({ userId: ADA, userCode: opened!.userCode, approve: true });
        expect(await claimCliSignIn(opened!.deviceCode)).toMatchObject({ status: "approved" });
        const key = deviceKeyFor(ADA, DEVICE);
        expect(key).toMatch(/^[a-f0-9]{64}$/);
        expect(key).not.toBe(DEVICE);
        expect(deviceKeyFor("22222222-2222-4222-8222-222222222222", DEVICE)).not.toBe(key);
        expect(minted[0]!.client).toMatchObject({ deviceKey: key, osVersion: "macOS 15.1" });
    });

    it("is refused once approved when its owner blocked the device", async () => {
        blocked = [{ userId: ADA, deviceKey: deviceKeyFor(ADA, DEVICE) }];
        const opened = await openCliSignIn(withDevice, fixedRandom);
        await answerCliSignIn({ userId: ADA, userCode: opened!.userCode, approve: true });
        expect(await claimCliSignIn(opened!.deviceCode)).toEqual({ status: "denied" });
        expect(minted).toHaveLength(0);
    });

    it("does not reach another account's block", async () => {
        blocked = [
            { userId: "22222222-2222-4222-8222-222222222222", deviceKey: deviceKeyFor(ADA, DEVICE) }
        ];
        const opened = await openCliSignIn(withDevice, fixedRandom);
        await answerCliSignIn({ userId: ADA, userCode: opened!.userCode, approve: true });
        expect(await claimCliSignIn(opened!.deviceCode)).toMatchObject({ status: "approved" });
    });
});
