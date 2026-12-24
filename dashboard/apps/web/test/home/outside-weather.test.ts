/**
 * The weather a connected TV shows: the one outside the account's own home, or a
 * visitor's lent place, and never a word of where that is.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const places = vi.fn();
const weatherAt = vi.fn();
let lives = true;
let lent: string[] = [];
let installed = true;

vi.mock("@polaris/db", () => ({ prisma: { place: { findMany: places } } }));
vi.mock("@polaris/app-host", () => ({ host: { session: { sessionCan: async () => lives } } }));
vi.mock("../../../places/src/lib/access", () => ({
    homeInstall: async () => (installed ? { id: "install" } : null)
}));
vi.mock("../../../places/src/lib/sharing", () => ({ lentPlaces: async () => lent }));
vi.mock("../../../places/src/lib/panel-weather", () => ({ weatherAt }));

const { outsideWeather } = await import("../../../places/src/lib/outside-weather");
const user = { id: "u1" } as never;
const office = { name: "Office", kind: "office", latitude: 10, longitude: 20 };
const house = { name: "Home", kind: "house", latitude: 30, longitude: 40 };

beforeEach(() => {
    lives = true;
    lent = [];
    installed = true;
    places.mockReset().mockResolvedValue([office, house]);
    weatherAt.mockReset().mockResolvedValue({ temperature: 2.4, code: 71, high: 5, low: -1 });
});

describe("the weather outside", () => {
    it("is the house's before any other place's, with no coordinate in it", async () => {
        expect(await outsideWeather(user)).toEqual({
            place: "Home",
            group: "snow",
            temperature: 2.4,
            high: 5,
            low: -1
        });
        expect(weatherAt).toHaveBeenCalledWith(30, 40);
        expect(places.mock.calls[0]![0].where).toMatchObject({
            installedAppId: "install",
            orgId: null
        });
    });

    it("is a visitor's lent place, and nothing for somebody lent none", async () => {
        lives = false;
        expect(await outsideWeather(user)).toBeNull();
        expect(places).not.toHaveBeenCalled();
        lent = ["p9"];
        await outsideWeather(user);
        expect(places.mock.calls[0]![0].where).toMatchObject({ id: { in: ["p9"] } });
    });

    it("is nothing without Places, a location, an answer or a sky it can draw", async () => {
        weatherAt.mockResolvedValueOnce({ temperature: 2, code: 42, high: null, low: null });
        expect(await outsideWeather(user)).toBeNull();
        weatherAt.mockResolvedValueOnce(null);
        expect(await outsideWeather(user)).toBeNull();
        places.mockResolvedValueOnce([]);
        expect(await outsideWeather(user)).toBeNull();
        installed = false;
        expect(await outsideWeather(user)).toBeNull();
    });
});
