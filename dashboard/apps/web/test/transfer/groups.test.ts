import { actor, fakeDb } from "./fake-db";
import { beforeEach, describe, expect, it, vi } from "vitest";

const shared = vi.hoisted(() => ({ access: vi.fn(), holds: vi.fn() }));
const store = vi.hoisted(() => ({ current: null as unknown }));

vi.mock("@polaris/db", () => ({
    prisma: new Proxy({}, { get: (_t, key) => (store.current as Record<string | symbol, unknown>)[key] })
}));
vi.mock("@/lib/orgs/org-service", () => ({ resolveOrgAccess: shared.access, orgIdsWhere: vi.fn() }));
vi.mock("@polaris/auth", () => ({ userHasPermission: shared.holds }));

import { sumImpacts } from "@/lib/transfer/helpers";
import { MAX_GROUP_TRANSFER } from "@/lib/transfer/kinds";
import { groupAdapter } from "@/lib/transfer/adapters/group";
import type { TransferDestination } from "@/lib/transfer/kinds";

const ME = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const GROUP = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const INNER = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const PC1 = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const PC2 = "ffffffff-ffff-4fff-8fff-ffffffffffff";

const toOrg = (orgId: string): TransferDestination => ({ type: "org", orgId });
const toUser = (userId: string): TransferDestination => ({ type: "user", userId });
const personal = { id: GROUP, name: "Office", orgId: null, userId: ME };

let db: ReturnType<typeof fakeDb>;
beforeEach(() => {
    db = fakeDb();
    store.current = db;
    shared.access.mockReset();
    shared.holds.mockReset();
    shared.holds.mockResolvedValue(true);
    shared.access.mockImplementation(async (_actor: unknown, orgId: string) => (orgId === ORG ? { isOwner: false, permissions: ["remote-desktops.manage"] } : null));
    db.remoteComputerGroup.findMany.mockResolvedValue([{ id: INNER }]);
    db.remoteComputer.findMany.mockResolvedValue([
        { id: PC1, name: "Front", orgId: null, createdById: ME },
        { id: PC2, name: "Back", orgId: null, createdById: ME }
    ]);
});

describe("a group of remote computers", () => {
    it("is let go and held by whoever manages computers there", async () => {
        expect(await groupAdapter.authorizeSource(actor(ME), personal)).toBe(true);
        expect(await groupAdapter.authorizeSource(actor(OTHER), personal)).toBe(false);
        expect(await groupAdapter.authorizeDestination(actor(ME), toOrg(ORG))).toBe(true);
        expect(await groupAdapter.authorizeDestination(actor(ME), toUser(OTHER))).toBe(false);
    });

    it("loads as its shelf's: an organization's, or the creator's own", async () => {
        db.remoteComputerGroup.findUnique.mockResolvedValue({ id: GROUP, name: "Office", orgId: null, createdById: ME });
        expect(await groupAdapter.load(GROUP)).toEqual(personal);
        db.remoteComputerGroup.findUnique.mockResolvedValue({ id: GROUP, name: "Office", orgId: ORG, createdById: ME });
        expect(await groupAdapter.load(GROUP)).toEqual({ id: GROUP, name: "Office", orgId: ORG, userId: null });
        db.remoteComputerGroup.findUnique.mockResolvedValue(null);
        expect(await groupAdapter.load(GROUP)).toBeNull();
    });

    it("does not move from inside another group, nor when it holds more than one move should", async () => {
        db.remoteComputerGroup.findUnique.mockResolvedValue({ parentId: GROUP });
        expect(await groupAdapter.refuses?.(personal, toOrg(ORG))).toBe("unsupported");
        db.remoteComputerGroup.findUnique.mockResolvedValue({ parentId: null });
        db.remoteComputer.count.mockResolvedValue(MAX_GROUP_TRANSFER + 1);
        expect(await groupAdapter.refuses?.(personal, toOrg(ORG))).toBe("tooMany");
        db.remoteComputer.count.mockResolvedValue(MAX_GROUP_TRANSFER);
        expect(await groupAdapter.refuses?.(personal, toOrg(ORG))).toBeNull();
    });

    it("refuses a name already taken at the top level there, in any casing", async () => {
        db.remoteComputerGroup.findFirst.mockResolvedValue({ id: "twin" });
        expect(await groupAdapter.clash(db as never, personal, toOrg(ORG), null)).toEqual({ kind: "name", value: "Office" });
        expect(db.remoteComputerGroup.findFirst).toHaveBeenCalledWith({
            where: { id: { not: GROUP }, orgId: ORG, parentId: null, name: { equals: "Office", mode: "insensitive" } },
            select: { id: true }
        });
        // A new name settles it, and is the one looked up.
        await groupAdapter.clash(db as never, personal, toOrg(ORG), "Office 2");
        expect(db.remoteComputerGroup.findFirst).toHaveBeenLastCalledWith(expect.objectContaining({ where: expect.objectContaining({ name: { equals: "Office 2", mode: "insensitive" } }) }));
    });

    it("refuses an address one of its computers has at the destination already", async () => {
        db.remoteComputerGroup.findFirst.mockResolvedValue(null);
        db.remoteComputer.findUnique.mockResolvedValue({ host: "pc.lan", port: 3389, username: "ana", protocol: "rdp" });
        db.remoteComputer.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: "twin" });
        expect(await groupAdapter.clash(db as never, personal, toOrg(ORG), null)).toEqual({ kind: "address", value: "pc.lan" });
        db.remoteComputer.findFirst.mockResolvedValue(null);
        expect(await groupAdapter.clash(db as never, personal, toOrg(ORG), null)).toBeNull();
    });

    it("counts its computers and groups, and adds up what each one carries and drops", async () => {
        db.remoteDesktopSession.count.mockResolvedValue(2);
        const impact = await groupAdapter.preview(db as never, personal, toOrg(ORG));
        expect(impact.moves).toContainEqual({ key: "computers", count: 2 });
        expect(impact.moves).toContainEqual({ key: "subgroups", count: 1 });
        expect(impact.moves).toContainEqual({ key: "sessions", count: 4 });
    });

    it("moves the group, its inner groups and every computer in them, keeping them filed", async () => {
        const impact = await groupAdapter.move(db as never, personal, toOrg(ORG), "Office 2");
        const updates = db.remoteComputer.update.mock.calls.map(([args]) => args as { where: { id: string }; data: Record<string, unknown> });
        expect(updates.map((call) => call.where.id)).toEqual([PC1, PC2]);
        for (const call of updates) {
            expect(call.data.orgId).toBe(ORG);
            expect("groupId" in call.data).toBe(false);
        }
        expect(db.remoteComputerGroup.updateMany).toHaveBeenCalledWith({ where: { id: { in: [GROUP, INNER] } }, data: { orgId: ORG } });
        expect(db.remoteComputerGroup.update).toHaveBeenCalledWith({ where: { id: GROUP }, data: { name: "Office 2" } });
        expect(impact.moves).toContainEqual({ key: "computers", count: 2 });
    });

    it("becomes the new person's own when it goes to an account", async () => {
        await groupAdapter.move(db as never, { ...personal, orgId: ORG, userId: null }, toUser(OTHER), null);
        expect(db.remoteComputerGroup.updateMany).toHaveBeenCalledWith({ where: { id: { in: [GROUP, INNER] } }, data: { orgId: null, createdById: OTHER } });
        expect(db.remoteComputerGroup.update).not.toHaveBeenCalled();
    });
});

describe("adding impacts", () => {
    it("sums each line across the parts", () => {
        const total = sumImpacts([
            { moves: [{ key: "sessions", count: 1 }], drops: [{ key: "routes", count: 1 }] },
            { moves: [{ key: "sessions", count: 2 }, { key: "savedLogins", count: 1 }], drops: [] }
        ]);
        expect(total.moves).toEqual([{ key: "sessions", count: 3 }, { key: "savedLogins", count: 1 }]);
        expect(total.drops).toEqual([{ key: "routes", count: 1 }]);
    });
});
