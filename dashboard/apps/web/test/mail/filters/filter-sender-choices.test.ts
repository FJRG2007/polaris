/**
 * "Add a condition" offers the sender's name, address and domain by name.
 *
 * A condition on a sender's display name always existed, behind the "Which
 * part" choice of a Sender condition - where nobody found it. The menus now
 * list the three right after "Sender", and each starts the condition that part
 * needs, which then matches like any other sender condition.
 */

import * as core from "@polaris/core";
import { describe, expect, it } from "vitest";
import * as words from "@/app/(app)/mail/settings/rules/filter-words";

const t = ((key: string) => key) as unknown as words.Translator;

describe("the sender entries of the add menus", () => {
    it("come right after Sender, in name, address, domain order", () => {
        const at = words.CONDITION_CHOICES.indexOf("from");
        expect(words.CONDITION_CHOICES.slice(at, at + 4)).toEqual([
            "from",
            "from:name",
            "from:address",
            "from:domain"
        ]);
        expect(words.choiceText("from:name", t)).toBe("rules.kinds.fromName");
        expect(words.choiceText("subject", t)).toBe("rules.kinds.subject");
    });

    it("start the condition the part needs, which matches on that part only", () => {
        const name = { ...words.conditionForChoice("from:name"), value: "Ana Pérez" };
        expect(name).toMatchObject({ kind: "from", part: "name", operator: "contains" });
        expect(words.conditionForChoice("from:domain")).toMatchObject({
            kind: "from",
            part: "domain",
            operator: "is"
        });
        expect(words.conditionForChoice("subject")).toMatchObject({
            kind: "subject",
            operator: "contains"
        });

        const definition: core.MailFilterDefinition = {
            triggers: [{ id: "arrival", kind: "arrival" }],
            conditions: { match: "all", groups: [{ id: "g", match: "all", items: [name] }] },
            actions: []
        };
        const message = (from: core.MailAddress): core.MailRuleSubject => ({
            from: [from],
            to: [],
            cc: [],
            subject: "Hello",
            text: "",
            listId: "",
            hasAttachments: false,
            size: 1
        });
        expect(
            core.mailFilterMatches(
                definition,
                message({ name: "ana perez", address: "x@y.example" })
            )
        ).toBe(true);
        // The address holds the words, the name does not: a name condition passes.
        expect(
            core.mailFilterMatches(
                definition,
                message({ name: "Billing", address: "ana.perez@y.example" })
            )
        ).toBe(false);
    });
});
