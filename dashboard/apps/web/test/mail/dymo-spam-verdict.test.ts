/**
 * What Dymo API's spam plugin answers, and what the junk filter does with it.
 *
 * The fixtures are the response documented for the data verifier's spam plugin
 * (`isValidDataRaw({ email, plugins: ["spam"] })` -> `email.plugins.spam`).
 * The filter half pins that a paid lookup is reached only for a live arrival
 * the local filter did not already file and the person did not vouch for.
 */

import * as core from "@polaris/core";
import { beforeEach, describe, expect, it, vi } from "vitest";

const isValidDataRaw = vi.fn(async (_input: unknown): Promise<unknown> => ({}));
const senderIsSpam = vi.fn(async (_address: string): Promise<boolean | null> => null);
const findFeedback = vi.fn(async (_args: unknown): Promise<{ verdict: string } | null> => null);
let switchedOn = true;
/** What this check filed, by `accountId:messageKey`. */
let filed = new Map<string, { sender: string; returnedAt: Date | null }>();
const filedKey = (where: { accountId_messageKey: { accountId: string; messageKey: string } }) =>
    `${where.accountId_messageKey.accountId}:${where.accountId_messageKey.messageKey}`;

vi.mock("dymo-api", () => ({
    default: class {
        public isValidDataRaw = (input: unknown) => isValidDataRaw(input);
    }
}));

// The gate itself is pinned by `test/access/metered-gate.test.ts`; here it only
// has to pass the request through.
vi.mock("@/lib/integrations/provider-pause", () => ({
    whileServing: async (_provider: string, _name: string, ask: () => Promise<unknown>) => ask()
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        mailSpamFeedback: { findUnique: (args: unknown) => findFeedback(args) },
        mailSpamFiled: {
            findUnique: async ({ where }: { where: Parameters<typeof filedKey>[0] }) =>
                filed.get(filedKey(where)) ?? null,
            findFirst: async ({ where }: { where: { accountId: string; sender: string } }) =>
                [...filed.entries()].find(
                    ([key, row]) =>
                        key.startsWith(`${where.accountId}:`) &&
                        row.sender === where.sender &&
                        row.returnedAt !== null
                ) ?? null,
            update: async ({ where, data }: { where: Parameters<typeof filedKey>[0]; data: { returnedAt: Date } }) => {
                const row = filed.get(filedKey(where));
                if (row) row.returnedAt = data.returnedAt;
                return row;
            },
            upsert: async ({
                where,
                create
            }: {
                where: Parameters<typeof filedKey>[0];
                create: { sender: string };
            }) => {
                if (!filed.has(filedKey(where))) filed.set(filedKey(where), { sender: create.sender, returnedAt: null });
                return filed.get(filedKey(where));
            },
            deleteMany: async () => ({ count: 0 })
        }
    }
}));

vi.mock("@/lib/mailbox/sender-reputation", () => ({ senderReputation: async () => [] }));

vi.mock("@/lib/mailbox/dymo-spam", async (actual) => ({
    ...(await actual<typeof import("@/lib/mailbox/dymo-spam")>()),
    senderIsSpam: (address: string) => senderIsSpam(address),
    senderVerdict: async (address: string) => {
        const listed = await senderIsSpam(address);
        return listed === null ? null : listed ? "Dymo API lists this sender as spam" : "";
    },
    dymoSpamSettings: async () => ({ enabled: switchedOn })
}));

const { checkEmailSpam } = await import("@/lib/integrations/dymo");
const { withSenderSpamCheck } = await import("@/lib/mailbox/spam");
const { DYMO_SPAM_REASON } = await import("@/lib/mailbox/dymo-spam");

/** The documented email result, with the plugin's answer. */
function documented(plugins: Record<string, unknown>): unknown {
    return {
        email: {
            valid: true,
            fraud: false,
            proxiedEmail: false,
            freeSubdomain: false,
            corporate: false,
            email: "test@test.com",
            realUser: "test",
            didYouMean: null,
            noReply: false,
            customTLD: false,
            domain: "test.com",
            roleAccount: false,
            plugins
        }
    };
}

beforeEach(() => {
    isValidDataRaw.mockReset();
    senderIsSpam.mockReset().mockResolvedValue(true);
    findFeedback.mockReset().mockResolvedValue(null);
    switchedOn = true;
    filed = new Map();
});

describe("the documented answer", () => {
    it("asks for the email with the spam plugin and nothing else", async () => {
        isValidDataRaw.mockResolvedValue(documented({ spam: false }));
        await checkEmailSpam("key", "sender@test.com");
        expect(isValidDataRaw).toHaveBeenCalledWith({ email: "sender@test.com", plugins: ["spam"] });
    });

    it("reads spam: true as spam and spam: false as not", async () => {
        isValidDataRaw.mockResolvedValueOnce(documented({ spam: true }));
        expect(await checkEmailSpam("key", "a@test.com")).toEqual({ spam: true, fraud: false });
        isValidDataRaw.mockResolvedValueOnce(documented({ spam: false }));
        expect(await checkEmailSpam("key", "b@test.com")).toEqual({ spam: false, fraud: false });
    });

    it("reads an answer without the plugin as no verdict, never as clean or as a failure", async () => {
        for (const answer of [
            documented({}),
            documented({ spam: "not available on this plan" }),
            { email: { valid: true } },
            {},
            null
        ]) {
            isValidDataRaw.mockResolvedValueOnce(answer);
            expect(await checkEmailSpam("key", "a@test.com")).toEqual({ spam: null, fraud: false });
        }
    });

    it("reads the address's fraud verdict from the same answer", async () => {
        isValidDataRaw.mockResolvedValueOnce({ email: { valid: true, fraud: true, plugins: { spam: false } } });
        expect(await checkEmailSpam("key", "a@test.com")).toEqual({ spam: false, fraud: true });
        isValidDataRaw.mockResolvedValueOnce({ email: { fraud: "unknown", plugins: { spam: false } } });
        expect(await checkEmailSpam("key", "b@test.com")).toEqual({ spam: false, fraud: false });
    });
});

describe("the junk filter", () => {
    const stranger: core.SpamKnowledge = {
        knownContact: false,
        writtenTo: false,
        blocked: false,
        reputation: [],
        contentScore: 0
    };
    const clean: core.SpamJudgement = {
        score: 10,
        verdict: "clean",
        signals: [],
        reason: "",
        reasons: [],
        fingerprint: "fp"
    };

    it("files a live arrival Dymo lists as spam", async () => {
        const judged = await withSenderSpamCheck("acc", "<m@x>", "s@spam.example", stranger, clean, true);
        expect(senderIsSpam).toHaveBeenCalledWith("s@spam.example");
        expect(judged.verdict).toBe("junk");
        expect(judged.score).toBeGreaterThanOrEqual(core.SPAM_THRESHOLDS.junk);
        expect(judged.reason).toBe(DYMO_SPAM_REASON);
        expect(judged.reasons[0]).toBe(DYMO_SPAM_REASON);
    });

    it("leaves the message as judged when Dymo says no or has no verdict", async () => {
        senderIsSpam.mockResolvedValueOnce(false);
        expect(await withSenderSpamCheck("acc", "<m@x>", "s@ok.example", stranger, clean, true)).toBe(clean);
        senderIsSpam.mockResolvedValueOnce(null);
        expect(await withSenderSpamCheck("acc", "<m@x>", "s@ok.example", stranger, clean, true)).toBe(clean);
    });

    it("never asks about mail that is not arriving now (sync, re-sync, import, refill)", async () => {
        expect(await withSenderSpamCheck("acc", "<m@x>", "s@spam.example", stranger, clean, false)).toBe(clean);
        expect(senderIsSpam).not.toHaveBeenCalled();
    });

    it("does not spend a request on a message the local filter already filed", async () => {
        const junk = { ...clean, score: 90, verdict: "junk" as const };
        expect(await withSenderSpamCheck("acc", "<m@x>", "s@spam.example", stranger, junk, true)).toBe(junk);
        expect(senderIsSpam).not.toHaveBeenCalled();
    });

    it("never asks about somebody the person vouched for", async () => {
        const vouched: core.SpamKnowledge[] = [
            { ...stranger, writtenTo: true },
            { ...stranger, knownContact: true },
            { ...stranger, reputation: [{ kind: "sender", junkCount: 0, goodCount: 1 }] }
        ];
        for (const known of vouched)
            expect(await withSenderSpamCheck("acc", "<m@x>", "s@spam.example", known, clean, true)).toBe(clean);
        expect(senderIsSpam).not.toHaveBeenCalled();
    });

    it("asks nothing while the administrator has it switched off", async () => {
        switchedOn = false;
        expect(await withSenderSpamCheck("acc", "<m@x>", "s@spam.example", stranger, clean, true)).toBe(clean);
        expect(senderIsSpam).not.toHaveBeenCalled();
    });

    it("leaves a message it filed where somebody put it, and stops filing that sender", async () => {
        const first = await withSenderSpamCheck("acc", "<m1@x>", "S@Spam.example", stranger, clean, true);
        expect(first.verdict).toBe("junk");
        expect(filed.get("acc:<m1@x>")).toEqual({ sender: "s@spam.example", returnedAt: null });

        // Moved back out of Junk (here or on another client): back in the inbox,
        // usually already read, so not live - and still recognized.
        expect(await withSenderSpamCheck("acc", "<m1@x>", "s@spam.example", stranger, clean, false)).toBe(clean);
        expect(filed.get("acc:<m1@x>")?.returnedAt).toBeInstanceOf(Date);

        senderIsSpam.mockClear();
        expect(await withSenderSpamCheck("acc", "<m2@x>", "s@spam.example", stranger, clean, true)).toBe(clean);
        expect(senderIsSpam).not.toHaveBeenCalled();
        // Only in this mailbox: another one still gets the check.
        expect((await withSenderSpamCheck("other", "<m3@x>", "s@spam.example", stranger, clean, true)).verdict).toBe(
            "junk"
        );
    });

    it("never moves back into Junk a message the person took out of it", async () => {
        findFeedback.mockResolvedValueOnce({ verdict: "good" });
        expect(await withSenderSpamCheck("acc", "<m@x>", "s@spam.example", stranger, clean, true)).toBe(clean);
        expect(senderIsSpam).not.toHaveBeenCalled();
    });
});
