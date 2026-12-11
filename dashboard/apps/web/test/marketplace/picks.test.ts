import { beforeEach, describe, expect, it, vi } from "vitest";

const org = vi.hoisted(() => ({
    requireOrgPermission: vi.fn(),
    orgIdsWhere: vi.fn(),
    memberOrgIds: vi.fn()
}));
const db = vi.hoisted(() => ({
    pick: { findMany: vi.fn(), upsert: vi.fn(), deleteMany: vi.fn() },
    entry: { findUnique: vi.fn() },
    organization: { findMany: vi.fn() }
}));

vi.mock("@polaris/db", () => ({ prisma: { modelMarketPick: db.pick, modelMarketEntry: db.entry, organization: db.organization } }));
vi.mock("@/lib/orgs/org-service", () => org);
vi.mock("@/lib/polar/access", () => ({
    polarAccessFor: vi.fn(async () => ({ use: true, spend: true })),
    polarKeySources: vi.fn(async () => new Map([["openai", "own"]]))
}));
vi.mock("@/lib/polar/models", () => ({ takesTypedModels: (slug: string) => slug === "openai" || slug === "openrouter" }));
vi.mock("@/lib/agents/model-key-providers", () => ({ modelProviderName: (slug: string) => slug }));
vi.mock("@/lib/agents/agent-providers", () => ({ modelProviders: () => [{ slug: "openai", modelPrefix: "openai" }] }));

import { withPicks } from "@/lib/marketplace/picks-read";
import { addPick, authorizeScope, cardsFor, offersOrgs, removePick, searchOfferedOrgs } from "@/lib/marketplace/picks";

const ORG = "0192f2c0-0000-7000-8000-000000000001";
const user = (isAdmin = false) => ({ id: "u1", isAdmin }) as never;

beforeEach(() => {
    vi.clearAllMocks();
    org.memberOrgIds.mockResolvedValue([ORG]);
});

describe("authorizeScope", () => {
    it("lets a person add for themselves", async () => {
        await expect(authorizeScope(user(), { kind: "account" })).resolves.toEqual({
            ownerKey: "account:u1",
            userId: "u1",
            orgId: null
        });
    });

    it("refuses the deployment scope to anybody but an administrator", async () => {
        await expect(authorizeScope(user(), { kind: "instance" })).rejects.toThrow();
        await expect(authorizeScope(user(true), { kind: "instance" })).resolves.toMatchObject({ ownerKey: "instance" });
    });

    it("asks the organization before an org scope and passes its refusal on", async () => {
        org.requireOrgPermission.mockRejectedValueOnce(new Error("no"));
        await expect(authorizeScope(user(), { kind: "org", orgId: ORG })).rejects.toThrow("no");
        org.requireOrgPermission.mockResolvedValueOnce({});
        await expect(authorizeScope(user(), { kind: "org", orgId: ORG })).resolves.toMatchObject({
            ownerKey: `org:${ORG}`,
            orgId: ORG
        });
        expect(org.requireOrgPermission).toHaveBeenCalledWith({ id: "u1", isAdmin: false }, ORG, "settings.manage");
    });
});

describe("addPick and removePick", () => {
    it("stores the provider and id, not what the caller sent", async () => {
        db.entry.findUnique.mockResolvedValue({ id: "openrouter:a/b", source: "openrouter", modelId: "a/b", name: "B" });
        await addPick(user(), { kind: "account" }, "openrouter:a/b");
        expect(db.pick.upsert.mock.calls[0]?.[0].create).toMatchObject({
            ownerKey: "account:u1",
            provider: "openrouter",
            model: "a/b",
            name: "B",
            userId: "u1"
        });
    });

    it("refuses a model chat cannot reach, and writes nothing", async () => {
        db.entry.findUnique.mockResolvedValue({ id: "huggingface:a/b", source: "huggingface", modelId: "a/b", name: "B" });
        await expect(addPick(user(), { kind: "account" }, "huggingface:a/b")).rejects.toThrow();
        expect(db.pick.upsert).not.toHaveBeenCalled();
    });

    it("removes only inside the authorized scope", async () => {
        await expect(removePick(user(), { kind: "instance" }, "x")).rejects.toThrow();
        expect(db.pick.deleteMany).not.toHaveBeenCalled();
        await removePick(user(), { kind: "account" }, "x");
        expect(db.pick.deleteMany).toHaveBeenCalledWith({ where: { ownerKey: "account:u1", entryId: "x" } });
    });
});

describe("cardsFor", () => {
    it("says whether chat reaches a card, the viewer has its key, and the scope lists it", async () => {
        db.pick.findMany.mockResolvedValue([{ entryId: "openrouter:a/b" }]);
        const card = (id: string, source: string, modelId: string) => ({ id, source, modelId }) as never;
        const items = await cardsFor(user(), { kind: "account" }, [
            card("openrouter:a/b", "openrouter", "a/b"),
            card("models.dev:openai/gpt", "models.dev", "gpt"),
            card("huggingface:x/y", "huggingface", "x/y")
        ]);
        expect(items[0]).toMatchObject({ added: true, use: { provider: "openrouter", hasKey: false } });
        expect(items[1]).toMatchObject({ added: false, use: { provider: "openai", hasKey: true } });
        expect(items[2]?.use).toBeNull();
    });
});

describe("withPicks", () => {
    const make = (provider: { provider: string }, pick: { model: string; name: string }) => ({
        model: pick.model,
        name: pick.name,
        from: provider.provider
    });

    it("adds an applicable pick to a keyed provider once, and only there", async () => {
        db.pick.findMany.mockResolvedValue([
            { provider: "openai", model: "gpt-new", name: "New" },
            { provider: "openai", model: "gpt-new", name: "New" },
            { provider: "openai", model: "gpt-old", name: "Old" },
            { provider: "openrouter", model: "a/b", name: "B" }
        ]);
        const options = [{ provider: "openai", models: [{ model: "gpt-old" }] }];
        const result = await withPicks("u1", options as never, make as never);
        expect(result[0]?.models.map(entry => entry.model)).toEqual(["gpt-old", "gpt-new"]);
        const where = db.pick.findMany.mock.calls[0]?.[0].where;
        expect(where.ownerKey.in).toEqual(["instance", "account:u1", `org:${ORG}`]);
    });

    it("leaves the picker alone when the read fails", async () => {
        db.pick.findMany.mockRejectedValue(new Error("no table"));
        const options = [{ provider: "openai", models: [] }];
        await expect(withPicks("u1", options as never, make as never)).resolves.toBe(options);
    });
});

describe("the organizations a person may add models for", () => {
    const row = (n: number) => ({ id: `org-${n}`, name: `Org ${n}` });

    it("searches only among the ones the permission covers, by name, a page at a time", async () => {
        org.orgIdsWhere.mockResolvedValue(["org-1", "org-2", "org-3"]);
        db.organization.findMany.mockResolvedValue(Array.from({ length: 31 }, (_, at) => row(at)));
        const page = await searchOfferedOrgs(user(), { query: "acme", cursor: "org-9" });
        expect(page.items).toHaveLength(30);
        expect(page.next).toBe("org-29");
        const call = db.organization.findMany.mock.calls[0]![0];
        expect(call.where).toEqual({ id: { in: ["org-1", "org-2", "org-3"] }, name: { contains: "acme", mode: "insensitive" } });
        expect(call.cursor).toEqual({ id: "org-9" });
        expect(call.skip).toBe(1);
        expect(org.orgIdsWhere).toHaveBeenCalledWith({ id: "u1", isAdmin: false }, "settings.manage");
    });

    it("ends the list on a short page and reads nothing for somebody with no organization", async () => {
        org.orgIdsWhere.mockResolvedValue(["org-1"]);
        db.organization.findMany.mockResolvedValue([row(1)]);
        expect(await searchOfferedOrgs(user(), { query: "", cursor: null })).toEqual({ items: [row(1)], next: null });
        org.orgIdsWhere.mockResolvedValue([]);
        db.organization.findMany.mockClear();
        expect(await searchOfferedOrgs(user(), { query: "", cursor: null })).toEqual({ items: [], next: null });
        expect(db.organization.findMany).not.toHaveBeenCalled();
        expect(await offersOrgs(user())).toBe(false);
    });
});
