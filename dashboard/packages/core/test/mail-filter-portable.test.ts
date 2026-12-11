/**
 * Mail filters as a file and as a shared copy, and the rules a filter's scope
 * and owner put on it - declared once, read by the form and the server alike.
 */

import { describe, expect, it } from "vitest";
import {
    MAIL_FILTER_FILE_FORMAT,
    mailFilterFile,
    mailFilterFileSchema,
    mailFilterFromPortable,
    mailFilterPortableNeeds,
    mailFilterSaveSchema,
    mailFilterShareCopy,
    mailFilterToPortable,
    type MailFilterDefinition
} from "../src/index.js";

const FOLDER = "00000000-0000-4000-8000-0000000000f1";
const LABEL = "00000000-0000-4000-8000-0000000000a1";
const MAILBOX = "00000000-0000-4000-8000-000000000001";
const OTHER = "00000000-0000-4000-8000-000000000002";
const ORG = "00000000-0000-4000-8000-0000000000c1";

function definition(actions: MailFilterDefinition["actions"], value = "invoice"): MailFilterDefinition {
    return {
        triggers: [{ id: "trig1", kind: "arrival" }],
        conditions: {
            match: "all",
            groups: [{ id: "grp1", match: "all", items: [{ id: "cnd1", kind: "subject", operator: "contains", value }] }]
        },
        actions
    };
}

const names = {
    folderName: (id: string) => (id === FOLDER ? "Accounts" : undefined),
    labelName: (id: string) => (id === LABEL ? "Bills" : undefined)
};

function save(actions: MailFilterDefinition["actions"], scope: unknown, owner: unknown = { kind: "me" }) {
    return mailFilterSaveSchema.safeParse({
        filter: { name: "Invoices", enabled: true, definition: definition(actions), applyToExisting: false },
        scope,
        owner
    });
}

describe("a filter's scope", () => {
    it("takes all of its owner's mailboxes, or at least one chosen", () => {
        expect(save([{ id: "stp1", kind: "star" }], { kind: "all" }).success).toBe(true);
        expect(save([{ id: "stp1", kind: "star" }], { kind: "selected", mailboxes: [MAILBOX, OTHER] }).success).toBe(true);
        const none = save([{ id: "stp1", kind: "star" }], { kind: "selected", mailboxes: [] });
        expect(none.success).toBe(false);
        expect(none.error?.issues[0]?.message).toBe("Choose at least one mailbox");
    });

    it("applies a filter that moves mail to exactly one mailbox, the folder's", () => {
        const move = [{ id: "stp1", kind: "move" as const, folder: FOLDER }];
        expect(save(move, { kind: "selected", mailboxes: [MAILBOX] }).success).toBe(true);
        for (const scope of [{ kind: "all" }, { kind: "selected", mailboxes: [MAILBOX, OTHER] }]) {
            const refused = save(move, scope);
            expect(refused.success).toBe(false);
            expect(refused.error?.issues[0]?.message).toBe("A filter that moves mail to a folder applies to one mailbox");
        }
    });

    it("keeps an organization's filter off its people's folders, labels and forwards", () => {
        const org = { kind: "org", orgId: ORG };
        expect(save([{ id: "stp1", kind: "archive" }], { kind: "all" }, org).success).toBe(true);
        for (const step of [
            { id: "stp1", kind: "move" as const, folder: FOLDER },
            { id: "stp1", kind: "label" as const, label: LABEL },
            { id: "stp1", kind: "forward" as const, to: "boss@example.com" }
        ]) {
            const refused = save([step], { kind: "selected", mailboxes: [MAILBOX] }, org);
            expect(refused.success).toBe(false);
            expect(refused.error?.issues.map((issue) => issue.message)).toContain(
                "An organization's filter cannot move, label or forward mail"
            );
        }
    });
});

describe("a filters file", () => {
    it("writes folders and labels by name and reads them back to ids", () => {
        const filter = {
            name: "Invoices",
            enabled: true,
            definition: definition([
                { id: "stp1", kind: "move", folder: FOLDER },
                { id: "stp2", kind: "label", label: LABEL },
                { id: "stp3", kind: "star" }
            ])
        };
        const file = mailFilterFile([mailFilterToPortable(filter, names)]);
        const parsed = mailFilterFileSchema.parse(JSON.parse(JSON.stringify(file)));
        expect(parsed.format).toBe(MAIL_FILTER_FILE_FORMAT);
        expect(JSON.stringify(parsed)).not.toContain(FOLDER);
        expect(JSON.stringify(parsed)).not.toContain(LABEL);
        expect(mailFilterPortableNeeds(parsed.filters)).toEqual({ folders: ["Accounts"], labels: ["Bills"] });
        const back = mailFilterFromPortable(parsed.filters[0]!, {
            folder: (name) => (name === "Accounts" ? "new-folder" : undefined),
            label: () => undefined
        });
        expect(back.actions).toEqual([
            { id: "stp1", kind: "move", folder: "new-folder" },
            { id: "stp3", kind: "star" }
        ]);
    });

    it("refuses what is not one, one from a newer Polaris, and one with no filters", () => {
        const good = mailFilterFile([mailFilterToPortable({ name: "A", enabled: true, definition: definition([{ id: "stp1", kind: "star" }]) }, names)]);
        expect(mailFilterFileSchema.safeParse({ ...good, format: "something-else" }).error?.issues[0]?.message).toBe(
            "That is not a Polaris filters file"
        );
        expect(mailFilterFileSchema.safeParse({ ...good, version: 2 }).error?.issues[0]?.message).toBe(
            "That file is from a newer Polaris"
        );
        expect(mailFilterFileSchema.safeParse({ ...good, filters: [] }).error?.issues[0]?.message).toBe(
            "That file has no filters in it"
        );
        // A step pointing at an id rather than a name is not a file's.
        const raw = JSON.parse(JSON.stringify(good));
        raw.filters[0].definition.actions = [{ id: "stp1", kind: "move", folder: FOLDER }];
        expect(mailFilterFileSchema.safeParse(raw).success).toBe(false);
    });
});

describe("a shared copy", () => {
    it("never carries the sender's forwards, ids or own addresses", () => {
        const filter = {
            name: "From the bank",
            enabled: true,
            definition: {
                ...definition([
                    { id: "stp1", kind: "label", label: LABEL },
                    { id: "stp2", kind: "forward", to: "me@personal.example" },
                    { id: "stp3", kind: "archive" }
                ]),
                conditions: {
                    match: "any" as const,
                    groups: [
                        { id: "grp1", match: "all" as const, items: [{ id: "cnd1", kind: "from" as const, operator: "contains" as const, value: "bank.example" }] },
                        { id: "grp2", match: "all" as const, items: [{ id: "cnd2", kind: "to" as const, operator: "is" as const, value: "Me@Work.example" }] }
                    ]
                }
            }
        };
        const copy = mailFilterShareCopy(filter, names, ["me@work.example", "me@personal.example"]);
        expect(copy).not.toBeNull();
        const text = JSON.stringify(copy);
        expect(text).not.toContain("me@work.example".toLowerCase());
        expect(text.toLowerCase()).not.toContain("me@work.example");
        expect(text).not.toContain("me@personal.example");
        expect(text).not.toContain(LABEL);
        expect(copy!.definition.conditions.groups.map((group) => group.id)).toEqual(["grp1"]);
        expect(copy!.definition.actions.map((step) => step.kind)).toEqual(["label", "archive"]);
    });

    it("is nothing when only the sender's own addresses or forwards were left", () => {
        const onlyMine = { name: "Mine", enabled: true, definition: definition([{ id: "stp1", kind: "star" }], "me@work.example") };
        expect(mailFilterShareCopy(onlyMine, names, ["me@work.example"])).toBeNull();
        const onlyForward = {
            name: "Send on",
            enabled: true,
            definition: definition([{ id: "stp1", kind: "forward", to: "me@personal.example" }])
        };
        expect(mailFilterShareCopy(onlyForward, names, [])).toBeNull();
    });
});

describe("a shared copy never catches more than the original", () => {
    const twoConditions = (match: "all" | "any") => ({
        name: "Invoices",
        enabled: true,
        definition: {
            ...definition([{ id: "stp1", kind: "trash" }]),
            conditions: {
                match: "all" as const,
                groups: [
                    {
                        id: "grp1",
                        match,
                        items: [
                            { id: "cnd1", kind: "to" as const, operator: "is" as const, value: "me@work.example" },
                            { id: "cnd2", kind: "subject" as const, operator: "contains" as const, value: "invoice" }
                        ]
                    }
                ]
            }
        }
    });

    it("is refused when a condition on the sender's own address had to hold", () => {
        expect(mailFilterShareCopy(twoConditions("all"), names, ["me@work.example"])).toBeNull();
    });

    it("keeps the rest when the sender's address was only one alternative", () => {
        const copy = mailFilterShareCopy(twoConditions("any"), names, ["me@work.example"]);
        expect(copy?.definition.conditions.groups[0]!.items.map((item) => item.value)).toEqual(["invoice"]);
    });
});
