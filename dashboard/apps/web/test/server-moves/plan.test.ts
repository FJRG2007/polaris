/** When the old copy of a moved service may go, and what each address needs. */

import { describe, expect, it } from "vitest";
import { afterFailure, canRetire, givesUpUndoing, type MovingName } from "@/lib/server-moves/plan";

const HOUR = 3_600_000;
const switched = new Date("2026-12-01T12:00:00Z");
const after = (ms: number) => new Date(switched.getTime() + ms);
const name = (over: Partial<MovingName>): MovingName => ({
    hostname: "shop.example.com",
    how: "cloudflare",
    to: "192.0.2.7",
    ttl: 60,
    ...over
});

describe("the old copy", () => {
    it("stays a minute even when no address moved", () => {
        expect(canRetire([], switched, after(59_000))).toBe(false);
        expect(canRetire([name({ how: "none" })], switched, after(61_000))).toBe(true);
    });

    it("stays until the last old answer has run out", () => {
        const moved = [name({ ttl: 300, movedAt: after(0).toISOString() })];
        expect(canRetire(moved, switched, after(350_000))).toBe(false);
        expect(canRetire(moved, switched, after(361_000))).toBe(true);
    });

    it("waits for a record nobody has changed, for a week", () => {
        const waiting = [name({ how: "manual" })];
        expect(canRetire(waiting, switched, after(6 * 24 * HOUR))).toBe(false);
        expect(canRetire(waiting, switched, after(7 * 24 * HOUR))).toBe(true);
    });

    it("answers a free address that cannot follow for a day", () => {
        const free = [name({ how: "replaced", movedAt: after(0).toISOString() })];
        expect(canRetire(free, switched, after(23 * HOUR))).toBe(false);
        expect(canRetire(free, switched, after(24 * HOUR))).toBe(true);
    });
});

it("undoes a failure before the switch, and never one after it", () => {
    expect(afterFailure("copying")).toBe("rolling-back");
    expect(afterFailure("releasing")).toBe("rolling-back");
    expect(afterFailure("settling")).toBe("settling");
    expect(afterFailure("rolling-back")).toBe("failed");
});

it("keeps trying to bring the old copy back for a day", () => {
    expect(givesUpUndoing(switched, after(23 * HOUR))).toBe(false);
    expect(givesUpUndoing(switched, after(25 * HOUR))).toBe(true);
});

it("fills the very volume a database mounts when it starts on the new server", async () => {
    const { dbComposeSpec } = await import("@polaris/deploy");
    const project = "polaris-db-0123abcd";
    const { helperSpec } = await import("@/lib/server-moves/plan");
    const copied = helperSpec({
        moveId: "0190a000-0000-7000-8000-000000000001",
        side: "to",
        project,
        volumes: [{ kind: "volume", source: "postgres-data-0123abcd" }]
    });
    const started = dbComposeSpec(
        {
            ref: { name: "shop-orders", project },
            image: "postgres:17",
            env: {},
            volumeName: "postgres-data-0123abcd",
            dataPath: "/var/lib/postgresql/data"
        } as never,
        "polaris-proxy"
    );
    // A volume is named after its project, so both have to agree for it to be one.
    expect(copied.project).toBe(started.project);
    expect(copied.volumes).toEqual(started.volumes);
    expect(copied.externalVolumes).toBeUndefined();
});
