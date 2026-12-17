/**
 * A grant on one note or one task inside an organization's space is held to that
 * organization's external sharing level, like a grant on the space itself.
 *
 * The real owner lookup and the real level rules run here; only the rows are
 * in memory. A genuinely personal note or task is governed by nobody.
 */

import { EVERY_DAY } from "@polaris/core";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ORG = "018f2b7a-0000-7000-8000-0000000000b1";
const OWNER = "018f2b7a-0000-7000-8000-0000000000a1";
const MEMBER = "018f2b7a-0000-7000-8000-0000000000a2";
const STRANGER = "018f2b7a-0000-7000-8000-0000000000a3";
const NOTE = "018f2b7a-0000-7000-8000-0000000000c1";
const TASK = "018f2b7a-0000-7000-8000-0000000000c2";
const OWN_NOTE = "018f2b7a-0000-7000-8000-0000000000c3";

type Row = Record<string, unknown>;

let level = "anyone";
let grants: Row[] = [];
const orgReads = vi.fn();

const SPACES: Record<string, string | null> = { [NOTE]: ORG, [TASK]: ORG, [OWN_NOTE]: null };
const ROSTER = [{ userId: MEMBER, restricted: false, suspendedAt: null }];

function fits(row: Row, where: Row): boolean {
    return Object.entries(where).every(([key, wanted]) => {
        if (key === "OR") return (wanted as Row[]).some((one) => fits(row, one));
        if (wanted !== null && typeof wanted === "object") {
            return (wanted as { in: unknown[] }).in.includes(row[key]);
        }
        return row[key] === wanted;
    });
}

const inSpace = async ({ where }: { where: { id: { in: string[] } } }) =>
    where.id.in.filter((id) => id in SPACES).map((id) => ({ id, space: { orgId: SPACES[id] } }));

vi.mock("@polaris/db", () => ({
    prisma: {
        accessGrant: {
            findMany: async ({ where }: { where: Row }) => grants.filter((row) => fits(row, where)),
            count: async () => grants.length,
            create: async ({ data }: { data: Row }) => {
                grants.push({ ...data, id: `g${grants.length}`, uses: 0 });
                return { id: `g${grants.length - 1}` };
            },
            createMany: async ({ data }: { data: Row[] }) => {
                for (const row of data) grants.push({ ...row, id: `g${grants.length}`, uses: 0 });
                return { count: data.length };
            }
        },
        note: { findMany: inSpace },
        task: { findMany: inSpace },
        user: { findUnique: async ({ where }: { where: { id: string } }) => ({ id: where.id }) },
        organization: {
            findUnique: async () => ({
                id: ORG,
                name: "Example Org",
                externalSharing: level,
                ownerId: OWNER,
                members: ROSTER
            }),
            findMany: async ({ where }: { where: { id: { in: string[] } } }) => {
                orgReads();
                return where.id.in.map((id) => ({
                    id,
                    externalSharing: level,
                    ownerId: OWNER,
                    members: ROSTER
                }));
            }
        },
        organizationMember: { findMany: async () => [] },
        orgRole: { findMany: async () => [] },
        teamMember: { findMany: async () => [] }
    }
}));
vi.mock("@/lib/orgs/org-service", () => ({
    teamIdsFor: async () => [],
    memberOrgIds: async () => []
}));
vi.mock("@/lib/request-context", () => ({ clientIp: async () => undefined }));
// The share checks of each app are not what is read here.
vi.mock("@/lib/session", () => ({}));
vi.mock("@/lib/deploy-project-access", () => ({}));
vi.mock("@/lib/automations/runner", () => ({}));
vi.mock("@/lib/notes/access", () => ({}));
vi.mock("@/lib/office/documents", () => ({}));
vi.mock("@/lib/chat/access", () => ({}));
vi.mock("@/lib/tasks/access", () => ({}));
vi.mock("@/lib/machines/machine-access", () => ({}));
vi.mock("@/lib/access/app-subjects", () => ({}));
vi.mock("@/lib/mailbox/access", () => ({}));

const core = await import("@polaris/core");
const access = await import("@/lib/access/grants");
const { SharingBlockedError } = await import("@/lib/external-sharing");

function stored(subjectType: string, subjectId: string, principalId: string, over: Row = {}): Row {
    return {
        id: `grant-${subjectType}-${principalId}`,
        subjectType,
        subjectId,
        principalType: "user",
        principalId,
        capability: "view",
        actions: [],
        startsAt: null,
        endsAt: null,
        days: EVERY_DAY,
        startMinute: null,
        endMinute: null,
        timeZone: "",
        maxUses: null,
        uses: 0,
        nearbyMeters: null,
        orgId: null,
        ...over
    };
}

const input = (principalId: string) =>
    core.accessGrantSchema.parse({
        principalType: "user",
        principalId,
        capability: "view",
        actions: []
    });

beforeEach(() => {
    vi.clearAllMocks();
    level = "anyone";
    grants = [];
});

describe.each([
    ["note.note", NOTE],
    ["task.task", TASK]
] as const)("a grant on one %s in an organization's space", (subject, id) => {
    it("is refused for somebody the level turns away, and written at a looser one", async () => {
        level = "members";
        await expect(
            access.writeGrant(subject, id, input(STRANGER), OWNER, [])
        ).rejects.toBeInstanceOf(SharingBlockedError);
        expect(grants).toHaveLength(0);
        await access.writeGrant(subject, id, input(MEMBER), OWNER, []);
        expect(grants.at(-1)!.orgId).toBe(ORG);
        level = "anyone";
        await access.writeGrant(subject, id, input(STRANGER), OWNER, []);
        expect(grants).toHaveLength(2);
    });

    it("is refused in a bulk write, and none of the list is written", async () => {
        level = "members";
        await expect(
            access.writeGrants(subject, id, [input(MEMBER), input(STRANGER)], OWNER, [])
        ).rejects.toBeInstanceOf(SharingBlockedError);
        expect(grants).toHaveLength(0);
    });

    it("stored without its organization follows the level as it is now", async () => {
        grants = [stored(subject, id, STRANGER)];
        const reached = async () => ({
            list: (await access.grantedSubjects(STRANGER, subject)).has(id),
            live: (await access.liveGrants(STRANGER, subject, id)).length > 0,
            one: (await access.grantedCapability(STRANGER, subject, id)) !== "",
            actions: (await access.grantedActions(STRANGER, subject)).has(id),
            any: await access.reachesAnySubject(STRANGER, [subject]),
            many: (await access.grantedCapabilities([STRANGER], subject, id, async () => [])).has(
                STRANGER
            ),
            holders: (await access.grantHolders(subject, id, "view")).includes(STRANGER)
        });
        const all = (held: boolean) => ({
            list: held,
            live: held,
            one: held,
            actions: held,
            any: held,
            many: held,
            holders: held
        });
        expect(await reached()).toEqual(all(true));
        level = "members";
        expect(await reached()).toEqual(all(false));
        level = "anyone";
        expect(await reached()).toEqual(all(true));
    });
});

it("never holds a grant on somebody's own note to an organization's level", async () => {
    level = "members";
    await access.writeGrant("note.note", OWN_NOTE, input(STRANGER), OWNER, []);
    expect(grants.at(-1)!.orgId).toBeNull();
    expect((await access.grantedSubjects(STRANGER, "note.note")).has(OWN_NOTE)).toBe(true);
    expect(orgReads).not.toHaveBeenCalled();
});

it("reads the rosters once for a whole list, not once per row", async () => {
    level = "members";
    grants = Array.from({ length: 20 }, (_, index) =>
        stored("note.note", NOTE, STRANGER, { id: `g${index}` })
    );
    await access.grantedSubjects(STRANGER, "note.note");
    expect(orgReads).toHaveBeenCalledTimes(1);
});
