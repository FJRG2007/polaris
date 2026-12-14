/**
 * The block list at any size.
 *
 * Blocks used to be one filter each, so a mailbox could block at most as many
 * senders as it could hold filters (a hundred), and the Blocked screen read
 * every filter to show them (BUG-0275). They now live in a table of their own:
 * the screen reads one bounded page, searched by a prefix on an indexed column;
 * an arrival asks one indexed question; and a block saved as a filter by an
 * older Polaris moves over without being lost.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const blockFindMany = vi.fn(async (..._args: unknown[]): Promise<unknown[]> => []);
const blockCount = vi.fn(async (..._args: unknown[]) => 0);
const blockFindFirst = vi.fn(async (..._args: unknown[]): Promise<unknown> => null);
const blockFindUnique = vi.fn(async (..._args: unknown[]): Promise<unknown> => null);
const blockCreate = vi.fn(async (args: { data: Record<string, unknown> }) => ({
    id: "00000000-0000-4000-8000-0000000000b1",
    caught: 0,
    createdAt: new Date("2026-12-01T00:00:00Z"),
    name: "",
    ...args.data
}));
const blockCreateMany = vi.fn(async (args: { data: unknown[] }) => ({ count: args.data.length }));
const blockDeleteMany = vi.fn(async (..._args: unknown[]) => ({ count: 2 }));
const blockUpdate = vi.fn(async (..._args: unknown[]) => ({}));
const messageFindUnique = vi.fn(async (..._args: unknown[]): Promise<unknown> => null);
const listRules = vi.fn(async (..._args: unknown[]): Promise<unknown[]> => []);
const deleteRule = vi.fn(async (..._args: unknown[]) => undefined);
const applyDefinitionToInbox = vi.fn(async (..._args: unknown[]) => 0);

vi.mock("@polaris/db", () => ({
    prisma: {
        mailBlockedSender: {
            findMany: blockFindMany,
            count: blockCount,
            findFirst: blockFindFirst,
            findUnique: blockFindUnique,
            create: blockCreate,
            createMany: blockCreateMany,
            deleteMany: blockDeleteMany,
            update: blockUpdate
        },
        mailMessage: { findUnique: messageFindUnique }
    }
}));
vi.mock("@/lib/mailbox/access", () => ({ ownedAccount: vi.fn(async () => ({ id: "acc-1" })) }));
vi.mock("@/lib/audit-service", () => ({ recordAudit: vi.fn(async () => undefined) }));
vi.mock("@/lib/mailbox/rules", () => ({
    listRules: (...args: unknown[]) => listRules(...args),
    deleteRule: (...args: unknown[]) => deleteRule(...args),
    applyDefinitionToInbox: (...args: unknown[]) => applyDefinitionToInbox(...args)
}));

const blocking = await import("@/lib/mailbox/blocking");
const values = await import("@/lib/mailbox/block-value");
const { blockedArrival } = await import("@/lib/mailbox/blocked-arrival");

beforeEach(() => vi.clearAllMocks());

describe("what a block is written as", () => {
    it("reads an address and a domain the same on the screen and the server", () => {
        expect(values.blockValueOf("  Ada@Example.COM ")).toEqual({
            value: "ada@example.com",
            kind: "address",
            domain: "example.com"
        });
        expect(values.blockValueOf("<ada@example.com>")?.value).toBe("ada@example.com");
        expect(values.blockValueOf("@Example.com")).toEqual({
            value: "example.com",
            kind: "domain",
            domain: "example.com"
        });
        expect(values.blockValueOf("mailto:ada@example.com")?.kind).toBe("address");
    });

    it("refuses what is neither", () => {
        for (const bad of ["", "   ", "localhost", "ada@", "@", "a b@example.com", "-bad.com"])
            expect(values.blockValueOf(bad)).toBeNull();
    });

    it("catches a sender by their address, their domain and every domain above it", () => {
        expect(values.blockCandidates("news@mail.shop.example.com")).toEqual([
            "news@mail.shop.example.com",
            "mail.shop.example.com",
            "shop.example.com",
            "example.com"
        ]);
        expect(values.blockCandidates("not an address")).toEqual([]);
    });
});

describe("the list on the Blocked screen", () => {
    it("reads one bounded page, newest first, with the total", async () => {
        const rows = Array.from({ length: 51 }, (_, index) => ({
            id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
            value: `sender${index}@example.com`,
            kind: "address",
            name: "",
            action: "trash",
            caught: 0,
            createdAt: new Date("2026-12-01T00:00:00Z")
        }));
        blockFindMany.mockResolvedValueOnce(rows);
        blockCount.mockResolvedValueOnce(1_000_000);

        const page = await blocking.listBlockedSenders("u1", "acc-1");

        expect(page.items).toHaveLength(50);
        expect(page.total).toBe(1_000_000);
        expect(page.next).toBe(rows[49]!.id);
        const asked = blockFindMany.mock.calls[0]![0] as Record<string, unknown>;
        expect(asked.take).toBe(51);
        expect(asked.where).toEqual({ accountId: "acc-1" });
        expect(asked.orderBy).toEqual([{ createdAt: "desc" }, { id: "desc" }]);
    });

    it("searches the address, the domain and the name by prefix, and pages on", async () => {
        await blocking.listBlockedSenders("u1", "acc-1", {
            query: "  ACME ",
            after: "00000000-0000-4000-8000-000000000049"
        });
        const asked = blockFindMany.mock.calls[0]![0] as Record<string, unknown>;
        const where = {
            accountId: "acc-1",
            OR: [
                { value: { startsWith: "acme" } },
                { domain: { startsWith: "acme" } },
                { nameKey: { startsWith: "acme" } }
            ]
        };
        expect(asked.where).toEqual(where);
        expect(asked.cursor).toEqual({ id: "00000000-0000-4000-8000-000000000049" });
        expect(asked.skip).toBe(1);
        // The count answers for the same search, not for the whole list.
        expect(blockCount).toHaveBeenCalledWith({ where });
    });

    it("never asks for more than two hundred rows at once", async () => {
        await blocking.listBlockedSenders("u1", "acc-1", { take: 100_000 });
        expect((blockFindMany.mock.calls[0]![0] as { take: number }).take).toBe(201);
    });
});

describe("adding, importing and removing", () => {
    it("blocks a domain, keeps the name it was shown under, and clears the inbox behind it", async () => {
        const input = values.blockInputSchema.parse({
            value: "@Spam.Example",
            name: "  Spam   Co ",
            as: "junk"
        });
        const added = await blocking.blockSender("u1", "acc-1", input);
        expect(added).toMatchObject({ value: "spam.example", kind: "domain", as: "junk" });
        expect(blockCreate.mock.calls[0]![0].data).toMatchObject({
            value: "spam.example",
            domain: "spam.example",
            name: "Spam Co",
            nameKey: "spam co",
            action: "junk"
        });
        const definition = applyDefinitionToInbox.mock.calls[0]![1] as {
            conditions: { groups: { match: string; items: { value: string }[] }[] };
        };
        expect(definition.conditions.groups[0]!.match).toBe("any");
        expect(definition.conditions.groups[0]!.items.map((item) => item.value)).toEqual([
            "spam.example",
            ".spam.example"
        ]);
    });

    it("leaves a sender already blocked alone", async () => {
        blockFindUnique.mockResolvedValueOnce({
            id: "b0",
            value: "ada@example.com",
            kind: "address",
            name: "",
            action: "trash",
            caught: 3,
            createdAt: new Date()
        });
        const input = values.blockInputSchema.parse({ value: "ada@example.com" });
        expect((await blocking.blockSender("u1", "acc-1", input))?.caught).toBe(3);
        expect(blockCreate).not.toHaveBeenCalled();
    });

    it("refuses one past the cap, in a sentence the screen can translate", async () => {
        blockCount.mockResolvedValueOnce(blocking.BLOCKED_LIMIT);
        const input = values.blockInputSchema.parse({ value: "ada@example.com" });
        await expect(blocking.blockSender("u1", "acc-1", input)).rejects.toThrow(
            "This mailbox has as many blocked senders as it can hold."
        );
    });

    it("imports a batch once per value, skipping what is already there", async () => {
        const rows = ["a@example.com", "A@example.com", "example.org"].map((value) =>
            values.blockInputSchema.parse({ value })
        );
        expect(await blocking.importBlockedSenders("u1", "acc-1", rows)).toBe(2);
        const asked = blockCreateMany.mock.calls[0]![0] as {
            data: unknown[];
            skipDuplicates: boolean;
        };
        expect(asked.data).toHaveLength(2);
        expect(asked.skipDuplicates).toBe(true);
    });

    it("removes many at once, only on the mailbox asked about", async () => {
        expect(await blocking.unblockSenders("u1", "acc-1", ["b1", "b2"])).toBe(2);
        expect(blockDeleteMany).toHaveBeenCalledWith({
            where: { accountId: "acc-1", id: { in: ["b1", "b2"] } }
        });
    });
});

describe("blocks saved as filters by an older Polaris", () => {
    it("move into the list with what they caught, and their filters go", async () => {
        listRules.mockResolvedValueOnce([
            {
                id: "rule-block",
                name: "Block ada@example.com",
                enabled: true,
                position: 0,
                matchCount: 7,
                lastRunAt: null,
                definition: {
                    triggers: [{ id: "arrival", kind: "arrival" }],
                    conditions: {
                        match: "all",
                        groups: [
                            {
                                id: "g",
                                match: "all",
                                items: [
                                    {
                                        id: "c",
                                        kind: "from",
                                        operator: "is",
                                        value: "Ada@Example.com"
                                    }
                                ]
                            }
                        ]
                    },
                    actions: [{ id: "s", kind: "trash" }]
                }
            },
            {
                id: "rule-other",
                name: "Newsletters",
                enabled: true,
                position: 1,
                matchCount: 0,
                lastRunAt: null,
                definition: {
                    triggers: [{ id: "arrival", kind: "arrival" }],
                    conditions: {
                        match: "all",
                        groups: [
                            {
                                id: "g",
                                match: "all",
                                items: [
                                    {
                                        id: "c",
                                        kind: "subject",
                                        operator: "contains",
                                        value: "news"
                                    }
                                ]
                            }
                        ]
                    },
                    actions: [{ id: "s", kind: "archive" }]
                }
            }
        ]);
        expect(await blocking.adoptFilterBlocks("u1", "acc-1")).toBe(1);
        expect(blockCreateMany.mock.calls[0]![0]).toEqual({
            data: [
                {
                    accountId: "acc-1",
                    value: "ada@example.com",
                    kind: "address",
                    domain: "example.com",
                    action: "trash",
                    caught: 7
                }
            ],
            skipDuplicates: true
        });
        expect(deleteRule).toHaveBeenCalledTimes(1);
        expect(deleteRule).toHaveBeenCalledWith("u1", "acc-1", "rule-block");
    });
});

describe("a message arriving from somebody blocked", () => {
    it("is found with one indexed lookup of the address and its domains", async () => {
        messageFindUnique.mockResolvedValueOnce({
            fromJson: [{ name: "News", address: "News@Mail.Spam.Example" }]
        });
        blockFindFirst.mockResolvedValueOnce({ id: "b9", action: "junk" });
        expect(await blockedArrival("acc-1", "m1")).toEqual({ id: "b9", action: "junk" });
        expect(blockFindFirst).toHaveBeenCalledWith({
            where: {
                accountId: "acc-1",
                value: { in: ["news@mail.spam.example", "mail.spam.example", "spam.example"] }
            },
            select: { id: true, action: true }
        });
    });

    it("is let through when the list cannot be read, rather than stopping the sync", async () => {
        messageFindUnique.mockResolvedValueOnce({
            fromJson: [{ name: "", address: "a@example.com" }]
        });
        blockFindFirst.mockRejectedValueOnce(new Error("connection reset"));
        const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
        expect(await blockedArrival("acc-1", "m1")).toBeNull();
        quiet.mockRestore();
    });
});
