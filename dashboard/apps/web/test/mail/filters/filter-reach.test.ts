/**
 * One filter for several mailboxes: kept on the one it was made on, and run on
 * all of its owner's mailboxes, only some, or all but some - on the same shelf,
 * and only when nothing in it belongs to one mailbox (a folder, a label, a
 * forward).
 */

import * as core from "@polaris/core";
import { beforeEach, describe, expect, it, vi } from "vitest";

const HOME = "00000000-0000-4000-8000-000000000001";
const HERE = "00000000-0000-4000-8000-000000000002";
const ELSEWHERE = "00000000-0000-4000-8000-000000000003";

const ownRules = vi.fn();
const sharedRules = vi.fn();
const accountCount = vi.fn(async () => 1);
const ruleCreate = vi.fn(async (..._args: unknown[]) => ({ id: "new-rule" }));
const actOnMessages = vi.fn(async (..._args: unknown[]) => 1);

vi.mock("@polaris/db", () => ({
    prisma: {
        mailRule: {
            findMany: vi.fn(async ({ where }: { where: { accountId: unknown } }) =>
                typeof where.accountId === "string" ? ownRules() : sharedRules(where)
            ),
            updateMany: vi.fn(async () => ({ count: 1 })),
            count: vi.fn(async () => 0),
            findFirst: vi.fn(async () => null),
            create: ruleCreate
        },
        mailMessage: {
            findUnique: vi.fn(async () => ({
                subject: "We are updating our Privacy Policy",
                snippet: "",
                bodyText: null,
                listId: "",
                hasAttachments: false,
                size: 2048,
                fromJson: [{ name: "Shop", address: "legal@shop.example" }],
                toJson: [],
                ccJson: [],
                headers: {}
            }))
        },
        mailBlockedSender: { findFirst: vi.fn(async () => null) },
        mailAccount: {
            findUnique: vi.fn(async () => ({ userId: "u1", orgId: null })),
            count: accountCount
        }
    }
}));
vi.mock("@/lib/mailbox/messages", () => ({
    actOnMessages: (...args: unknown[]) => actOnMessages(...args),
    moveMessages: vi.fn()
}));
vi.mock("@/lib/mailbox/access", () => ({
    ownedAccount: vi.fn(async () => ({ id: HOME, orgId: null }))
}));
vi.mock("@/lib/audit-service", () => ({ recordAudit: vi.fn() }));
vi.mock("@polaris/auth", () => ({ listUserEmails: vi.fn(async () => []) }));

const { applyRulesToMessage, saveFilter } = await import("@/lib/mailbox/rules");

const LEGAL: core.MailFilterDefinition = {
    triggers: [{ id: core.automationNodeId(), kind: "arrival" }],
    conditions: {
        match: "all",
        groups: [
            {
                id: core.automationNodeId(),
                match: "all",
                items: [{ id: core.automationNodeId(), kind: "subject", operator: "contains", value: "privacy policy" }]
            }
        ]
    },
    actions: [{ id: core.automationNodeId(), kind: "trash" }]
};

const MOVING: core.MailFilterDefinition = {
    ...LEGAL,
    actions: [{ id: "s", kind: "move", folder: "f" }]
};

function stored(scope: string, accounts: string[], definition: unknown = LEGAL) {
    return {
        id: `rule-${scope}`,
        accountId: HOME,
        name: "Legal notices",
        enabled: true,
        match: "all",
        conditions: [],
        actions: [],
        stop: false,
        definition,
        scope,
        scopeAccountIds: accounts
    };
}

beforeEach(() => {
    vi.clearAllMocks();
    ownRules.mockResolvedValue([]);
    sharedRules.mockResolvedValue([]);
});

describe("where a filter reaches", () => {
    it("always runs on its own mailbox, and elsewhere only as it says", () => {
        const all = { scope: "all" as const, accounts: [] };
        const only = { scope: "only" as const, accounts: [HERE] };
        const except = { scope: "except" as const, accounts: [HERE] };
        for (const reach of [core.MAIL_FILTER_HOME_ONLY, all, only, except])
            expect(core.mailFilterReaches(reach, HOME, HOME)).toBe(true);
        expect(core.mailFilterReaches(core.MAIL_FILTER_HOME_ONLY, HOME, HERE)).toBe(false);
        expect(core.mailFilterReaches(all, HOME, HERE)).toBe(true);
        expect(core.mailFilterReaches(only, HOME, HERE)).toBe(true);
        expect(core.mailFilterReaches(only, HOME, ELSEWHERE)).toBe(false);
        expect(core.mailFilterReaches(except, HOME, HERE)).toBe(false);
        expect(core.mailFilterReaches(except, HOME, ELSEWHERE)).toBe(true);
    });

    it("keeps a filter that moves, labels or forwards on its own mailbox", () => {
        const all = { scope: "all" as const, accounts: [] };
        expect(core.mailFilterReachIssue({ reach: all, definition: MOVING })).toMatch(
            /stays on its own mailbox/
        );
        expect(
            core.mailFilterReachIssue({ reach: { scope: "only", accounts: [] }, definition: LEGAL })
        ).toBe("Pick the mailboxes");
        expect(core.mailFilterReachIssue({ reach: all, definition: LEGAL })).toBeNull();
    });

    it("saves as its own mailbox only when the screen says nothing", () => {
        const parsed = core.mailFilterSchema.parse({ name: "Old client", definition: LEGAL });
        expect(parsed.reach).toEqual({ scope: "this", accounts: [] });
    });
});

describe("mail arriving in another mailbox", () => {
    it.each([
        ["all", [], true],
        ["only", [HERE], true],
        ["only", [ELSEWHERE], false],
        ["except", [HERE], false],
        ["except", [ELSEWHERE], true]
    ] as const)("a filter set to %s %j is applied: %s", async (scope, accounts, caught) => {
        sharedRules.mockResolvedValue([stored(scope, [...accounts])]);
        const outcome = await applyRulesToMessage(HERE, "m1");
        expect(outcome.applied).toBe(caught);
        if (caught) expect(actOnMessages).toHaveBeenCalledWith("u1", ["m1"], "trash");
    });

    it("looks only at the owner's mailboxes on the same shelf", async () => {
        await applyRulesToMessage(HERE, "m1");
        expect(sharedRules).toHaveBeenCalledWith(
            expect.objectContaining({
                account: { userId: "u1", orgId: null },
                scope: { not: "this" }
            })
        );
    });

    it("never runs a filter tied to its own mailbox elsewhere, whatever the row says", async () => {
        sharedRules.mockResolvedValue([stored("all", [], MOVING)]);
        expect((await applyRulesToMessage(HERE, "m1")).applied).toBe(false);
        expect(actOnMessages).not.toHaveBeenCalled();
    });
});

describe("saving where a filter runs", () => {
    it("refuses a mailbox that is not the owner's on this shelf", async () => {
        accountCount.mockResolvedValueOnce(0);
        await expect(
            saveFilter("u1", HOME, null, {
                name: "Legal notices",
                enabled: true,
                definition: LEGAL,
                reach: { scope: "only", accounts: [ELSEWHERE] }
            })
        ).rejects.toThrow("That mailbox is not one of yours");
        expect(ruleCreate).not.toHaveBeenCalled();
    });

    it("stores the mailboxes it names, without its own", async () => {
        await saveFilter("u1", HOME, null, {
            name: "Legal notices",
            enabled: true,
            definition: LEGAL,
            reach: { scope: "except", accounts: [HERE, HOME] }
        });
        expect(ruleCreate).toHaveBeenCalledWith(
            expect.objectContaining({
                data: expect.objectContaining({ scope: "except", scopeAccountIds: [HERE] })
            })
        );
    });
});
