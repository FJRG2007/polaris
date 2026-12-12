/**
 * Groups of remote computers: who may make, rename, delete and fill one, that a
 * group stays one level deep and on its own shelf, and what the rail counts for
 * somebody who can only open some of the computers.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const ORG = "0190b9f6-0000-7000-8000-0000000000a0";
const OTHER_ORG = "0190b9f6-0000-7000-8000-0000000000a1";
const id = (n: number) => `0190b9f6-0000-7000-8000-${String(n).padStart(12, "0")}`;

type Row = Record<string, unknown>;
const state = vi.hoisted(() => ({
    manager: true,
    shelf: null as string | null,
    members: new Map<string, string[]>(),
    granted: new Set<string>(),
    groups: new Map<string, Row>(),
    computers: new Map<string, Row>(),
    audits: [] as Row[],
    next: 100
}));

vi.mock("@polaris/app-host", () => ({
    host: {
        session: { sessionCan: vi.fn(async () => state.manager) },
        accessGrants: {
            grantedSubjects: vi.fn(
                async () => new Map([...state.granted].map((one) => [one, "connect"]))
            ),
            outsideGrantedIds: vi.fn(async () => [])
        },
        auditService: { recordAudit: vi.fn(async (event: Row) => void state.audits.push(event)) },
        workspaceScope: {
            currentShelf: vi.fn(async () => ({ orgId: state.shelf })),
            orgAccess: vi.fn(async (_user: unknown, orgId: string) =>
                state.members.has(orgId) ? { permissions: state.members.get(orgId) } : null
            )
        },
        i18nRequest: { getLocale: vi.fn(async () => "en-US"), getClient: vi.fn(async () => null) }
    }
}));

vi.mock("@polaris/db", () => {
    const sameShelf = (row: Row, where: Row) =>
        !("orgId" in where) || (row.orgId ?? null) === where.orgId;
    return {
        prisma: {
            remoteComputerGroup: {
                findUnique: vi.fn(
                    async ({ where }: { where: { id: string } }) =>
                        state.groups.get(where.id) ?? null
                ),
                findMany: vi.fn(async ({ where }: { where: Row }) =>
                    [...state.groups.values()].filter(
                        (row) =>
                            sameShelf(row, where) &&
                            (!("parentId" in where) || row.parentId === where.parentId)
                    )
                ),
                findFirst: vi.fn(
                    async ({
                        where
                    }: {
                        where: {
                            orgId: string | null;
                            parentId: string | null;
                            name: { equals: string };
                            id?: { not: string };
                        };
                    }) =>
                        [...state.groups.values()].find(
                            (row) =>
                                (row.orgId ?? null) === where.orgId &&
                                (row.parentId ?? null) === where.parentId &&
                                String(row.name).toLowerCase() ===
                                    where.name.equals.toLowerCase() &&
                                row.id !== where.id?.not
                        ) ?? null
                ),
                count: vi.fn(
                    async ({ where }: { where: Row }) =>
                        [...state.groups.values()].filter((row) => sameShelf(row, where)).length
                ),
                create: vi.fn(async ({ data }: { data: Row }) => {
                    const row = { id: id(state.next++), parentId: null, ...data };
                    state.groups.set(row.id as string, row);
                    return row;
                }),
                update: vi.fn(async ({ where, data }: { where: { id: string }; data: Row }) =>
                    Object.assign(state.groups.get(where.id)!, data)
                ),
                delete: vi.fn(
                    async ({ where }: { where: { id: string } }) =>
                        void state.groups.delete(where.id)
                )
            },
            remoteComputer: {
                findMany: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
                    [...state.computers.values()].filter((row) =>
                        where.id.in.includes(row.id as string)
                    )
                ),
                updateMany: vi.fn(
                    async ({
                        where,
                        data
                    }: {
                        where: { id: { in: string[] }; orgId: string | null };
                        data: Row;
                    }) => {
                        for (const row of state.computers.values())
                            if (where.id.in.includes(row.id as string) && row.orgId === where.orgId)
                                Object.assign(row, data);
                    }
                ),
                groupBy: vi.fn(
                    async ({ where }: { where: { AND: Row[]; id?: { in: string[] } } }) => {
                        const counts = new Map<string | null, number>();
                        // The list's own `where` names the shelf inside its AND.
                        const shelf = where.AND.find((part) => "orgId" in part)?.orgId ?? null;
                        for (const row of state.computers.values()) {
                            if (
                                (row.orgId ?? null) !== shelf ||
                                (where.id && !where.id.in.includes(row.id as string))
                            )
                                continue;
                            const key = (row.groupId as string | null) ?? null;
                            counts.set(key, (counts.get(key) ?? 0) + 1);
                        }
                        return [...counts].map(([groupId, count]) => ({
                            groupId,
                            _count: { _all: count }
                        }));
                    }
                )
            }
        }
    };
});

import * as groups from "@polaris-app/remote-desktops/src/lib/groups";
import { RemoteRefusal } from "@polaris-app/remote-desktops/src/lib/outcome";
import {
    groupNameProblem,
    groupPath,
    normalizeGroupName,
    orderGroups,
    createGroupSchema
} from "@polaris-app/remote-desktops/src/model/groups";

const user = { id: "u1", isAdmin: false } as never;
const refusal = async (run: Promise<unknown>) =>
    (
        (await run.then(
            () => null,
            (caught: unknown) => caught
        )) as RemoteRefusal | null
    )?.key ?? null;

function put(table: Map<string, Row>, row: Row): string {
    table.set(row.id as string, row);
    return row.id as string;
}

beforeEach(() => {
    state.manager = true;
    state.shelf = null;
    state.members = new Map([
        [ORG, ["remote-desktops.manage"]],
        [OTHER_ORG, []]
    ]);
    state.granted = new Set();
    state.groups.clear();
    state.computers.clear();
    state.audits.length = 0;
});

describe("making groups", () => {
    it("lets a manager make one on the open shelf and records it", async () => {
        state.shelf = ORG;
        const made = await groups.createGroup(user, { name: "Reception", parentId: null });
        expect(state.groups.get(made.id)).toMatchObject({
            name: "Reception",
            orgId: ORG,
            createdById: "u1",
            parentId: null
        });
        expect(state.audits[0]).toMatchObject({
            action: "remote-desktops.group.create",
            targetId: made.id
        });
    });

    it("refuses somebody who only uses computers", async () => {
        state.manager = false;
        expect(await refusal(groups.createGroup(user, { name: "Reception", parentId: null }))).toBe(
            "errors.forbidden"
        );
    });

    it("refuses an organization's shelf where the role does not manage computers", async () => {
        state.shelf = OTHER_ORG;
        expect(await refusal(groups.createGroup(user, { name: "Reception", parentId: null }))).toBe(
            "errors.forbidden"
        );
    });

    it("nests one level and no deeper, and only inside a group of the same shelf", async () => {
        const top = put(state.groups, { id: id(1), name: "Floor 1", orgId: null, parentId: null });
        const inner = await groups.createGroup(user, { name: "Room 2", parentId: top });
        expect(state.groups.get(inner.id)?.parentId).toBe(top);
        expect(await refusal(groups.createGroup(user, { name: "Desk", parentId: inner.id }))).toBe(
            "errors.groupDepth"
        );
        const elsewhere = put(state.groups, {
            id: id(2),
            name: "Their floor",
            orgId: ORG,
            parentId: null
        });
        expect(await refusal(groups.createGroup(user, { name: "Desk", parentId: elsewhere }))).toBe(
            "errors.notFound"
        );
    });

    it("refuses a name beside it in any casing, but allows the same name in another group", async () => {
        const top = put(state.groups, { id: id(1), name: "Floor 1", orgId: null, parentId: null });
        put(state.groups, { id: id(3), name: "Floor 2", orgId: null, parentId: null });
        await groups.createGroup(user, { name: "Room", parentId: top });
        expect(await refusal(groups.createGroup(user, { name: "room", parentId: top }))).toBe(
            "errors.groupNameTaken"
        );
        expect(await refusal(groups.createGroup(user, { name: "FLOOR 2", parentId: null }))).toBe(
            "errors.groupNameTaken"
        );
        expect(
            await refusal(groups.createGroup(user, { name: "Room", parentId: id(3) }))
        ).toBeNull();
    });
});

describe("renaming and deleting", () => {
    it("renames, refusing a taken name and a group the caller does not manage", async () => {
        const one = put(state.groups, { id: id(1), name: "A", orgId: null, parentId: null });
        put(state.groups, { id: id(2), name: "B", orgId: null, parentId: null });
        await groups.renameGroup(user, { id: one, name: "C" });
        expect(state.groups.get(one)?.name).toBe("C");
        // The same name in another casing is its own, not a clash.
        await groups.renameGroup(user, { id: one, name: "c" });
        expect(await refusal(groups.renameGroup(user, { id: one, name: "b" }))).toBe(
            "errors.groupNameTaken"
        );
        const theirs = put(state.groups, {
            id: id(5),
            name: "Theirs",
            orgId: OTHER_ORG,
            parentId: null
        });
        expect(await refusal(groups.renameGroup(user, { id: theirs, name: "Mine" }))).toBe(
            "errors.notFound"
        );
    });

    it("deletes a group it manages and not one it does not", async () => {
        const one = put(state.groups, { id: id(1), name: "A", orgId: ORG, parentId: null });
        await groups.deleteGroup(user, one);
        expect(state.groups.has(one)).toBe(false);
        const theirs = put(state.groups, {
            id: id(5),
            name: "Theirs",
            orgId: OTHER_ORG,
            parentId: null
        });
        expect(await refusal(groups.deleteGroup(user, theirs))).toBe("errors.notFound");
        expect(state.groups.has(theirs)).toBe(true);
    });
});

describe("filing computers", () => {
    const pc = (n: number, orgId: string | null, groupId: string | null = null) =>
        put(state.computers, { id: id(n), name: `PC ${n}`, orgId, groupId });

    it("files and unfiles computers of one shelf in a group of that shelf", async () => {
        const group = put(state.groups, { id: id(1), name: "A", orgId: null, parentId: null });
        const [a, b] = [pc(10, null), pc(11, null)];
        expect(await groups.moveComputers(user, [a, b, a], group)).toBe(2);
        expect(state.computers.get(a)?.groupId).toBe(group);
        await groups.moveComputers(user, [a], null);
        expect(state.computers.get(a)?.groupId).toBeNull();
        expect(state.computers.get(b)?.groupId).toBe(group);
    });

    it("moves nothing when one is gone, from another shelf, or the group is on a different shelf", async () => {
        const group = put(state.groups, { id: id(1), name: "A", orgId: null, parentId: null });
        const mine = pc(10, null);
        const theirs = pc(11, ORG);
        expect(await refusal(groups.moveComputers(user, [mine, id(99)], group))).toBe(
            "errors.notFound"
        );
        expect(await refusal(groups.moveComputers(user, [mine, theirs], group))).toBe(
            "errors.notFound"
        );
        expect(await refusal(groups.moveComputers(user, [theirs], group))).toBe("errors.notFound");
        expect(state.computers.get(mine)?.groupId).toBeNull();
        expect(state.computers.get(theirs)?.groupId).toBeNull();
    });

    it("refuses computers of an organization the caller does not manage", async () => {
        const theirs = pc(12, OTHER_ORG);
        expect(await refusal(groups.moveComputers(user, [theirs], null))).toBe("errors.notFound");
    });
});

describe("the rail", () => {
    it("counts a manager's computers by group, an outer group counting the ones inside it", async () => {
        const top = put(state.groups, { id: id(1), name: "Floor", orgId: null, parentId: null });
        const inner = put(state.groups, { id: id(2), name: "Room", orgId: null, parentId: top });
        put(state.computers, { id: id(10), orgId: null, groupId: top });
        put(state.computers, { id: id(11), orgId: null, groupId: inner });
        put(state.computers, { id: id(12), orgId: null, groupId: null });
        const list = await groups.listGroups(user);
        expect(list).toMatchObject({ ungrouped: 1, total: 3 });
        expect(list.groups.find((group) => group.id === top)?.count).toBe(2);
        expect(list.groups.find((group) => group.id === inner)?.count).toBe(1);
    });

    it("shows somebody who can open only some computers just their groups and counts", async () => {
        state.manager = false;
        const mine = put(state.groups, { id: id(1), name: "Mine", orgId: null, parentId: null });
        put(state.groups, { id: id(2), name: "Not for them", orgId: null, parentId: null });
        put(state.computers, { id: id(10), orgId: null, groupId: mine });
        put(state.computers, { id: id(11), orgId: null, groupId: null });
        state.granted = new Set([id(10)]);
        const list = await groups.listGroups(user);
        expect(list.groups.map((group) => group.name)).toEqual(["Mine"]);
        expect(list).toMatchObject({ total: 1, ungrouped: 0 });
    });

    it("shows nothing to somebody with nothing shared", async () => {
        state.manager = false;
        put(state.groups, { id: id(1), name: "Mine", orgId: null, parentId: null });
        expect(await groups.listGroups(user)).toEqual({ groups: [], ungrouped: 0, total: 0 });
    });

    it("resolves a group to itself and the groups inside it, on its own shelf only", async () => {
        const top = put(state.groups, { id: id(1), name: "Floor", orgId: null, parentId: null });
        const inner = put(state.groups, { id: id(2), name: "Room", orgId: null, parentId: top });
        expect(await groups.groupScope(null, top)).toEqual([top, inner]);
        expect(await groups.groupScope(ORG, top)).toEqual([]);
        expect(await groups.groupScope(null, id(77))).toEqual([]);
    });
});

describe("a group's name and order", () => {
    it("is trimmed with its inner spaces collapsed, and an empty one is only incomplete", () => {
        expect(normalizeGroupName("  Front   desk ")).toBe("Front desk");
        expect(groupNameProblem("")).toBe("nameRequired");
        expect(groupNameProblem("x".repeat(61))).toBe("nameTooLong");
        expect(groupNameProblem("Front desk")).toBeNull();
        expect(createGroupSchema.parse({ name: "  Lab  " })).toEqual({
            name: "Lab",
            parentId: null
        });
        expect(createGroupSchema.safeParse({ name: "   " }).success).toBe(false);
    });

    it("lists a group's inner groups under it, and names an inner one with its parent", () => {
        const views = [
            { id: "c", name: "Zeta", parentId: null, count: 0 },
            { id: "b", name: "Beta", parentId: "a", count: 0 },
            { id: "a", name: "Alpha", parentId: null, count: 0 },
            { id: "d", name: "Alpha 2", parentId: "a", count: 0 }
        ];
        expect(orderGroups(views).map((group) => group.id)).toEqual(["a", "d", "b", "c"]);
        expect(groupPath(views, "b")).toBe("Alpha / Beta");
        expect(groupPath(views, "c")).toBe("Zeta");
        expect(groupPath(views, null)).toBe("");
    });
});
