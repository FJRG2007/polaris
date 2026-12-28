/**
 * The weather a connected TV shows: the one outside the account's own home, or a
 * visitor's lent place, and never a word of where that is.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const places = vi.fn();
const weatherAt = vi.fn();
const networkPublicIp = vi.fn();
const locate = vi.fn();
const searchPlaces = vi.fn();
let lives = true;
let lent: string[] = [];
let installed = true;

vi.mock("@polaris/db", () => ({ prisma: { place: { findMany: places } } }));
vi.mock("@polaris/app-host", () => ({
    host: {
        // Nobody here is under an access limit.
        resourceScopes: { scopeFor: async () => null },
        session: { sessionCan: async () => lives },
        networkService: { networkPublicIp },
        geoip: { locate }
    }
}));
vi.mock("../../../places/src/lib/geocoding", () => ({ searchPlaces }));
vi.mock("../../../places/src/lib/access", () => ({
    homeInstall: async () => (installed ? { id: "install" } : null)
}));
vi.mock("../../../places/src/lib/sharing", () => ({ lentPlaces: async () => lent }));
vi.mock("../../../places/src/lib/panel-weather", () => ({ weatherAt }));

const { outsideWeather } = await import("../../../places/src/lib/outside-weather");
const { forgetServerSpot } = await import("../../../places/src/lib/server-spot");
const user = { id: "u1" } as never;
const office = { name: "Office", kind: "office", latitude: 10, longitude: 20 };
const house = { name: "Home", kind: "house", latitude: 30, longitude: 40 };

const town = {
    city: "Springfield",
    region: "North",
    countryCode: "US",
    latitude: null,
    longitude: null
};

beforeEach(() => {
    lives = true;
    lent = [];
    installed = true;
    places.mockReset().mockResolvedValue([office, house]);
    weatherAt.mockReset().mockResolvedValue({ temperature: 2.4, code: 71, high: 5, low: -1 });
    forgetServerSpot();
    networkPublicIp.mockReset().mockResolvedValue(null);
    locate.mockReset().mockResolvedValue(town);
    searchPlaces.mockReset().mockResolvedValue([]);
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

    it("is where the server is when no place has a location, looked up once", async () => {
        places.mockResolvedValue([]);
        networkPublicIp.mockResolvedValue("203.0.113.7");
        searchPlaces.mockResolvedValue([
            { countryCode: "CA", detail: "North", latitude: 1, longitude: 2 },
            { countryCode: "US", detail: "South, United States", latitude: 3, longitude: 4 },
            { countryCode: "US", detail: "North, United States", latitude: 5, longitude: 6 }
        ]);
        expect(await outsideWeather(user)).toMatchObject({ place: "Springfield", group: "snow" });
        await outsideWeather(user);
        expect(weatherAt).toHaveBeenCalledWith(5, 6);
        expect(locate).toHaveBeenCalledTimes(1);
    });

    it("takes the location answer's own coordinates, with no name when it has none", async () => {
        places.mockResolvedValue([]);
        networkPublicIp.mockResolvedValue("203.0.113.7");
        locate.mockResolvedValue({ ...town, city: null, latitude: 7, longitude: 8 });
        expect(await outsideWeather(user)).toMatchObject({ place: "" });
        expect(weatherAt).toHaveBeenCalledWith(7, 8);
        expect(searchPlaces).not.toHaveBeenCalled();
    });

    it("is nothing when the server cannot be located, and never a visitor's", async () => {
        places.mockResolvedValue([]);
        networkPublicIp.mockResolvedValue("203.0.113.7");
        locate.mockRejectedValueOnce(new Error("down"));
        const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
        expect(await outsideWeather(user)).toBeNull();
        quiet.mockRestore();
        lives = false;
        lent = ["p9"];
        networkPublicIp.mockClear();
        expect(await outsideWeather(user)).toBeNull();
        expect(networkPublicIp).not.toHaveBeenCalled();
    });
});
