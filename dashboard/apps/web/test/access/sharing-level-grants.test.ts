/**
 * An organization's external sharing level, where grants are resolved.
 *
 * Every reader of a grant answers the same: the list a screen draws, the actions
 * it offers, the check on one thing, the batch over many people and who an alert
 * goes to. The real level rules run here against an in-memory roster.
 */

import { EVERY_DAY } from "@polaris/core";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ORG = "org-a";
const OWNER = "owner";
const MEMBER = "member";
const GUEST = "guest";
const STRANGER = "stranger";
const DOOR = "door-1";
const PEOPLE = [OWNER, MEMBER, GUEST, STRANGER];

type Row = Record<string, unknown>;

let level = "anyone";
let grants: Row[] = [];
let owning: { id: string } | null = { id: ORG };
const orgReads = vi.fn();

const ROSTER = [
    { userId: MEMBER, restricted: false, suspendedAt: null },
    { userId: GUEST, restricted: true, suspendedAt: null }
];

function fits(row: Row, where: Row): boolean {
    return Object.entries(where).every(([key, wanted]) => {
        if (key === "OR") return (wanted as Row[]).some((one) => fits(row, one));
        if (wanted !== null && typeof wanted === "object") {
            return (wanted as { in: unknown[] }).in.includes(row[key]);
        }
        return row[key] === wanted;
    });
}

vi.mock("@polaris/db", () => ({
    prisma: {
        accessGrant: {
            findMany: async ({ where }: { where: Row }) => grants.filter((row) => fits(row, where)),
            findFirst: async ({ where }: { where: Row }) =>
                grants.find((row) => fits(row, where)) ?? null,
            count: async () => grants.length,
            create: async ({ data }: { data: Row }) => {
                grants.push({ ...data, id: `g${grants.length}`, uses: 0 });
                return { id: `g${grants.length - 1}` };
            },
            updateMany: async ({ where, data }: { where: Row; data: Row }) => {
                const rows = grants.filter((row) => fits(row, where));
                for (const row of rows) Object.assign(row, data);
                return { count: rows.length };
            }
        },
        organization: {
            findUnique: async () => ({ externalSharing: level, ownerId: OWNER, members: ROSTER }),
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
vi.mock("@/lib/orgs/org-service", () => ({ teamIdsFor: async () => [] }));
vi.mock("@/lib/access/sharing-service", () => ({ subjectOrg: async () => owning }));
vi.mock("@/lib/request-context", () => ({ clientIp: async () => undefined }));

const core = await import("@polaris/core");
const access = await import("@/lib/access/grants");
const { SharingBlockedError } = await import("@/lib/external-sharing");

function grant(principalId: string, over: Row = {}): Row {
    return {
        id: `grant-${principalId}`,
        subjectType: "place.device",
        subjectId: DOOR,
        principalType: "user",
        principalId,
        capability: "control",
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
        orgId: ORG,
        ...over
    };
}

/** Who each reader of a grant lets through, at the level set. */
async function reached(): Promise<Record<string, string[]>> {
    const allowed = async (check: (id: string) => Promise<boolean>) => {
        const found: string[] = [];
        for (const id of PEOPLE) if (await check(id)) found.push(id);
        return found;
    };
    const batch = await access.grantedCapabilities(PEOPLE, "place.device", DOOR, async () => []);
    return {
        liveGrants: await allowed(
            async (id) => (await access.liveGrants(id, "place.device", DOOR)).length > 0
        ),
        grantedCapability: await allowed(
            async (id) => (await access.grantedCapability(id, "place.device", DOOR)) !== ""
        ),
        grantedSubjects: await allowed(async (id) =>
            (await access.grantedSubjects(id, "place.device")).has(DOOR)
        ),
        grantedActions: await allowed(async (id) =>
            (await access.grantedActions(id, "place.device")).has(DOOR)
        ),
        reachesAnySubject: await allowed((id) => access.reachesAnySubject(id, ["place.device"])),
        grantedCapabilities: PEOPLE.filter((id) => batch.has(id)),
        grantHolders: await access.grantHolders("place.device", DOOR, "control")
    };
}

function everyReader(people: string[]): Record<string, string[]> {
    return Object.fromEntries(
        [
            "liveGrants",
            "grantedCapability",
            "grantedSubjects",
            "grantedActions",
            "reachesAnySubject",
            "grantedCapabilities",
            "grantHolders"
        ].map((reader) => [reader, people])
    );
}

beforeEach(() => {
    vi.clearAllMocks();
    level = "anyone";
    owning = { id: ORG };
    grants = PEOPLE.map((id) => grant(id));
});

describe("a grant on something an organization owns", () => {
    it.each([
        ["anyone", PEOPLE],
        ["guests", PEOPLE],
        ["existing", [OWNER, MEMBER, GUEST]],
        ["members", [OWNER, MEMBER]]
    ])("at '%s' every reader lets the same people through", async (set, people) => {
        level = set;
        expect(await reached()).toEqual(everyReader(people));
    });

    it("comes back when the level is loosened, with nothing rewritten", async () => {
        level = "members";
        await reached();
        level = "anyone";
        expect(await reached()).toEqual(everyReader(PEOPLE));
    });

    it("reads the rosters once, however many things were shared", async () => {
        level = "members";
        grants = Array.from({ length: 20 }, (_, index) =>
            grant(STRANGER, { id: `g${index}`, subjectId: `door-${index}`, orgId: `org-${index}` })
        );
        expect((await access.grantedSubjects(STRANGER, "place.device")).size).toBe(0);
        expect(orgReads).toHaveBeenCalledTimes(1);
    });
});

it("never holds a grant on somebody's own thing to an organization's level", async () => {
    level = "members";
    grants = PEOPLE.map((id) => grant(id, { orgId: null }));
    expect(await reached()).toEqual(everyReader(PEOPLE));
    expect(orgReads).not.toHaveBeenCalled();
});

describe("a link on something an organization owns", () => {
    const input = () => core.grantLinkSchema.parse({ capability: "control", actions: ["open"] });

    it("is stamped with its organization and stops while the level is tighter", async () => {
        const { id, token } = await access.writeGrantLink("place.device", DOOR, input(), OWNER);
        expect(grants.at(-1)!.orgId).toBe(ORG);
        expect((await access.linkReach(token))!.standing).toBe("live");
        expect(await access.linkGrantStands(id, "place.device", DOOR)).toBe(true);
        level = "members";
        expect((await access.linkReach(token))!.standing).toBe("denied");
        expect(await access.linkGrantStands(id, "place.device", DOOR)).toBe(false);
    });

    it("is held to the level even when its row names no organization", async () => {
        const { token } = await access.writeGrantLink("place.device", DOOR, input(), OWNER);
        grants.at(-1)!.orgId = null;
        level = "members";
        expect((await access.linkReach(token))!.standing).toBe("denied");
        owning = null;
        expect((await access.linkReach(token))!.standing).toBe("live");
    });

    it("cannot be opened up past the level after it was made", async () => {
        const { id } = await access.writeGrantLink("place.device", DOOR, input(), OWNER);
        level = "members";
        await access.setLinkAudience("place.device", DOOR, id, "org", ORG);
        await expect(
            access.setLinkAudience("place.device", DOOR, id, "anyone", ORG)
        ).rejects.toBeInstanceOf(SharingBlockedError);
        expect(grants.at(-1)!.linkAudience).toBe("org");
    });
});
