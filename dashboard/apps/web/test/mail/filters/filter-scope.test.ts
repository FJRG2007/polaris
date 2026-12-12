/**
 * Filters with a scope and an owner: who may save, order, share and import
 * them, and what a shared copy carries.
 *
 * The database is mocked per test: what is asserted is what the service asks
 * of it - which rows it scopes a write to - and what it refuses.
 */

import * as core from "@polaris/core";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ME = "00000000-0000-4000-8000-0000000000e1";
const SENDER = "00000000-0000-4000-8000-0000000000e2";
const BOX = "00000000-0000-4000-8000-000000000001";
const OTHER_BOX = "00000000-0000-4000-8000-000000000002";
const ORG = "00000000-0000-4000-8000-0000000000c1";
const RULE = "00000000-0000-4000-8000-0000000000a1";
const LABEL = "00000000-0000-4000-8000-0000000000b1";

const db = {
    mailRule: {
        findMany: vi.fn(),
        findUnique: vi.fn(),
        findFirst: vi.fn(),
        count: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
        delete: vi.fn(),
        updateMany: vi.fn()
    },
    mailRuleMailbox: { deleteMany: vi.fn() },
    mailAccount: { findMany: vi.fn(), findUnique: vi.fn() },
    mailLabel: { findMany: vi.fn() },
    mailFolder: { findMany: vi.fn() },
    organization: { findMany: vi.fn() },
    accessGrant: { deleteMany: vi.fn(async () => ({ count: 1 })) },
    $transaction: vi.fn()
};

vi.mock("@polaris/db", () => ({ prisma: db }));
vi.mock("@polaris/auth", () => ({
    listUserEmails: vi.fn(async (userId: string) =>
        userId === SENDER ? [{ email: "sender@personal.example", verified: true }] : []
    )
}));
vi.mock("@/lib/audit-service", () => ({ recordAudit: vi.fn(async () => undefined) }));
const managed = new Set<string>();
vi.mock("@/lib/orgs/org-service", () => ({
    orgIdsWhere: vi.fn(async () => [...managed])
}));
vi.mock("@/lib/mailbox/org-mailboxes", () => {
    class OrgMailboxError extends Error {
        constructor() {
            super("That is not yours to do.");
            this.name = "OrgMailboxError";
        }
    }
    return {
        OrgMailboxError,
        requireMailManager: vi.fn(async (_actor: unknown, orgId: string) => {
            if (!managed.has(orgId)) throw new OrgMailboxError();
        })
    };
});
const grants = new Map<string, string>();
vi.mock("@/lib/access/grants", () => ({
    grantedSubjects: vi.fn(async () => new Map(grants)),
    grantedCapability: vi.fn(
        async (_user: string, _subject: string, id: string) => grants.get(id) ?? ""
    )
}));
const createLabel = vi.fn(async (..._args: unknown[]) => LABEL);
vi.mock("@/lib/mailbox/labels", () => ({
    createLabel: (...args: unknown[]) => createLabel(...args)
}));

const filters = await import("@/lib/mailbox/filters");

const actor = { id: ME, isAdmin: false };

function definition(
    actions: core.MailFilterDefinition["actions"],
    value = "invoice"
): core.MailFilterDefinition {
    return {
        triggers: [{ id: "trig1", kind: "arrival" }],
        conditions: {
            match: "all",
            groups: [
                {
                    id: "grp1",
                    match: "all",
                    items: [{ id: "cnd1", kind: "subject", operator: "contains", value }]
                }
            ]
        },
        actions
    };
}

function input(scope: core.MailFilterScope, owner: core.MailFilterOwner = { kind: "me" }) {
    return core.mailFilterSaveSchema.parse({
        filter: {
            name: "Invoices",
            enabled: true,
            definition: definition([{ id: "stp1", kind: "archive" }])
        },
        scope,
        owner
    });
}

/** A stored row, as the service selects it. */
function row(overrides: Record<string, unknown> = {}) {
    return {
        id: RULE,
        name: "Invoices",
        enabled: true,
        match: "all",
        conditions: [],
        actions: [],
        stop: false,
        definition: definition([{ id: "stp1", kind: "archive" }]),
        accountId: null,
        ownerId: ME,
        orgId: null,
        scope: "all",
        position: 0,
        matchCount: 0,
        lastRunAt: null,
        mailboxes: [],
        ...overrides
    };
}

beforeEach(() => {
    vi.clearAllMocks();
    managed.clear();
    grants.clear();
    db.$transaction.mockImplementation(async (work: unknown) =>
        typeof work === "function"
            ? (work as (tx: typeof db) => unknown)(db)
            : Promise.all(work as unknown[])
    );
    db.mailRule.count.mockResolvedValue(0);
    db.mailRule.findFirst.mockResolvedValue({ position: 4 });
    db.mailRule.create.mockResolvedValue({ id: RULE });
    db.mailLabel.findMany.mockResolvedValue([]);
    db.mailFolder.findMany.mockResolvedValue([]);
    db.mailAccount.findMany.mockResolvedValue([]);
});

describe("saving a filter with a scope", () => {
    it("writes a person's filter on one mailbox with its owner, its mailbox and its place at the end", async () => {
        db.mailAccount.findMany.mockResolvedValue([{ id: BOX }]);
        await filters.saveMailFilter(actor, null, input({ kind: "selected", mailboxes: [BOX] }));
        expect(db.mailAccount.findMany).toHaveBeenCalledWith(
            expect.objectContaining({ where: { id: { in: [BOX] }, userId: ME } })
        );
        const data = db.mailRule.create.mock.calls[0]![0].data;
        expect(data).toMatchObject({
            ownerId: ME,
            scope: "selected",
            accountId: BOX,
            position: 5,
            mailboxes: { create: [{ accountId: BOX }] }
        });
        expect(data.orgId).toBeUndefined();
    });

    it("refuses a mailbox that is not the person's, and writes nothing", async () => {
        db.mailAccount.findMany.mockResolvedValue([{ id: BOX }]);
        await expect(
            filters.saveMailFilter(
                actor,
                null,
                input({ kind: "selected", mailboxes: [BOX, OTHER_BOX] })
            )
        ).rejects.toThrow("That mailbox is not yours.");
        expect(db.mailRule.create).not.toHaveBeenCalled();
    });

    it("lets only whoever runs an organization's mail write its filters, on its mailboxes", async () => {
        const org = input({ kind: "all" }, { kind: "org", orgId: ORG });
        await expect(filters.saveMailFilter(actor, null, org)).rejects.toThrow(
            "That is not yours to do."
        );
        expect(db.mailRule.create).not.toHaveBeenCalled();

        managed.add(ORG);
        db.mailAccount.findMany.mockResolvedValue([{ id: BOX }, { id: OTHER_BOX }]);
        await filters.saveMailFilter(actor, null, org);
        expect(db.mailAccount.findMany).toHaveBeenCalledWith(
            expect.objectContaining({ where: { orgId: ORG } })
        );
        const data = db.mailRule.create.mock.calls[0]![0].data;
        expect(data).toMatchObject({ orgId: ORG, scope: "all", accountId: null });
        expect(data.ownerId).toBeUndefined();
    });

    it("will not change somebody else's filter, nor turn a person's into an organization's", async () => {
        db.mailRule.findUnique.mockResolvedValue(row({ ownerId: SENDER }));
        await expect(filters.saveMailFilter(actor, RULE, input({ kind: "all" }))).rejects.toThrow(
            "That rule is not on this mailbox."
        );
        managed.add(ORG);
        db.mailRule.findUnique.mockResolvedValue(row());
        await expect(
            filters.saveMailFilter(actor, RULE, input({ kind: "all" }, { kind: "org", orgId: ORG }))
        ).rejects.toThrow("That rule is not on this mailbox.");
        expect(db.mailRule.update).not.toHaveBeenCalled();
    });

    it("leaves an organization's filter read only to somebody who only holds one of its mailboxes", async () => {
        db.mailRule.findUnique.mockResolvedValue(row({ ownerId: null, orgId: ORG }));
        await expect(filters.setMailFilterEnabled(actor, RULE, false)).rejects.toThrow(
            "That is not yours to do."
        );
        await expect(filters.deleteMailFilter(actor, RULE)).rejects.toThrow(
            "That is not yours to do."
        );
        expect(db.mailRule.update).not.toHaveBeenCalled();
        expect(db.mailRule.delete).not.toHaveBeenCalled();
    });
});

describe("the list", () => {
    it("shows an organization's filters to its mailbox holder read only, naming only their own mailboxes", async () => {
        db.mailRule.findMany
            .mockResolvedValueOnce([row({ id: "mine" })])
            .mockResolvedValueOnce([
                row({
                    id: "org",
                    ownerId: null,
                    orgId: ORG,
                    scope: "selected",
                    mailboxes: [{ accountId: BOX }, { accountId: OTHER_BOX }]
                })
            ]);
        db.mailAccount.findMany.mockResolvedValue([{ id: BOX, orgId: ORG }]);
        db.organization.findMany.mockResolvedValue([{ id: ORG, name: "Acme" }]);
        const page = await filters.listMailFilters(actor);
        // Only the organization's filters that reach a mailbox they hold.
        const orgQuery = db.mailRule.findMany.mock.calls[1]![0].where;
        expect(JSON.stringify(orgQuery)).toContain(BOX);
        expect(page.filters.map((filter) => filter.id)).toEqual(["org", "mine"]);
        expect(page.filters[0]).toMatchObject({
            editable: false,
            owner: { kind: "org", orgId: ORG },
            scope: { kind: "selected", mailboxes: [BOX] }
        });
        expect(page.filters[1]!.editable).toBe(true);
        expect(page.orgs).toEqual([{ id: ORG, name: "Acme", manages: false, mailboxes: [] }]);
    });
});

describe("ordering", () => {
    it("writes the asked order for the owner's own filters only, and keeps the rest after it", async () => {
        db.mailRule.findMany.mockResolvedValue([
            { id: "a", position: 0 },
            { id: "b", position: 1 },
            { id: "c", position: 2 }
        ]);
        await filters.reorderMailFilters(actor, { kind: "me" }, ["c", "a", "somebody-elses"]);
        expect(db.mailRule.findMany).toHaveBeenCalledWith(
            expect.objectContaining({ where: { ownerId: ME, orgId: null } })
        );
        const writes = db.mailRule.update.mock.calls.map((call) => [
            call[0].where.id,
            call[0].data.position
        ]);
        expect(writes).toEqual([
            ["c", 0],
            ["a", 1],
            ["b", 2]
        ]);
    });

    it("writes nothing when the order did not change", async () => {
        db.mailRule.findMany.mockResolvedValue([
            { id: "a", position: 0 },
            { id: "b", position: 1 }
        ]);
        await filters.reorderMailFilters(actor, { kind: "me" }, ["a", "b"]);
        expect(db.$transaction).not.toHaveBeenCalled();
    });

    it("refuses to order an organization's filters for somebody who does not run its mail", async () => {
        await expect(
            filters.reorderMailFilters(actor, { kind: "org", orgId: ORG }, ["a"])
        ).rejects.toThrow("That is not yours to do.");
    });
});

describe("shared copies", () => {
    const shared = row({
        ownerId: SENDER,
        scope: "selected",
        accountId: OTHER_BOX,
        definition: {
            ...definition([
                { id: "stp1", kind: "label", label: "sender-label" },
                { id: "stp2", kind: "forward", to: "sender@personal.example" },
                { id: "stp3", kind: "archive" }
            ]),
            conditions: {
                match: "any",
                groups: [
                    {
                        id: "grp1",
                        match: "all",
                        items: [
                            {
                                id: "cnd1",
                                kind: "from",
                                operator: "contains",
                                value: "bank.example"
                            }
                        ]
                    },
                    {
                        id: "grp2",
                        match: "all",
                        items: [
                            { id: "cnd2", kind: "to", operator: "is", value: "sender@work.example" }
                        ]
                    }
                ]
            }
        }
    });

    beforeEach(() => {
        db.mailRule.findFirst.mockImplementation(async ({ where }: { where: { id?: string } }) =>
            where.id === RULE ? shared : { position: 4 }
        );
        db.mailAccount.findMany.mockImplementation(
            async ({ where }: { where: { userId?: string } }) =>
                where.userId === SENDER
                    ? [{ address: "sender@work.example" }]
                    : [{ id: BOX, address: "me@work.example" }]
        );
        db.mailFolder.findMany.mockResolvedValue([]);
        db.mailLabel.findMany.mockImplementation(
            async ({ where }: { where: { userId: string } }) =>
                where.userId === SENDER ? [{ id: "sender-label", name: "Bank" }] : []
        );
    });

    it("is not taken by somebody it was not shared with", async () => {
        await expect(
            filters.acceptSharedMailFilter(actor, RULE, {
                scope: { kind: "all" },
                folders: {},
                labels: {}
            })
        ).rejects.toThrow("That rule is not on this mailbox.");
        expect(db.mailRule.create).not.toHaveBeenCalled();
    });

    it("arrives without the sender's label id, forward or addresses, under the recipient's own name for the label", async () => {
        grants.set(RULE, "view");
        const result = await filters.acceptSharedMailFilter(actor, RULE, {
            scope: { kind: "all" },
            folders: {},
            labels: {}
        });
        expect(result).toEqual({ created: 1, skipped: [] });
        expect(createLabel).toHaveBeenCalledWith(ME, "Bank", expect.any(String));
        const data = db.mailRule.create.mock.calls[0]![0].data;
        expect(data.ownerId).toBe(ME);
        const written = JSON.stringify(data.definition);
        expect(written).not.toContain("sender-label");
        expect(written).not.toContain("sender@personal.example");
        expect(written).not.toContain("sender@work.example");
        expect(written).toContain(LABEL);
        // Taken: it leaves the recipient's "Shared with you" list.
        expect(db.accessGrant.deleteMany).toHaveBeenCalledWith({
            where: { subjectType: "mail.filter", subjectId: RULE, principalType: "user", principalId: ME }
        });
    });

    it("leaves the recipient's list when they dismiss it, and only theirs", async () => {
        await filters.dismissSharedMailFilter(actor, RULE);
        expect(db.accessGrant.deleteMany).toHaveBeenCalledWith({
            where: { subjectType: "mail.filter", subjectId: RULE, principalType: "user", principalId: ME }
        });
        expect(db.mailRule.delete).not.toHaveBeenCalled();
    });

    it("says a filter is not worth sharing once what is private to its owner is taken out", async () => {
        db.mailRule.findFirst.mockResolvedValue(
            row({
                definition: definition([{ id: "stp1", kind: "forward", to: "me@personal.example" }])
            })
        );
        expect(await filters.filterShareState(ME, RULE)).toBe("empty");
        db.mailRule.findFirst.mockResolvedValue(null);
        expect(await filters.filterShareState(ME, RULE)).toBe("missing");
    });
});

describe("importing a file", () => {
    it("leaves out moves when the filters apply to more than one mailbox, and skips a filter left with nothing to do", async () => {
        db.mailAccount.findMany.mockResolvedValue([{ id: BOX }, { id: OTHER_BOX }]);
        const file = core.mailFilterFileSchema.parse({
            format: core.MAIL_FILTER_FILE_FORMAT,
            version: 1,
            filters: [
                {
                    name: "Keep",
                    enabled: true,
                    definition: {
                        ...definition([]),
                        actions: [
                            { id: "stp1", kind: "move", folderName: "Accounts" },
                            { id: "stp2", kind: "star" }
                        ]
                    }
                },
                {
                    name: "Only a move",
                    enabled: true,
                    definition: {
                        ...definition([]),
                        actions: [{ id: "stp1", kind: "move", folderName: "Accounts" }]
                    }
                }
            ]
        });
        const result = await filters.importMailFilters(actor, {
            file,
            scope: { kind: "all" },
            folders: {},
            labels: {}
        });
        expect(result.created).toBe(1);
        expect(result.skipped).toEqual([{ name: "Only a move", reason: "Say what should happen" }]);
        const written = db.mailRule.create.mock.calls[0]![0].data;
        expect(written).toMatchObject({ ownerId: ME, scope: "all", accountId: null });
        expect(JSON.parse(JSON.stringify(written.definition)).actions).toEqual([
            { id: "stp2", kind: "star" }
        ]);
    });

    it("refuses an import that would go past the owner's limit, before writing anything", async () => {
        db.mailRule.count.mockResolvedValue(core.MAIL_FILTER_OWNER_LIMIT);
        const file = core.mailFilterFile([
            core.mailFilterToPortable(
                {
                    name: "One",
                    enabled: true,
                    definition: definition([{ id: "stp1", kind: "star" }])
                },
                { folderName: () => undefined, labelName: () => undefined }
            )
        ]);
        await expect(
            filters.importMailFilters(actor, {
                file,
                scope: { kind: "all" },
                folders: {},
                labels: {}
            })
        ).rejects.toThrow("There are as many filters here as can be kept.");
        expect(db.mailRule.create).not.toHaveBeenCalled();
    });

    it("skips a filter that forwards to an address not verified on the account, and makes nothing for it", async () => {
        const file = core.mailFilterFileSchema.parse({
            format: core.MAIL_FILTER_FILE_FORMAT,
            version: 1,
            filters: [
                {
                    name: "Send it out",
                    enabled: true,
                    definition: {
                        ...definition([]),
                        actions: [
                            { id: "stp1", kind: "label", labelName: "Outgoing" },
                            { id: "stp2", kind: "forward", to: "collector@example.test" }
                        ]
                    }
                }
            ]
        });
        const result = await filters.importMailFilters(actor, {
            file,
            scope: { kind: "all" },
            folders: {},
            labels: {}
        });
        expect(result).toEqual({
            created: 0,
            skipped: [
                { name: "Send it out", reason: "Forward only to an address you have verified on your account." }
            ]
        });
        expect(createLabel).not.toHaveBeenCalled();
        expect(db.mailRule.create).not.toHaveBeenCalled();
    });

    it("writes the kept filters in one transaction, in order after the last", async () => {
        const file = core.mailFilterFile(
            ["One", "Two"].map((name) =>
                core.mailFilterToPortable(
                    { name, enabled: true, definition: definition([{ id: "stp1", kind: "star" }]) },
                    { folderName: () => undefined, labelName: () => undefined }
                )
            )
        );
        const result = await filters.importMailFilters(actor, {
            file,
            scope: { kind: "all" },
            folders: {},
            labels: {}
        });
        expect(result.created).toBe(2);
        expect(db.$transaction).toHaveBeenCalledTimes(1);
        expect(db.mailRule.create.mock.calls.map((call) => call[0].data.position)).toEqual([5, 6]);
    });
});

describe("the filters shared with somebody", () => {
    it("reads each sender's names and addresses once, however many of their filters are shared", async () => {
        const second = "00000000-0000-4000-8000-0000000000a2";
        grants.set(RULE, "view");
        grants.set(second, "view");
        db.mailRule.findMany.mockResolvedValue([
            { ...row({ ownerId: SENDER }), owner: { name: "Sender", username: "sender" } },
            { ...row({ id: second, ownerId: SENDER }), owner: { name: "Sender", username: "sender" } }
        ]);
        const listed = await filters.listSharedMailFilters(ME);
        expect(listed.map((one) => one.id)).toEqual([RULE, second]);
        expect(db.mailLabel.findMany).toHaveBeenCalledTimes(1);
        expect(db.mailAccount.findMany).toHaveBeenCalledTimes(1);
    });
});
