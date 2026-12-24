/**
 * The Polaris Cloud name as a deploy zone: offered and minted under exactly while
 * the instance is linked, the default only when the operator has no zone of their
 * own, and gone the moment the link is revoked - so a service never takes a name
 * under an address that no longer points here.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const findUnique = vi.fn();

vi.mock("@polaris/db", () => ({ prisma: { setting: { findUnique, upsert: vi.fn(), deleteMany: vi.fn() } } }));

const { CLOUD_ZONE_KEY, deployHostname, listDeployZones } = await import("../../src/lib/domain-zones");
const { forgetSettingReads } = await import("../../src/lib/setting-store");

const LINK = {
    instanceId: "0190a7c2-6d6e-7c1a-9f00-00000000000b",
    name: "myhome",
    hostname: "myhome.onpolaris.app",
    key: "sealed",
    linkedAt: "2026-12-03T10:00:00.000Z",
    revoked: false
};

function stored(values: Record<string, unknown>): void {
    findUnique.mockImplementation(async ({ where }: { where: { key: string } }) => {
        const value = values[where.key];
        if (value === undefined) return null;
        return { value: typeof value === "string" ? value : JSON.stringify(value) };
    });
}

beforeEach(() => {
    findUnique.mockReset();
    forgetSettingReads();
});

describe("the Polaris Cloud zone", () => {
    it("is offered, and is the default, on an instance with no domain of its own", async () => {
        stored({ "cloud.link": LINK });
        expect(await listDeployZones()).toEqual([
            { label: CLOUD_ZONE_KEY, host: "myhome.onpolaris.app", primary: true, kind: "cloud" }
        ]);
    });

    it("is offered but not the default beside a configured, proven zone", async () => {
        stored({
            "cloud.link": LINK,
            "domain.zones": { baseDomain: "example.com", zones: [{ label: "plr", scope: "deploy", primary: true }] },
            "domain.zones.verified": "1"
        });
        const zones = await listDeployZones();
        expect(zones.find((zone) => zone.kind === "zone")?.primary).toBe(true);
        expect(zones.find((zone) => zone.kind === "cloud")).toMatchObject({ primary: false });
    });

    it("mints one label under the instance name", async () => {
        stored({ "cloud.link": LINK });
        expect(await deployHostname("blog", { zoneLabel: CLOUD_ZONE_KEY, subdomain: "Blog" })).toEqual({
            hostname: "blog.myhome.onpolaris.app",
            zoneHost: "myhome.onpolaris.app"
        });
    });

    it("is neither offered nor minted when unlinked or revoked", async () => {
        stored({});
        expect(await listDeployZones()).toEqual([]);
        expect(await deployHostname("blog", { zoneLabel: CLOUD_ZONE_KEY })).toBe("unknown-zone");
        forgetSettingReads();
        stored({ "cloud.link": { ...LINK, revoked: true } });
        expect(await listDeployZones()).toEqual([]);
        expect(await deployHostname("blog", { zoneLabel: CLOUD_ZONE_KEY })).toBe("unknown-zone");
    });

    it("ignores a stored link whose hostname is not under the zone", async () => {
        stored({ "cloud.link": { ...LINK, hostname: "evil.example.com" } });
        expect(await deployHostname("blog", { zoneLabel: CLOUD_ZONE_KEY })).toBe("unknown-zone");
    });
});
