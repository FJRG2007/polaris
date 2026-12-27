import { actor, fakeDb } from "./fake-db";
import { beforeEach, describe, expect, it, vi } from "vitest";

const shared = vi.hoisted(() => ({
    access: vi.fn(),
    holds: vi.fn()
}));
const store = vi.hoisted(() => ({ current: null as unknown }));

vi.mock("@polaris/db", () => ({
    prisma: new Proxy(
        {},
        { get: (_t, key) => (store.current as Record<string | symbol, unknown>)[key] }
    )
}));
vi.mock("@/lib/orgs/org-service", () => ({
    resolveOrgAccess: shared.access,
    orgIdsWhere: vi.fn()
}));
vi.mock("@polaris/auth", () => ({
    scopeFor: async () => null,
    userHasPermission: shared.holds
}));

import type { TransferDestination } from "@/lib/transfer/kinds";
import { projectAdapter } from "@/lib/transfer/adapters/project";
import { computerAdapter } from "@/lib/transfer/adapters/computer";
import { taskSpaceAdapter } from "@/lib/transfer/adapters/task-space";
import { cloudAccountAdapter } from "@/lib/transfer/adapters/cloud-account";
import { installedAppAdapter } from "@/lib/transfer/adapters/installed-app";

const ME = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ORG_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

const toOrg = (orgId: string): TransferDestination => ({ type: "org", orgId });
const toUser = (userId: string): TransferDestination => ({ type: "user", userId });

/** The caller holds `permissions` in `orgId`, and `global` permissions on the instance. */
function allow(options: {
    orgId?: string;
    permissions?: string[];
    owner?: boolean;
    global?: boolean;
}) {
    shared.holds.mockResolvedValue(options.global ?? true);
    shared.access.mockImplementation(async (_actor: unknown, orgId: string) =>
        orgId === options.orgId
            ? { isOwner: options.owner ?? false, permissions: options.permissions ?? [] }
            : null
    );
}

let db: ReturnType<typeof fakeDb>;
beforeEach(() => {
    db = fakeDb();
    store.current = db;
    shared.access.mockReset();
    shared.holds.mockReset();
});

describe("remote computers", () => {
    const personal = { id: ID, name: "Office PC", orgId: null, userId: ME };
    const owned = { id: ID, name: "Office PC", orgId: ORG, userId: null };

    it("lets its creator and an org manager let it go, nobody else", async () => {
        allow({ orgId: ORG, permissions: ["remote-desktops.manage"] });
        expect(await computerAdapter.authorizeSource(actor(ME), personal)).toBe(true);
        expect(await computerAdapter.authorizeSource(actor(OTHER), personal)).toBe(false);
        expect(await computerAdapter.authorizeSource(actor(OTHER), owned)).toBe(true);
        allow({ orgId: ORG, permissions: [] });
        expect(await computerAdapter.authorizeSource(actor(OTHER), owned)).toBe(false);
        allow({ orgId: ORG, permissions: ["*"], global: false });
        expect(await computerAdapter.authorizeSource(actor(OTHER), owned)).toBe(false);
    });

    it("lets it land only where the caller may manage computers", async () => {
        allow({ orgId: ORG, permissions: ["remote-desktops.manage"] });
        expect(await computerAdapter.authorizeDestination(actor(ME), toOrg(ORG))).toBe(true);
        expect(await computerAdapter.authorizeDestination(actor(ME), toOrg(ORG_B))).toBe(false);
        expect(await computerAdapter.authorizeDestination(actor(ME), toUser(ME))).toBe(true);
        expect(await computerAdapter.authorizeDestination(actor(ME), toUser(OTHER))).toBe(false);
    });

    it("refuses an address that is already on the destination shelf", async () => {
        db.remoteComputer.findUnique.mockResolvedValue({
            host: "pc.lan",
            port: 3389,
            username: "ana",
            protocol: "rdp"
        });
        db.remoteComputer.findFirst.mockResolvedValue({ id: "twin" });
        expect(await computerAdapter.clash(db as never, personal, toOrg(ORG), null)).toEqual({
            kind: "address",
            value: "pc.lan"
        });
        db.remoteComputer.findFirst.mockResolvedValue(null);
        expect(await computerAdapter.clash(db as never, personal, toOrg(ORG), null)).toBeNull();
    });

    it("moves with its history and drops what only the old owner could use", async () => {
        db.remoteComputer.findUnique.mockResolvedValue({
            path: { scope: "personal", ownerId: ME, orgId: null },
            power: { id: "p" }
        });
        db.organization.findUnique.mockResolvedValue({
            ownerId: OTHER,
            members: [{ userId: "m1" }]
        });
        db.remoteComputerRoute.findMany.mockResolvedValue([
            { userId: ME, path: { scope: "personal", ownerId: ME, orgId: null } }
        ]);
        db.remoteSavedLogin.count.mockResolvedValueOnce(3).mockResolvedValueOnce(2);
        db.remoteDesktopSession.count.mockResolvedValue(7);
        const impact = await computerAdapter.move(db as never, personal, toOrg(ORG), null);
        expect(db.remoteSavedLogin.deleteMany).toHaveBeenCalledWith({
            where: { computerId: ID, userId: { notIn: [OTHER, "m1"] } }
        });
        expect(db.remoteComputerRoute.deleteMany).toHaveBeenCalledWith({
            where: { computerId: ID, userId: { in: [ME] } }
        });
        expect(db.remoteComputerPower.deleteMany).toHaveBeenCalled();
        expect(db.remoteDesktopSession.updateMany).toHaveBeenCalledWith({
            where: { computerId: ID },
            data: { orgId: ORG }
        });
        expect(db.remoteComputer.update).toHaveBeenCalledWith({
            where: { id: ID },
            data: { orgId: ORG, pathId: null, groupId: null }
        });
        expect(impact.moves).toContainEqual({ key: "sessions", count: 7 });
        expect(impact.drops).toContainEqual({ key: "paths", count: 1 });
    });

    it("becomes the new person's own when it goes to an account", async () => {
        db.remoteComputer.findUnique.mockResolvedValue({ path: null, power: null });
        await computerAdapter.move(db as never, owned, toUser(ME), "Renamed");
        expect(db.accessGrant.deleteMany).toHaveBeenCalledWith({
            where: {
                subjectType: "remote-desktops.computer",
                subjectId: ID,
                principalType: { in: ["team", "role"] }
            }
        });
        expect(db.accessGrant.updateMany).toHaveBeenCalledWith({
            where: { subjectType: "remote-desktops.computer", subjectId: ID },
            data: { orgId: null }
        });
        expect(db.remoteComputer.update).toHaveBeenCalledWith({
            where: { id: ID },
            data: { orgId: null, createdById: ME, name: "Renamed", groupId: null }
        });
    });
});

describe("deploy projects", () => {
    const personal = { id: ID, name: "Shop", orgId: null, userId: ME };

    it("lets only the owner (or the organization's owner) give it away", async () => {
        db.project.findUnique.mockResolvedValue({ ownerId: ME });
        allow({ orgId: ORG, permissions: ["deploy.manage"] });
        expect(await projectAdapter.authorizeSource(actor(ME), personal)).toBe(true);
        expect(await projectAdapter.authorizeSource(actor(OTHER), personal)).toBe(false);
        db.project.findUnique.mockResolvedValue({ ownerId: OTHER });
        expect(
            await projectAdapter.authorizeSource(actor(ME), {
                ...personal,
                orgId: ORG,
                userId: null
            })
        ).toBe(false);
        allow({ orgId: ORG, permissions: ["*"], owner: true });
        expect(
            await projectAdapter.authorizeSource(actor(ME), {
                ...personal,
                orgId: ORG,
                userId: null
            })
        ).toBe(true);
    });

    it("needs deploy.manage on the destination organization", async () => {
        allow({ orgId: ORG, permissions: ["deploy.manage"] });
        expect(await projectAdapter.authorizeDestination(actor(ME), toOrg(ORG))).toBe(true);
        expect(await projectAdapter.authorizeDestination(actor(ME), toOrg(ORG_B))).toBe(false);
        allow({ orgId: ORG, permissions: ["people.manage"] });
        expect(await projectAdapter.authorizeDestination(actor(ME), toOrg(ORG))).toBe(false);
    });

    it("refuses a slug the new owner already has, and accepts a new name", async () => {
        db.project.findUniqueOrThrow.mockResolvedValue({ ownerId: ME, slug: "shop", name: "Shop" });
        db.project.findFirst.mockResolvedValueOnce({ id: "other" });
        expect(await projectAdapter.clash(db as never, personal, toUser(OTHER), null)).toEqual({
            kind: "name",
            value: "Shop"
        });
        expect(db.project.findFirst).toHaveBeenCalledWith({
            where: { id: { not: ID }, ownerId: OTHER, slug: "shop" },
            select: { id: true }
        });
        db.project.findFirst.mockResolvedValueOnce(null);
        expect(
            await projectAdapter.clash(db as never, personal, toUser(OTHER), "Store")
        ).toBeNull();
    });

    it("moves to an organization keeping its owner, with environments and telemetry", async () => {
        db.project.findUniqueOrThrow.mockResolvedValue({ ownerId: ME });
        db.environment.count.mockResolvedValue(2);
        db.application.count.mockResolvedValue(5);
        const impact = await projectAdapter.move(db as never, personal, toOrg(ORG), null);
        expect(db.telemetryProject.updateMany).toHaveBeenCalledWith({
            where: { deployProjectId: ID },
            data: { ownerId: ME, orgId: ORG }
        });
        expect(db.project.update).toHaveBeenCalledWith({
            where: { id: ID },
            data: { ownerId: ME, orgId: ORG }
        });
        expect(db.apiKey.deleteMany).not.toHaveBeenCalled();
        expect(impact.moves).toContainEqual({ key: "services", count: 5 });
    });

    it("drops tokens and team access when the owning person changes", async () => {
        db.project.findUniqueOrThrow.mockResolvedValue({ ownerId: OTHER });
        await projectAdapter.move(
            db as never,
            { ...personal, orgId: ORG, userId: null },
            toUser(ME),
            "Shop 2"
        );
        expect(db.apiKey.deleteMany).toHaveBeenCalledWith({ where: { projectId: ID } });
        expect(db.projectMember.deleteMany).toHaveBeenCalledTimes(2);
        expect(db.project.update).toHaveBeenCalledWith({
            where: { id: ID },
            data: { ownerId: ME, orgId: null, name: "Shop 2", slug: "shop-2" }
        });
    });
});

describe("tasks spaces", () => {
    const personal = { id: ID, name: "Home", orgId: null, userId: ME };

    it("authorizes the owner, a spaces manager and nobody else", async () => {
        db.taskSpace.findUnique.mockResolvedValue({ ownerId: OTHER });
        allow({ orgId: ORG, permissions: ["spaces.manage"] });
        expect(await taskSpaceAdapter.authorizeSource(actor(ME), personal)).toBe(true);
        expect(await taskSpaceAdapter.authorizeSource(actor(OTHER), personal)).toBe(false);
        expect(
            await taskSpaceAdapter.authorizeSource(actor(ME), {
                ...personal,
                orgId: ORG,
                userId: null
            })
        ).toBe(true);
        allow({ orgId: ORG, permissions: ["deploy.manage"] });
        expect(
            await taskSpaceAdapter.authorizeSource(actor(ME), {
                ...personal,
                orgId: ORG,
                userId: null
            })
        ).toBe(false);
        expect(await taskSpaceAdapter.authorizeDestination(actor(ME), toOrg(ORG))).toBe(false);
        expect(await taskSpaceAdapter.authorizeDestination(actor(ME), toUser(ME))).toBe(true);
    });

    it("leaves its teams behind and keeps the old owner on as an admin", async () => {
        db.taskSpace.findUniqueOrThrow.mockResolvedValue({ ownerId: ME });
        db.task.count.mockResolvedValue(40);
        await taskSpaceAdapter.move(db as never, personal, toOrg(ORG), null);
        expect(db.taskSpaceTeam.deleteMany).toHaveBeenCalledWith({ where: { spaceId: ID } });
        expect(db.accessGrant.updateMany).toHaveBeenCalledWith({
            where: { subjectType: "task.space", subjectId: ID },
            data: { orgId: ORG }
        });
        // The shares on the tasks and folders inside it name the new owner too.
        const inside = db.$executeRaw.mock.calls.map(
            ([sql, ...values]) => [(sql as string[]).join("?"), values] as const
        );
        for (const [kind, table] of [
            ["task.task", "Task"],
            ["task.folder", "TaskFolder"]
        ]) {
            const statement = inside.find(
                ([sql]) => sql.includes(`'${kind}'`) && sql.includes(`FROM "${table}"`)
            );
            expect(statement?.[1]).toEqual([ORG, ID]);
        }
        expect(db.taskSpace.update).toHaveBeenCalledWith({
            where: { id: ID },
            data: { orgId: ORG, ownerId: ME }
        });
        expect(db.taskSpaceMember.upsert).not.toHaveBeenCalled();
        await taskSpaceAdapter.move(db as never, personal, toUser(OTHER), null);
        expect(db.taskSpaceMember.upsert).toHaveBeenCalledWith(
            expect.objectContaining({ create: { spaceId: ID, userId: ME, role: "admin" } })
        );
        expect(db.taskSpace.update).toHaveBeenLastCalledWith({
            where: { id: ID },
            data: { orgId: null, ownerId: OTHER }
        });
    });
});

describe("installed apps and cloud accounts keep their owner", () => {
    const app = { id: ID, name: "Survival", orgId: null, userId: ME };

    it("moves between shelves and refuses a different person", async () => {
        db.installedApp.findUnique.mockResolvedValue({ ownerId: ME });
        allow({ orgId: ORG, permissions: ["deploy.manage"] });
        expect(await installedAppAdapter.authorizeSource(actor(ME), app)).toBe(true);
        expect(await installedAppAdapter.authorizeSource(actor(OTHER), app)).toBe(false);
        expect(await installedAppAdapter.authorizeDestination(actor(ME), toOrg(ORG))).toBe(true);
        expect(await installedAppAdapter.refuses?.(app, toUser(OTHER))).toBe("unsupported");
        expect(await installedAppAdapter.refuses?.(app, toUser(ME))).toBeNull();
        await installedAppAdapter.move(db as never, app, toOrg(ORG), null);
        expect(db.installedApp.update).toHaveBeenCalledWith({
            where: { id: ID },
            data: { orgId: ORG }
        });
    });

    it("moves a cloud account with its servers, and needs settings.manage in the organization", async () => {
        db.cloudAccount.findUnique.mockResolvedValue({ ownerId: ME });
        db.cloudServer.count.mockResolvedValue(3);
        allow({ orgId: ORG, permissions: ["settings.manage"] });
        const account = { id: ID, name: "Hetzner", orgId: null, userId: ME };
        expect(await cloudAccountAdapter.authorizeDestination(actor(ME), toOrg(ORG))).toBe(true);
        expect(await cloudAccountAdapter.authorizeDestination(actor(ME), toOrg(ORG_B))).toBe(false);
        expect(await cloudAccountAdapter.refuses?.(account, toUser(OTHER))).toBe("unsupported");
        const impact = await cloudAccountAdapter.move(db as never, account, toOrg(ORG), null);
        expect(db.cloudAccount.update).toHaveBeenCalledWith({
            where: { id: ID },
            data: { organizationId: ORG }
        });
        expect(impact.moves).toContainEqual({ key: "cloudServers", count: 3 });
    });
});
