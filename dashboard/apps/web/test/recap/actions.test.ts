import { beforeEach, describe, expect, it, vi } from "vitest";

const user = { id: "me", viewingAs: undefined as unknown };
const service = {
    recapFor: vi.fn(),
    instanceRecap: vi.fn(),
    setRecapEnabled: vi.fn(),
    claimRecapDecoration: vi.fn()
};
const db = { claimed: [] as { archetype: string }[], upsert: vi.fn() };

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@polaris/auth", () => ({ can: vi.fn() }));
vi.mock("@/lib/session", () => ({ requireUser: async () => user }));
vi.mock("@/lib/recap/service", () => service);
vi.mock("@/lib/chat/access", () => ({ ChatAccessError: class extends Error {} }));
vi.mock("@/lib/chat/chat-service", () => ({ openDirect: vi.fn() }));
vi.mock("@/lib/chat/e2ee/flag", () => ({ chatE2eeState: vi.fn() }));
vi.mock("@/lib/i18n/locale-service", () => ({ getUserLocale: vi.fn() }));
vi.mock("@/lib/contact-names", () => ({ nicknamesFor: async () => new Map() }));
vi.mock("@polaris/db", () => ({
    prisma: {
        yearRecap: { findMany: async () => db.claimed },
        userProfileStyle: {
            findUnique: async () => null,
            findMany: async () => [],
            upsert: db.upsert,
            deleteMany: vi.fn()
        }
    }
}));

const actions = await import("@/app/(app)/year/actions");
const { getProfileStyle, setProfileStyle } = await import("@/lib/profile-style-service");

beforeEach(() => {
    vi.clearAllMocks();
    user.viewingAs = undefined;
    db.claimed = [];
});

describe("the year's actions", () => {
    it("read the signed-in account's own year, and refuse what is not a year", async () => {
        service.recapFor.mockResolvedValue({ state: "none" });
        await actions.loadRecapAction({ year: 2026, timeZone: "UTC" });
        expect(service.recapFor).toHaveBeenCalledWith("me", { year: 2026, timeZone: "UTC" });
        await actions.loadRecapAction({ year: "2026" });
        expect(service.recapFor).toHaveBeenCalledTimes(1);
    });

    it("do nothing for an administrator looking as somebody else", async () => {
        user.viewingAs = { id: "admin" };
        expect(await actions.loadRecapAction({})).toEqual({ state: "none" });
        expect(await actions.setRecapEnabledAction(false)).toBe(false);
        expect(await actions.wearRecapDecorationAction(2026)).toBe(false);
        expect(service.recapFor).not.toHaveBeenCalled();
        expect(service.setRecapEnabled).not.toHaveBeenCalled();
        expect(service.claimRecapDecoration).not.toHaveBeenCalled();
    });

    it("wear a decoration that was unlocked", async () => {
        service.claimRecapDecoration.mockResolvedValue(null);
        expect(await actions.wearRecapDecorationAction(2026)).toBe(false);
        expect(db.upsert).not.toHaveBeenCalled();
        service.claimRecapDecoration.mockResolvedValue("recap-voice");
        db.claimed = [{ archetype: "voice" }];
        expect(await actions.wearRecapDecorationAction(2026)).toBe(true);
        expect(JSON.stringify(db.upsert.mock.calls)).toContain("recap-voice");
    });

    it("cannot be gone around: an unearned decoration is refused where a profile is saved", async () => {
        db.claimed = [{ archetype: "voice" }];
        const style = await getProfileStyle("me");
        await expect(
            setProfileStyle("me", { ...style, decoration: "recap-builder" })
        ).rejects.toThrow();
        expect(db.upsert).not.toHaveBeenCalled();
    });
});
