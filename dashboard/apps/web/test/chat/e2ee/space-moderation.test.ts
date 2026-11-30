/**
 * A space's signed moderation rules (docs/chat-e2ee-moderation.md).
 *
 * The matcher is what every member's device runs over what it sends and
 * opens; the store is what refuses a record that is not signed by the writer's
 * published account key, is for another space, or is not newer than the one
 * held - so a stale or forged record never reaches a member.
 */

import * as account from "@polaris/chat-crypto/account-key";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as rules from "../../../src/lib/chat/space-moderation-rules";

const SPACE = "018f2b7a-0000-7000-8000-0000000000a1";
const ADMIN = "018f2b7a-0000-7000-8000-0000000000b1";

const settings = new Map<string, string>();
const accountKey = vi.fn();
const standing = vi.fn(async (): Promise<string | null> => "admin");

vi.mock("@polaris/db", () => ({
    prisma: {
        chatAccountKey: { findUnique: (...args: unknown[]) => accountKey(...args) },
        user: { findUnique: vi.fn(async () => ({ name: "Ada" })) }
    }
}));
vi.mock("@/lib/setting-store", () => ({
    getSetting: vi.fn(async (key: string) => settings.get(key) ?? null),
    setSetting: vi.fn(async (key: string, value: string | null) => void (value === null ? settings.delete(key) : settings.set(key, value))),
    swapSetting: vi.fn(async (key: string, expected: string | null, value: string) => {
        if ((settings.get(key) ?? null) !== expected) return false;
        settings.set(key, value);
        return true;
    })
}));
vi.mock("../../../src/lib/chat/access", () => {
    class ChatAccessError extends Error {
        constructor(readonly text: { key: string }) {
            super(text.key);
        }
    }
    return {
        ChatAccessError,
        spaceAccess: vi.fn(async () => standing()),
        requireSpace: vi.fn(async (_actor: unknown, _space: string, minimum?: string) => {
            const access = await standing();
            if (!access) throw new ChatAccessError({ key: "errors.notInSpace" });
            if (minimum === "admin" && access === "member") throw new ChatAccessError({ key: "errors.spaceAdminOnly" });
            return access;
        })
    };
});

const store = await import("../../../src/lib/chat/space-moderation");
const { verifyPolicySignature } = rules;

const policy = (over: Partial<rules.ModerationPolicy> = {}): rules.ModerationPolicy => ({
    v: 1,
    spaceId: SPACE,
    version: 1,
    enabled: true,
    issuedAt: "2026-11-30T10:00:00.000Z",
    rules: [],
    ...over
});
const rule = (match: rules.ModerationMatch, action: rules.ModerationAction = "blur", name = "Rule"): rules.ModerationRule => ({
    id: `r${Math.random().toString(36).slice(2, 10)}`,
    name,
    match,
    action
});

describe("checkMessage", () => {
    it("matches listed words whole, case and accents folded, with * at either end", () => {
        const p = policy({ rules: [rule({ kind: "words", words: ["cafe", "spam*", "*ware", "free money"] })] });
        expect(rules.checkMessage(p, { text: "Un CAFÉ por favor" })?.action).toBe("blur");
        expect(rules.checkMessage(p, { text: "cafeteria" })).toBeNull();
        expect(rules.checkMessage(p, { text: "spammers here" })).not.toBeNull();
        expect(rules.checkMessage(p, { text: "get malware" })).not.toBeNull();
        expect(rules.checkMessage(p, { text: "claim your FREE money now" })).not.toBeNull();
        expect(rules.checkMessage(p, { text: "freemoney" })).toBeNull();
    });

    it("answers the strongest action when several rules match, and nothing when off", () => {
        const p = policy({
            rules: [rule({ kind: "words", words: ["bad"] }, "warn"), rule({ kind: "words", words: ["bad"] }, "block", "Hard")]
        });
        expect(rules.checkMessage(p, { text: "bad" })).toMatchObject({ action: "block", rule: { name: "Hard" } });
        expect(rules.checkMessage({ ...p, enabled: false }, { text: "bad" })).toBeNull();
        expect(rules.checkMessage(null, { text: "bad" })).toBeNull();
    });

    it("matches links by host and subdomain, any link when no host is listed", () => {
        const listed = policy({ rules: [rule({ kind: "links", hosts: ["example.com"] }, "block")] });
        expect(rules.checkMessage(listed, { text: "see https://cdn.example.com/x" })).not.toBeNull();
        expect(rules.checkMessage(listed, { text: "see https://example.org/x" })).toBeNull();
        expect(rules.checkMessage(listed, { text: "see www.example.com" })).not.toBeNull();
        const any = policy({ rules: [rule({ kind: "links", hosts: [] }, "warn")] });
        expect(rules.checkMessage(any, { text: "https://anything.test/" })).not.toBeNull();
        expect(rules.checkMessage(any, { text: "no link here" })).toBeNull();
    });

    it("matches file types by extension and patterns without case", () => {
        const p = policy({
            rules: [rule({ kind: "files", extensions: [".EXE", "scr"] }, "block"), rule({ kind: "regex", pattern: "\\b\\d{4}-\\d{4}\\b" }, "report")]
        });
        expect(rules.checkMessage(p, { text: "", fileNames: ["setup.exe"] })?.action).toBe("block");
        expect(rules.checkMessage(p, { text: "", fileNames: ["photo.jpg"] })).toBeNull();
        expect(rules.checkMessage(p, { text: "card 1234-5678" })?.action).toBe("report");
    });

    it("folds on receive for every action but warn", () => {
        const verdict = (action: rules.ModerationAction) => ({ action, rule: rule({ kind: "words", words: ["x"] }, action) });
        expect(rules.foldsOnReceive(verdict("warn"))).toBe(false);
        for (const action of ["block", "blur", "report"] as const) expect(rules.foldsOnReceive(verdict(action))).toBe(true);
        expect(rules.foldsOnReceive(null)).toBe(false);
    });
});

describe("safePattern", () => {
    it("refuses nested quantifiers, alternations under a quantifier, backreferences and broken patterns", () => {
        for (const bad of ["(a+)+", "(\\w*)*", "(a|aa)+", "((ab)+)*", "(a)\\1", "[abc", "(", "", "x".repeat(201)]) {
            expect(rules.safePattern(bad), bad).toBe(false);
        }
        for (const good of ["\\bfoo\\b", "(abc)+", "\\d{4}-\\d{4}", "colou?r", "(?:https?://)?bad\\.site", "(a+)?", "[(+)]+"]) {
            expect(rules.safePattern(good), good).toBe(true);
        }
    });

    it("keeps an unsafe pattern out of a record", () => {
        expect(rules.ruleSchema.safeParse(rule({ kind: "regex", pattern: "(a+)+$" })).success).toBe(false);
    });
});

describe("the signed record", () => {
    const accountKeyBytes = crypto.getRandomValues(new Uint8Array(32));

    async function signed(p: rules.ModerationPolicy, signer = ADMIN, version = 1): Promise<rules.SignedPolicy> {
        const payload = rules.encodePolicy(p);
        const { privateKey } = await account.accountSigningKeyPair(accountKeyBytes);
        const signature = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, privateKey, new Uint8Array(rules.signedBytes(payload))));
        return { payload, signature: Buffer.from(signature).toString("base64url"), signerId: signer, akVersion: version };
    }

    beforeEach(async () => {
        settings.clear();
        standing.mockResolvedValue("admin");
        const { signPublicKey } = await account.accountPublicKeys(accountKeyBytes);
        accountKey.mockResolvedValue({ akVersion: 1, signPublicKey });
    });

    it("is stored and served when signed by the writer's published key, and checks on a member's device", async () => {
        const record = await signed(policy({ rules: [rule({ kind: "words", words: ["x"] })] }));
        await store.setSpaceModeration({ id: ADMIN }, SPACE, record);
        const served = await store.spaceModeration({ id: ADMIN }, SPACE);
        expect(served).toMatchObject({ payload: record.payload, signerName: "Ada", signerRunsSpace: true });
        const { signPublicKey } = await account.accountPublicKeys(accountKeyBytes);
        expect(await verifyPolicySignature(signPublicKey, served!.payload, served!.signature)).toBe(true);
        expect(await verifyPolicySignature(signPublicKey, served!.payload.replace('"x"', '"y"'), served!.signature)).toBe(false);
    });

    it("refuses a record signed by another key, for another space, by another signer, or not newer", async () => {
        const good = await signed(policy({ version: 5 }));
        const otherKey = { ...good, signature: (await signed(policy({ version: 6 }))).signature };
        await expect(store.setSpaceModeration({ id: ADMIN }, SPACE, otherKey)).rejects.toThrow("errors.moderationRulesUnsigned");
        const elsewhere = await signed(policy({ spaceId: "018f2b7a-0000-7000-8000-0000000000a2" }));
        await expect(store.setSpaceModeration({ id: ADMIN }, SPACE, elsewhere)).rejects.toThrow("errors.moderationRulesRefused");
        await expect(store.setSpaceModeration({ id: ADMIN }, SPACE, { ...good, signerId: "018f2b7a-0000-7000-8000-0000000000b2" })).rejects.toThrow(
            "errors.moderationRulesRefused"
        );
        await store.setSpaceModeration({ id: ADMIN }, SPACE, good);
        await expect(store.setSpaceModeration({ id: ADMIN }, SPACE, await signed(policy({ version: 5 })))).rejects.toThrow("errors.moderationRulesStale");
        await expect(store.setSpaceModeration({ id: ADMIN }, SPACE, await signed(policy({ version: 6 })))).resolves.toBeUndefined();
    });

    it("refuses a writer who does not run the space, and tells members when the signer stopped running it", async () => {
        standing.mockResolvedValue("member");
        await expect(store.setSpaceModeration({ id: ADMIN }, SPACE, await signed(policy()))).rejects.toThrow("errors.spaceAdminOnly");
        standing.mockResolvedValue("admin");
        await store.setSpaceModeration({ id: ADMIN }, SPACE, await signed(policy()));
        standing.mockResolvedValueOnce("member").mockResolvedValueOnce("member");
        expect((await store.spaceModeration({ id: ADMIN }, SPACE))?.signerRunsSpace).toBe(false);
    });

    it("is forgotten with its space", async () => {
        await store.setSpaceModeration({ id: ADMIN }, SPACE, await signed(policy()));
        await store.forgetSpaceModeration(SPACE);
        expect(await store.spaceModeration({ id: ADMIN }, SPACE)).toBeNull();
    });
});
