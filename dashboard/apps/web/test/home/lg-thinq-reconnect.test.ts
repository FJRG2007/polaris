/**
 * Putting a token on an LG ThinQ connection again: a token that works clears the
 * refusal, and one already on a second connection folds the empty, refused one
 * into it instead of leaving the house two rows for one LG account.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

interface Row {
    id: string;
    installedAppId: string;
    brand: string;
    connection: string;
    label: string;
    secret: string;
    status: string;
    statusNote: string | null;
    identityKey: string | null;
    lastSyncedAt: Date | null;
}

let rows: Row[] = [];

vi.mock("@polaris/config", () => ({ loadEnv: () => ({ POLARIS_MASTER_KEY: "test-key" }) }));
vi.mock("@polaris/storage", () => ({
    encryptSecret: (plaintext: string) => ({
        ciphertext: Buffer.from(plaintext, "utf8"),
        nonce: Buffer.from("nonce", "utf8"),
        keyId: "key-1"
    }),
    decryptSecret: (blob: { ciphertext: Buffer }) => blob.ciphertext.toString("utf8")
}));

type Where = { id?: string | { not: string }; identityKey?: string };
const matches = (row: Row, where: Where) =>
    (typeof where.id !== "string" || row.id === where.id) &&
    (typeof where.id !== "object" || row.id !== where.id.not) &&
    (where.identityKey === undefined || row.identityKey === where.identityKey);

vi.mock("@polaris/db", () => {
    const prisma = {
        setting: { findMany: async () => [], deleteMany: async () => ({ count: 0 }) },
        placeDeviceAccount: {
            findFirst: async ({ where }: { where: Where }) =>
                rows.find((row) => matches(row, where)) ?? null,
            update: async ({ where, data }: { where: Where; data: Partial<Row> }) => {
                const row = rows.find((each) => matches(each, where))!;
                Object.assign(row, data);
                return { ...row, _count: { devices: 0 } };
            },
            deleteMany: async ({ where }: { where: Where }) => {
                rows = rows.filter((row) => !matches(row, where));
                return { count: 1 };
            }
        },
        placeDevice: { count: async () => 0 },
        placeDeviceEvent: { findMany: async () => [] },
        userBadgeSeen: { deleteMany: async () => ({ count: 0 }) },
        $transaction: async (work: Promise<unknown>[]) => Promise.all(work)
    };
    return { prisma };
});

const { reconnectAccount } = await import("@polaris-app/places/src/lib/device-accounts");
const { lgThinqDriver } = await import("@polaris-app/places/src/lib/drivers/lg-thinq");

const token = "thinqpat_example_token_0001";

function row(id: string, held: string, status: string): Row {
    return {
        id,
        installedAppId: "app-1",
        brand: "LG",
        connection: "lg-thinq",
        label: id,
        secret: JSON.stringify({
            c: Buffer.from(JSON.stringify({ token: held, country: "ES" })).toString("base64"),
            n: Buffer.from("nonce").toString("base64"),
            k: "key-1"
        }),
        status,
        statusNote: status === "ok" ? null : "refused",
        identityKey: lgThinqDriver.identity!({ token: held, country: "ES" }),
        lastSyncedAt: null
    };
}

const input = { connection: "lg-thinq", label: "", fields: { token, country: "ES" } };

describe("reconnecting an LG ThinQ account", () => {
    beforeEach(() => {
        vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ response: [] })));
    });

    it("clears the refusal when the token works", async () => {
        rows = [row("old", "thinqpat_example_token_0000", "unauthorized")];
        await reconnectAccount("app-1", "old", input);
        expect(rows[0]).toMatchObject({ status: "ok", statusNote: null });
    });

    it("folds an empty refused row into the one already holding that token", async () => {
        rows = [row("old", "thinqpat_example_token_0000", "unauthorized"), row("new", token, "ok")];
        const kept = await reconnectAccount("app-1", "old", input);
        expect(kept.id).toBe("new");
        expect(rows.map((each) => each.id)).toEqual(["new"]);
    });

    it("keeps the token out of the identity it is told apart by", () => {
        expect(lgThinqDriver.identity!({ token, country: "es" })).not.toContain(token);
    });
});
