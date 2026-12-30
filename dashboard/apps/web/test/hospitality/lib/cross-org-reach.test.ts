/**
 * Another organization's venue is out of reach of every server action that
 * names it or anything in it, not only of the paths that open a check.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const db = vi.hoisted(() => ({
    current: null as null | ReturnType<typeof import("../helpers/service-db").serviceDb>
}));

vi.mock("@polaris/db", async () => {
    const { serviceDb } = await import("../helpers/service-db");
    db.current = serviceDb();
    return { Prisma: {}, prisma: db.current.prisma };
});
vi.mock("@polaris-app/hospitality/src/lib/i18n", () => ({ hospitalityT: async () => (key: string) => key }));
vi.mock("@polaris/app-host", () => ({ host: {} }));

const { reach } = await import("@polaris-app/hospitality/src/lib/reach");

const outsider = { id: "u", name: "Eve", barred: new Set(["theirs"]) };
const rows = (model: string) => db.current!.rows(model);

describe("hospitality reach", () => {
    beforeEach(() => {
        db.current!.reset();
        rows("hospitalityOrder").push({ id: "o", venueId: "theirs" });
        rows("hospitalityDevice").push({ id: "d", venueId: "theirs" });
        rows("hospitalityShift").push({ id: "s", venueId: "mine" });
    });

    it.each([
        ["a venue", { venueId: "theirs" }, {}],
        ["one of two venues", {}, { venueId: ["mine", "theirs"] }],
        ["a check", { orderId: "o" }, {}],
        ["a device named by id", { id: "d" }, { deviceId: "d" }]
    ])("refuses %s of another organization", async (_, input, named) => {
        await expect(reach(outsider, input, named)).rejects.toMatchObject({ message: "orders.gone" });
    });

    it("lets their own through, and leaves what is not stored to the action", async () => {
        await expect(reach(outsider, { venueId: "mine", shiftId: "s", orderId: "nothing" })).resolves.toBeUndefined();
    });

    it("holds every action that takes a venue's id", () => {
        const folder = join(__dirname, "../../../../hospitality/src/actions");
        // Actions that check inside the library they call, with the actor.
        const inside = /ownVenue|latestRun\([^)]*user|clockVenue\(user|readClockBoard\(user|venueOnShelf|openVenueShelf|scoped\(|resolveVenue\([^;]*user/;
        const open: string[] = [];
        for (const file of readdirSync(folder)) {
            const source = readFileSync(join(folder, file), "utf8");
            for (const action of source.split(/^export async function /m).slice(1)) {
                const body = action.split("\n}\n")[0]!;
                if (/input\.data\.venueId/.test(body) && !inside.test(body)) open.push(`${file}:${action.split("(")[0]}`);
            }
        }
        expect(open).toEqual([]);
    });
});
