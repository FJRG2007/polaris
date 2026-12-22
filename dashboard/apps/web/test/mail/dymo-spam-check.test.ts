/**
 * The guards around Dymo API's spam check on new senders.
 *
 * Every answer is a paid request, so what is pinned here is mostly what does
 * NOT send one: a remembered sender, a second message from a sender already
 * being asked about, a spent daily cap, a stopped check, a switch that is off,
 * and mail that is not arriving now.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

let settings = new Map<string, string>();
let integration = { enabled: true, hasSecret: true };
let remembered = new Map<string, { allow: boolean; reason: string | null }>();
let paused = false;
let budgetLeft = true;

const checkEmailSpam = vi.fn(async (_key: string, _email: string) => ({
    spam: false as boolean | null,
    fraud: false
}));
const rememberReputation = vi.fn(
    async (_kind: string, value: string, provider: string, verdict: { allow: boolean; reason: string | null }) => {
        remembered.set(`${provider}:${value}`, verdict);
    }
);
const knownReputation = vi.fn(
    async (_kind: string, value: string, provider: string, _deny?: readonly string[], _ttl?: number) =>
        remembered.get(`${provider}:${value}`) ?? null
);

vi.mock("@/lib/setting-store", () => ({
    getSetting: async (key: string) => settings.get(key) ?? null,
    setSetting: async (key: string, value: string | null) => {
        if (value === null) settings.delete(key);
        else settings.set(key, value);
    },
    swapSetting: async (key: string, expected: string | null, value: string) => {
        if ((settings.get(key) ?? null) !== expected) return false;
        settings.set(key, value);
        return true;
    }
}));

vi.mock("@/lib/integration-service", () => ({
    getIntegrationState: async () => ({ provider: "dymo", config: {}, updatedAt: null, ...integration }),
    getIntegrationSecret: async () => (integration.hasSecret ? "key" : null)
}));

vi.mock("@/lib/reputation", () => ({
    normalizeSubject: (_kind: string, value: string) => value.trim().toLowerCase(),
    knownReputation: (...args: Parameters<typeof knownReputation>) => knownReputation(...args),
    rememberReputation: (...args: Parameters<typeof rememberReputation>) => rememberReputation(...args)
}));

vi.mock("@/lib/integrations/provider-pause", () => {
    class ProviderPaused extends Error {}
    return {
        ProviderPaused,
        providerPaused: async () => paused,
        takeServedLookup: async () => !paused && budgetLeft
    };
});

vi.mock("@/lib/integrations/dymo", () => ({
    checkEmailSpam: (...args: [string, string]) => checkEmailSpam(...args)
}));

const spam = await import("@/lib/mailbox/dymo-spam");
const { ProviderPaused } = await import("@/lib/integrations/provider-pause");

const DAY = 24 * 60 * 60 * 1000;

function switchOn(): void {
    settings.set("mail.dymoSpam", JSON.stringify({ enabled: true }));
}

function refusal(status: number): Error {
    return Object.assign(new Error("refused"), { response: { status } });
}

beforeEach(() => {
    vi.useRealTimers();
    settings = new Map();
    integration = { enabled: true, hasSecret: true };
    remembered = new Map();
    paused = false;
    budgetLeft = true;
    checkEmailSpam.mockReset().mockResolvedValue({ spam: false, fraud: false });
    rememberReputation.mockClear();
    knownReputation.mockClear();
    spam.resetDymoSpamState();
    switchOn();
});

describe("the switch", () => {
    it("is off by default and asks nobody", async () => {
        settings.clear();
        expect(await spam.dymoSpamSettings()).toEqual({ enabled: false });
        expect(await spam.senderIsSpam("someone@sender.example")).toBeNull();
        expect(checkEmailSpam).not.toHaveBeenCalled();
    });

    it("asks nobody when Dymo API has no key", async () => {
        integration = { enabled: true, hasSecret: false };
        expect(await spam.senderIsSpam("someone@sender.example")).toBeNull();
        expect(checkEmailSpam).not.toHaveBeenCalled();
        expect((await spam.dymoSpamOverview()).configured).toBe(false);
    });

    it("refuses a malformed setting", async () => {
        await expect(spam.saveDymoSpamSettings({ enabled: "yes" })).rejects.toThrow();
    });
});

describe("one request per sender", () => {
    it("sends one request on a miss and remembers both answers for 30 days", async () => {
        checkEmailSpam.mockResolvedValueOnce({ spam: true, fraud: false });
        expect(await spam.senderIsSpam("Spammer@Sender.example")).toBe(true);
        expect(checkEmailSpam).toHaveBeenCalledTimes(1);
        expect(checkEmailSpam).toHaveBeenCalledWith("key", "spammer@sender.example");
        expect(rememberReputation).toHaveBeenCalledWith(
            "email",
            "spammer@sender.example",
            spam.SPAM_CACHE_PROVIDER,
            { allow: false, reason: spam.DYMO_SPAM_REASON }
        );

        expect(await spam.senderIsSpam("clean@sender.example")).toBe(false);
        expect(remembered.get(`${spam.SPAM_CACHE_PROVIDER}:clean@sender.example`)).toEqual({
            allow: true,
            reason: null
        });
        expect(knownReputation).toHaveBeenCalledWith(
            "email",
            "clean@sender.example",
            spam.SPAM_CACHE_PROVIDER,
            [],
            30 * DAY
        );
    });

    it("answers a remembered sender from the cache without a request", async () => {
        remembered.set(`${spam.SPAM_CACHE_PROVIDER}:known@sender.example`, {
            allow: false,
            reason: spam.DYMO_SPAM_REASON
        });
        remembered.set(`${spam.SPAM_CACHE_PROVIDER}:fine@sender.example`, { allow: true, reason: null });
        for (let i = 0; i < 50; i += 1) {
            expect(await spam.senderIsSpam("known@sender.example")).toBe(true);
            expect(await spam.senderIsSpam("fine@sender.example")).toBe(false);
        }
        expect(checkEmailSpam).not.toHaveBeenCalled();
    });

    it("files its answers under a provider of its own, so the fraud check cannot overwrite them", () => {
        expect(spam.SPAM_CACHE_PROVIDER).not.toBe("dymo");
    });

    it("shares one lookup between concurrent messages from the same sender", async () => {
        let release: (value: { spam: boolean | null; fraud: boolean }) => void = () => undefined;
        checkEmailSpam.mockImplementationOnce(
            () => new Promise((resolve) => (release = resolve))
        );
        const asks = Array.from({ length: 10 }, () => spam.senderIsSpam("burst@sender.example"));
        await vi.waitFor(() => expect(checkEmailSpam).toHaveBeenCalledTimes(1));
        release({ spam: true, fraud: false });
        expect(await Promise.all(asks)).toEqual(Array.from({ length: 10 }, () => true));
        expect(checkEmailSpam).toHaveBeenCalledTimes(1);
    });

    it("remembers a sender Dymo refuses to answer about, so it is asked once", async () => {
        checkEmailSpam.mockRejectedValueOnce(refusal(422));
        expect(await spam.senderIsSpam("weird@sender.example")).toBeNull();
        expect(await spam.senderIsSpam("weird@sender.example")).toBeNull();
        expect(checkEmailSpam).toHaveBeenCalledTimes(1);
        // A refusal of one address does not stop the check for everybody.
        expect((await spam.dymoSpamOverview()).stopped).toBeNull();
    });
});

describe("the daily cap", () => {
    it("counts every request today and this month", async () => {
        await spam.senderIsSpam("a@sender.example");
        await spam.senderIsSpam("b@sender.example");
        const overview = await spam.dymoSpamOverview();
        expect(overview.today).toBe(2);
        expect(overview.thisMonth).toBe(2);
        expect(overview.cap).toBe(spam.SPAM_CHECK_DAILY_CAP);
    });

    it("stops sending once today's requests are spent", async () => {
        const day = new Date().toISOString().slice(0, 10);
        settings.set(
            "mail.dymoSpam.usage",
            JSON.stringify({ day, today: spam.SPAM_CHECK_DAILY_CAP - 1, month: day.slice(0, 7), thisMonth: 5000 })
        );
        expect(await spam.senderIsSpam("last@sender.example")).toBe(false);
        for (let i = 0; i < 20; i += 1) await spam.senderIsSpam(`more${i}@sender.example`);
        expect(checkEmailSpam).toHaveBeenCalledTimes(1);
        const overview = await spam.dymoSpamOverview();
        expect(overview.today).toBe(spam.SPAM_CHECK_DAILY_CAP);
        expect(overview.thisMonth).toBe(5001);
    });

    it("starts a new count on a new day", async () => {
        settings.set(
            "mail.dymoSpam.usage",
            JSON.stringify({ day: "2000-01-01", today: spam.SPAM_CHECK_DAILY_CAP, month: "2000-01", thisMonth: 9 })
        );
        await spam.senderIsSpam("tomorrow@sender.example");
        expect(checkEmailSpam).toHaveBeenCalledTimes(1);
        expect((await spam.dymoSpamOverview()).today).toBe(1);
    });

    it("sends nothing when the platform's per-minute Dymo budget is spent", async () => {
        budgetLeft = false;
        expect(await spam.senderIsSpam("busy@sender.example")).toBeNull();
        expect(checkEmailSpam).not.toHaveBeenCalled();
    });
});

describe("the breaker", () => {
    it.each([
        [401, "key"],
        [402, "plan"],
        [403, "plan"],
        [429, "busy"],
        [500, "unavailable"],
        [503, "unavailable"]
    ] as const)("stops every check after a %i and says why", async (status, cause) => {
        checkEmailSpam.mockRejectedValueOnce(refusal(status));
        expect(await spam.senderIsSpam("first@sender.example")).toBeNull();
        for (let i = 0; i < 20; i += 1) expect(await spam.senderIsSpam(`next${i}@sender.example`)).toBeNull();
        expect(checkEmailSpam).toHaveBeenCalledTimes(1);
        const stopped = (await spam.dymoSpamOverview()).stopped;
        expect(stopped?.cause).toBe(cause);
        expect(stopped!.until - Date.now()).toBeGreaterThan(spam.SPAM_CHECK_BACKOFF_MS[cause] - 5000);
        // Nothing about the sender was written down: the refusal was not about them.
        expect(rememberReputation).not.toHaveBeenCalled();
    });

    it("stops on an answer without the spam plugin (no paid plan) instead of asking every message", async () => {
        checkEmailSpam.mockResolvedValue({ spam: null, fraud: false });
        expect(await spam.senderIsSpam("one@sender.example")).toBeNull();
        expect(await spam.senderIsSpam("two@sender.example")).toBeNull();
        expect(checkEmailSpam).toHaveBeenCalledTimes(1);
        expect((await spam.dymoSpamOverview()).stopped?.cause).toBe("plan");
        expect(rememberReputation).not.toHaveBeenCalled();
    });

    it("sends exactly one request after the backoff, with no retry", async () => {
        vi.useFakeTimers({ now: new Date("2026-12-03T10:00:00Z"), toFake: ["Date"] });
        checkEmailSpam.mockRejectedValueOnce(refusal(500));
        await spam.senderIsSpam("a@sender.example");
        vi.setSystemTime(Date.now() + spam.SPAM_CHECK_BACKOFF_MS.unavailable + 1000);
        checkEmailSpam.mockRejectedValueOnce(refusal(500));
        await spam.senderIsSpam("b@sender.example");
        await spam.senderIsSpam("c@sender.example");
        expect(checkEmailSpam).toHaveBeenCalledTimes(2);
    });

    it("is closed again by saving the switch or by Try again", async () => {
        checkEmailSpam.mockRejectedValueOnce(refusal(402));
        await spam.senderIsSpam("a@sender.example");
        await spam.clearDymoSpamBreaker();
        expect((await spam.dymoSpamOverview()).stopped).toBeNull();
        checkEmailSpam.mockRejectedValueOnce(refusal(402));
        await spam.senderIsSpam("b@sender.example");
        await spam.saveDymoSpamSettings({ enabled: true });
        expect((await spam.dymoSpamOverview()).stopped).toBeNull();
    });

    it("sends nothing while the platform has Dymo paused, and does not open its own breaker", async () => {
        paused = true;
        expect(await spam.senderIsSpam("a@sender.example")).toBeNull();
        expect(checkEmailSpam).not.toHaveBeenCalled();
        paused = false;
        checkEmailSpam.mockRejectedValueOnce(new ProviderPaused("dymo", "credits"));
        expect(await spam.senderIsSpam("b@sender.example")).toBeNull();
        expect((await spam.dymoSpamOverview()).stopped).toBeNull();
    });
});

describe("only mail arriving now", () => {
    const now = Date.parse("2026-12-03T10:00:00Z");
    const fresh = new Date(now - 60_000);
    const base = { hadCursor: true, seen: false, receivedAt: fresh, importing: false, now };

    it("checks an unread message the server just received in a folder already synced", () => {
        expect(spam.isLiveArrival(base)).toBe(true);
    });

    it("never checks a first sync or a re-sync after the uids were reissued", () => {
        expect(spam.isLiveArrival({ ...base, hadCursor: false })).toBe(false);
    });

    it("never checks an import, which appends as read and marks the mailbox", () => {
        expect(spam.isLiveArrival({ ...base, seen: true })).toBe(false);
        expect(spam.isLiveArrival({ ...base, importing: true })).toBe(false);
        spam.markMailImport("account-1", now);
        expect(spam.importingNow("account-1", now + 60_000)).toBe(true);
        expect(spam.importingNow("account-2", now + 60_000)).toBe(false);
        expect(spam.importingNow("account-1", now + spam.IMPORT_QUIET_MS + 1)).toBe(false);
    });

    it("never checks old mail moved or restored into the inbox", () => {
        expect(spam.isLiveArrival({ ...base, receivedAt: new Date(now - 4 * DAY) })).toBe(false);
        expect(spam.isLiveArrival({ ...base, receivedAt: null })).toBe(false);
    });
});

describe("the person's own word comes first", () => {
    const stranger = {
        knownContact: false,
        writtenTo: false,
        blocked: false,
        reputation: [],
        contentScore: 0
    };

    it("checks a stranger", () => {
        expect(spam.spamCheckSpares(stranger, false)).toBe(false);
    });

    it("spares somebody written to, a trusted sender, a sender kept before, and a rescued message", () => {
        expect(spam.spamCheckSpares({ ...stranger, writtenTo: true }, false)).toBe(true);
        expect(spam.spamCheckSpares({ ...stranger, knownContact: true }, false)).toBe(true);
        expect(
            spam.spamCheckSpares(
                { ...stranger, reputation: [{ kind: "sender", junkCount: 3, goodCount: 1 }] },
                false
            )
        ).toBe(true);
        expect(spam.spamCheckSpares(stranger, true)).toBe(true);
    });

    it("does not spare a whole domain because one sender at it was kept", () => {
        expect(
            spam.spamCheckSpares(
                { ...stranger, reputation: [{ kind: "domain", junkCount: 0, goodCount: 4 }] },
                false
            )
        ).toBe(false);
    });
});

describe("fraud and a clean answer's age", () => {
    it("files a sender Dymo holds as fraud even when it does not list it as spam", async () => {
        checkEmailSpam.mockResolvedValueOnce({ spam: false, fraud: true });
        expect(await spam.senderVerdict("lauren@fraud.example")).toBe(spam.DYMO_FRAUD_REASON);
        expect(remembered.get(`${spam.SPAM_CACHE_PROVIDER}:lauren@fraud.example`)).toEqual({
            allow: false,
            reason: spam.DYMO_FRAUD_REASON
        });
        // Remembered: the next message is filed without a second request.
        expect(await spam.senderIsSpam("lauren@fraud.example")).toBe(true);
        expect(checkEmailSpam).toHaveBeenCalledTimes(1);
    });

    it("reads fraud without the spam plugin rather than stopping for the plan", async () => {
        checkEmailSpam.mockResolvedValueOnce({ spam: null, fraud: true });
        expect(await spam.senderVerdict("other@fraud.example")).toBe(spam.DYMO_FRAUD_REASON);
        expect((await spam.dymoSpamOverview()).stopped).toBeNull();
    });

    it("asks again about a sender once its clean answer is three days old", async () => {
        // The cache honors the age it is asked under: a clean row is too old for
        // the clean age and young enough for the long one.
        knownReputation.mockImplementation(async (_kind, value, provider, _deny, ttl) =>
            ttl === spam.SPAM_CLEAN_TTL_MS ? null : (remembered.get(`${provider}:${value}`) ?? null)
        );
        remembered.set(`${spam.SPAM_CACHE_PROVIDER}:was-clean@sender.example`, { allow: true, reason: null });
        checkEmailSpam.mockResolvedValueOnce({ spam: true, fraud: false });
        expect(await spam.senderIsSpam("was-clean@sender.example")).toBe(true);
        expect(checkEmailSpam).toHaveBeenCalledTimes(1);
        expect(spam.SPAM_CLEAN_TTL_MS).toBe(3 * DAY);
        knownReputation.mockImplementation(
            async (_kind, value, provider) => remembered.get(`${provider}:${value}`) ?? null
        );
    });
});
