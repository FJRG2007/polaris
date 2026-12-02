/**
 * The conditions a filter gained to match what Gmail, Fastmail, Proton,
 * Outlook and Thunderbird filters can: a sender or recipient by name, address
 * or domain, how this mailbox was addressed, the Reply-To, "has the words",
 * attachment names and types, age, read and starred, the server's spam score,
 * and whether a field is there at all.
 *
 * Every one runs through the server's own pattern runner, so what passes here is
 * what runs on arrival. The encoded-name case is the one the request started
 * from: a name written as RFC 2047 encoded words still matches when typed
 * plainly, without its accents and in any case.
 */

import * as core from "@polaris/core";
import { describe, expect, it } from "vitest";
import { timedPatternTest } from "@/lib/mailbox/pattern-test";

const NOW = Date.parse("2026-11-30T12:00:00Z");

const MESSAGE: core.MailRuleSubject = {
    from: [{ name: "José Álvarez", address: "jose@billing.acme.example" }],
    to: [{ name: "Me", address: "me@example.com" }],
    cc: [{ name: "Team", address: "team@example.com" }],
    replyTo: [{ name: "Support", address: "help@acme.example" }],
    subject: "Invoice 4021",
    text: "Your invoice is attached.",
    listId: "",
    hasAttachments: true,
    size: 40_000,
    headers: { "x-spam-status": "No, score=2.4 required=5.0 tests=BAYES_00" },
    attachments: [
        { name: "invoice-4021.pdf", contentType: "application/pdf" },
        { name: "logo.png", contentType: "image/png" }
    ],
    sentAt: NOW - 10 * 24 * 60 * 60 * 1000,
    now: NOW,
    seen: false,
    flagged: true,
    me: ["me@example.com"]
};

function holds(
    condition: Partial<core.MailRuleCondition> & Pick<core.MailRuleCondition, "field" | "operator">,
    message: core.MailRuleSubject = MESSAGE
): boolean {
    return core.mailConditionHolds({ value: "", ...condition }, message, timedPatternTest);
}

describe("a sender or recipient by part", () => {
    it("matches the display name alone, ignoring case and accents", () => {
        expect(
            holds({ field: "from", operator: "contains", value: "jose alvarez", part: "name" })
        ).toBe(true);
        expect(holds({ field: "from", operator: "is", value: "JOSÉ ÁLVAREZ", part: "name" })).toBe(
            true
        );
        expect(holds({ field: "from", operator: "contains", value: "billing", part: "name" })).toBe(
            false
        );
    });

    it("matches a name sent as RFC 2047 encoded words", () => {
        const encoded: core.MailRuleSubject = {
            ...MESSAGE,
            // "José Álvarez" in base64 and quoted-printable halves.
            from: [
                {
                    name: "=?UTF-8?B?Sm9zw6kg?= =?ISO-8859-1?Q?=C1lvarez?=",
                    address: "jose@billing.acme.example"
                }
            ]
        };
        expect(
            holds({ field: "from", operator: "is", value: "jose alvarez", part: "name" }, encoded)
        ).toBe(true);
        expect(
            holds({ field: "from", operator: "starts-with", value: "José", part: "name" }, encoded)
        ).toBe(true);
        expect(holds({ field: "from", operator: "contains", value: "josé álvarez" }, encoded)).toBe(
            true
        );
        expect(core.mailDecodeWords("=?utf-8?q?Caf=C3=A9_Bar?=")).toBe("Café Bar");
        expect(core.mailDecodeWords("=?x-unknown?B?AAAA?=")).toBe("=?x-unknown?B?AAAA?=");
    });

    it("matches the address alone and the domain alone", () => {
        expect(
            holds({
                field: "from",
                operator: "is",
                value: "jose@billing.acme.example",
                part: "address"
            })
        ).toBe(true);
        expect(
            holds({ field: "from", operator: "contains", value: "álvarez", part: "address" })
        ).toBe(false);
        expect(
            holds({ field: "from", operator: "ends-with", value: "acme.example", part: "domain" })
        ).toBe(true);
        expect(
            holds({ field: "from", operator: "is", value: "billing.acme.example", part: "domain" })
        ).toBe(true);
        expect(
            holds({ field: "from", operator: "is", value: "acme.example", part: "domain" })
        ).toBe(false);
    });

    it("with no part, is an address on its own and still the whole line", () => {
        expect(holds({ field: "from", operator: "is", value: "jose@billing.acme.example" })).toBe(
            true
        );
        expect(
            holds({
                field: "from",
                operator: "is",
                value: "José Álvarez jose@billing.acme.example"
            })
        ).toBe(true);
        expect(
            holds({ field: "from", operator: "is-not", value: "jose@billing.acme.example" })
        ).toBe(false);
    });

    it("looks at To, Cc, any recipient and the Reply-To", () => {
        expect(holds({ field: "to", operator: "is", value: "me", part: "name" })).toBe(true);
        expect(
            holds({ field: "cc", operator: "is", value: "team@example.com", part: "address" })
        ).toBe(true);
        expect(holds({ field: "recipient", operator: "is", value: "Team", part: "name" })).toBe(
            true
        );
        expect(
            holds({ field: "reply-to", operator: "is", value: "acme.example", part: "domain" })
        ).toBe(true);
        expect(
            holds({ field: "reply-to", operator: "not-contains", value: "support", part: "name" })
        ).toBe(false);
    });

    it("runs a pattern over each person's part", () => {
        expect(holds({ field: "from", operator: "matches", value: "^jose\\b", part: "name" })).toBe(
            true
        );
        expect(
            holds({ field: "from", operator: "matches", value: "^billing\\.", part: "domain" })
        ).toBe(true);
        expect(holds({ field: "from", operator: "matches", value: "^acme", part: "domain" })).toBe(
            false
        );
    });
});

describe("how this mailbox was addressed", () => {
    it("tells To from Cc from neither", () => {
        expect(holds({ field: "addressed", operator: "is", value: "to" })).toBe(true);
        expect(holds({ field: "addressed", operator: "is", value: "cc" })).toBe(false);
        const copied = { ...MESSAGE, to: [], cc: [{ name: "", address: "ME@example.com" }] };
        expect(holds({ field: "addressed", operator: "is", value: "cc" }, copied)).toBe(true);
        const blind = { ...MESSAGE, to: [], cc: [] };
        expect(holds({ field: "addressed", operator: "is", value: "bcc" }, blind)).toBe(true);
        expect(holds({ field: "addressed", operator: "is-not", value: "to" }, blind)).toBe(true);
    });

    it("decides nothing when the mailbox's addresses are not known", () => {
        const unknown = { ...MESSAGE, me: [] };
        expect(holds({ field: "addressed", operator: "is", value: "to" }, unknown)).toBe(false);
        expect(holds({ field: "addressed", operator: "is-not", value: "to" }, unknown)).toBe(false);
    });
});

describe("words, attachments and the rest", () => {
    it("finds words in the subject or the text", () => {
        expect(holds({ field: "anywhere", operator: "contains", value: "invoice 4021" })).toBe(
            true
        );
        expect(holds({ field: "anywhere", operator: "contains", value: "attached" })).toBe(true);
        expect(holds({ field: "anywhere", operator: "not-contains", value: "attached" })).toBe(
            false
        );
        expect(holds({ field: "anywhere", operator: "not-contains", value: "refund" })).toBe(true);
    });

    it("matches any attachment's name and type", () => {
        expect(holds({ field: "attachment-name", operator: "ends-with", value: ".pdf" })).toBe(
            true
        );
        expect(holds({ field: "attachment-name", operator: "is", value: "LOGO.PNG" })).toBe(true);
        expect(holds({ field: "attachment-type", operator: "starts-with", value: "image/" })).toBe(
            true
        );
        expect(
            holds({ field: "attachment-type", operator: "is-not", value: "application/pdf" })
        ).toBe(false);
        const bare = { ...MESSAGE, attachments: [] };
        expect(holds({ field: "attachment-name", operator: "contains", value: "pdf" }, bare)).toBe(
            false
        );
        expect(
            holds({ field: "attachment-name", operator: "not-contains", value: "pdf" }, bare)
        ).toBe(true);
    });

    it("compares age in whole days", () => {
        expect(holds({ field: "age", operator: "greater-than", value: "7" })).toBe(true);
        expect(holds({ field: "age", operator: "less-than", value: "7" })).toBe(false);
        const undated = { ...MESSAGE, sentAt: undefined };
        expect(holds({ field: "age", operator: "greater-than", value: "0" }, undated)).toBe(false);
    });

    it("reads the read and starred state", () => {
        expect(holds({ field: "read", operator: "is", value: "no" })).toBe(true);
        expect(holds({ field: "read", operator: "is", value: "yes" })).toBe(false);
        expect(holds({ field: "starred", operator: "is", value: "yes" })).toBe(true);
    });

    it("reads the mail server's spam score from any of the headers it writes", () => {
        expect(holds({ field: "spam-score", operator: "less-than", value: "5" })).toBe(true);
        expect(holds({ field: "spam-score", operator: "greater-than", value: "2" })).toBe(true);
        const spamassassin = { ...MESSAGE, headers: { "x-spam-score": "7.1" } };
        expect(
            holds({ field: "spam-score", operator: "greater-than", value: "5" }, spamassassin)
        ).toBe(true);
        const rspamd = { ...MESSAGE, headers: { "x-rspamd-score": "-1.5" } };
        expect(holds({ field: "spam-score", operator: "less-than", value: "0" }, rspamd)).toBe(
            true
        );
        const none = { ...MESSAGE, headers: {} };
        expect(holds({ field: "spam-score", operator: "less-than", value: "100" }, none)).toBe(
            false
        );
        expect(holds({ field: "spam-score", operator: "greater-than", value: "-100" }, none)).toBe(
            false
        );
    });
});

describe("exists and missing", () => {
    it("asks whether a person, a list or a header is there at all", () => {
        expect(holds({ field: "reply-to", operator: "exists" })).toBe(true);
        expect(
            holds({ field: "reply-to", operator: "not-exists" }, { ...MESSAGE, replyTo: [] })
        ).toBe(true);
        expect(holds({ field: "list", operator: "exists" })).toBe(false);
        expect(holds({ field: "list", operator: "not-exists" })).toBe(true);
        expect(holds({ field: "header", operator: "exists", header: "x-spam-status" })).toBe(true);
        expect(holds({ field: "header", operator: "exists", header: "x-github-reason" })).toBe(
            false
        );
        expect(
            holds(
                { field: "from", operator: "exists", part: "name" },
                { ...MESSAGE, from: [{ name: "", address: "a@b.example" }] }
            )
        ).toBe(false);
    });
});

describe("the request's own filter keeps working", () => {
    it("sender contains notifications@github.com and the text contains coderabbitai[bot]", () => {
        const definition: core.MailFilterDefinition = {
            triggers: [{ id: "arrival", kind: "arrival" }],
            conditions: {
                match: "all",
                groups: [
                    {
                        id: "group0",
                        match: "all",
                        items: [
                            {
                                id: "cond0",
                                kind: "from",
                                operator: "contains",
                                value: "notifications@github.com"
                            },
                            {
                                id: "cond1",
                                kind: "body",
                                operator: "contains",
                                value: "coderabbitai[bot]"
                            }
                        ]
                    }
                ]
            },
            actions: [{ id: "step0", kind: "trash" }]
        };
        const review: core.MailRuleSubject = {
            ...MESSAGE,
            from: [{ name: "coderabbitai[bot]", address: "notifications@github.com" }],
            text: "@coderabbitai[bot] commented on this pull request."
        };
        expect(core.mailFilterMatches(definition, review, timedPatternTest)).toBe(true);
        expect(
            core.mailFilterMatches(
                definition,
                { ...review, text: "A human commented." },
                timedPatternTest
            )
        ).toBe(false);
    });
});

describe("saving the new conditions", () => {
    const save = (item: Record<string, unknown>) =>
        core.mailFilterConditionSchema.safeParse({ id: "cond01", value: "", ...item });

    it("keeps a part only on a sender or recipient", () => {
        const kept = save({ kind: "from", operator: "contains", value: "José", part: "name" });
        expect(kept.success && kept.data.part).toBe("name");
        const dropped = save({ kind: "subject", operator: "contains", value: "x", part: "name" });
        expect(dropped.success && "part" in dropped.data).toBe(false);
        expect(
            save({ kind: "from", operator: "contains", value: "x", part: "nickname" }).success
        ).toBe(false);
    });

    it("takes no value for exists, and asks for one everywhere else", () => {
        const present = save({ kind: "list", operator: "exists", value: "ignored" });
        expect(present.success && present.data.value).toBe("");
        const empty = save({ kind: "subject", operator: "contains" });
        expect(empty.success).toBe(false);
        expect(empty.error?.issues[0]?.message).toBe("Say what to look for");
        expect(save({ kind: "subject", operator: "exists" }).success).toBe(false);
    });

    it("checks the values of the new fields", () => {
        expect(save({ kind: "addressed", operator: "is", value: "CC" }).success).toBe(true);
        expect(save({ kind: "addressed", operator: "is", value: "me" }).success).toBe(false);
        expect(save({ kind: "age", operator: "greater-than", value: "30" }).success).toBe(true);
        expect(save({ kind: "age", operator: "greater-than", value: "1.5" }).success).toBe(false);
        expect(save({ kind: "spam-score", operator: "greater-than", value: "-4.5" }).success).toBe(
            true
        );
        expect(save({ kind: "spam-score", operator: "greater-than", value: "high" }).success).toBe(
            false
        );
        expect(save({ kind: "read", operator: "is", value: "Yes" }).success).toBe(true);
        expect(save({ kind: "starred", operator: "contains", value: "yes" }).success).toBe(false);
    });

    it("accepts the new steps", () => {
        expect(
            core.mailFilterStepSchema.safeParse({ id: "step01", kind: "important" }).success
        ).toBe(true);
        expect(
            core.mailFilterStepSchema.safeParse({ id: "step01", kind: "never-spam" }).success
        ).toBe(true);
    });

    it("writes a filter that uses a part as one an older Polaris reads as never matching", () => {
        const legacy = core.mailFilterLegacy({
            triggers: [{ id: "arrival", kind: "arrival" }],
            conditions: {
                match: "all",
                groups: [
                    {
                        id: "group0",
                        match: "all",
                        items: [
                            {
                                id: "cond0",
                                kind: "from",
                                operator: "contains",
                                value: "jose",
                                part: "name"
                            }
                        ]
                    }
                ]
            },
            actions: [{ id: "step0", kind: "archive" }]
        });
        expect(legacy.conditions).toEqual([]);
    });
});
