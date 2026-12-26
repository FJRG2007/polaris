/** BUG-0482: LG speakers on the network are added without being asked for. */

import { beforeEach, describe, expect, it, vi } from "vitest";

const accounts = vi.hoisted(() => ({
    discoverUnits: vi.fn(),
    accountWithCredentials: vi.fn(),
    connectAccount: vi.fn(),
    rememberSpeakers: vi.fn(),
    speakersAddedOf: vi.fn(),
    driverFor: () => ({ list: async () => [{ name: "Sound Suite1" }] })
}));
vi.mock("../../../places/src/lib/device-accounts", () => accounts);
vi.mock("../../../places/src/lib/drivers/lg-speaker", () => ({ LG_SPEAKER: "lg-speaker" }));

import { adoptSpeakers } from "../../../places/src/lib/speaker-adopt";

const thinq = { id: "thinq", connection: "lg-thinq", status: "ok" };
const views = (...list: object[]) => list as Parameters<typeof adoptSpeakers>[1];
const unit = (end: number) => ({
    name: "LG speaker",
    model: "",
    mac: `02:00:00:00:00:0${end}`,
    address: `10.99.0.${end}`
});

beforeEach(() => {
    accounts.discoverUnits.mockReset().mockResolvedValue([unit(1), unit(2), unit(3)]);
    accounts.connectAccount.mockReset().mockImplementation(async (_app, input) => ({
        id: input.fields.host
    }));
    accounts.rememberSpeakers.mockReset();
    accounts.speakersAddedOf.mockReset().mockReturnValue(["02:00:00:00:00:02"]);
    accounts.accountWithCredentials.mockReset().mockImplementation(async (_app, id) => ({
        credentials: id === "held" ? { host: "10.99.0.3" } : {}
    }));
});

describe("adding LG speakers", () => {
    it("adds the ones neither connected nor added before, by MAC", async () => {
        const added = await adoptSpeakers(
            "one",
            views(thinq, { id: "held", connection: "lg-speaker", status: "ok" })
        );
        expect(added).toEqual(["02:00:00:00:00:01"]);
        expect(accounts.connectAccount).toHaveBeenCalledTimes(1);
        expect(accounts.rememberSpeakers).toHaveBeenCalledWith("one", "thinq", [
            "02:00:00:00:00:01"
        ]);
    });

    it("looks for nothing without a working LG ThinQ connection", async () => {
        expect(await adoptSpeakers("two", views({ ...thinq, status: "unauthorized" }))).toEqual([]);
        expect(accounts.discoverUnits).not.toHaveBeenCalled();
    });
});
