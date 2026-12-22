/** GET /api/account/tv/network: who is answered, and with what. */

import { networkTvsSchema } from "@/lib/tv/network-tvs";
import { GET } from "@/app/api/account/tv/network/route";
import { beforeEach, describe, expect, it, vi } from "vitest";

const apiUser = vi.fn();
const appTvs = vi.fn();
const discoverUnits = vi.fn();

vi.mock("@/lib/api-session", () => ({ apiUser: () => apiUser() }));
vi.mock("@/lib/app-extensions/registry", () => ({ appTvs: (viewer: unknown) => appTvs(viewer) }));
vi.mock("@/lib/cast/discovery", () => ({ discoverUnits: () => discoverUnits() }));
vi.mock("@/lib/cast/android-tv", () => ({ REMOTE_PORT: 6466 }));
vi.mock("@/lib/router/equipment/leg-service", () => ({
    legNetworks: async () => [{ network: "198.51.100.0/24", address: "198.51.100.2", vlan: 40, name: "IoT" }]
}));

const ask = (query = "") => GET(new Request(`http://polaris.test/api/account/tv/network${query}`));

beforeEach(() => {
    vi.clearAllMocks();
    apiUser.mockResolvedValue({ id: "u1" });
    discoverUnits.mockResolvedValue([
        { address: "198.51.100.8", name: "Bedroom", protocols: ["androidtv", "cast"] },
        { address: "203.0.113.9", name: "Speaker", protocols: ["cast"] }
    ]);
    appTvs.mockResolvedValue({ tvs: [{ name: "Living room", address: "198.51.100.7" }], network: true });
});

describe("GET /api/account/tv/network", () => {
    it("refuses a signed-out caller before looking anything up", async () => {
        apiUser.mockResolvedValue(new Response(null, { status: 401 }));
        expect((await ask()).status).toBe(401);
        expect(appTvs).not.toHaveBeenCalled();
    });

    it("refuses an unknown parameter", async () => {
        expect((await ask("?host=172.16.0.1")).status).toBe(400);
    });

    it("answers Places TVs and Android TVs the server can see, with their network", async () => {
        const body = networkTvsSchema.parse(await (await ask()).json());
        expect(body.tvs).toEqual([
            { host: "198.51.100.8", port: 6466, name: "Bedroom", network: "IoT" },
            { host: "198.51.100.7", port: null, name: "Living room", network: "IoT" }
        ]);
        expect(body.networks).toEqual([{ cidr: "198.51.100.0/24", name: "IoT" }]);
    });

    it("searches no network for somebody who does not manage Places", async () => {
        appTvs.mockResolvedValue({ tvs: [{ name: "Lent", address: "198.51.100.7" }], network: false });
        const body = networkTvsSchema.parse(await (await ask()).json());
        expect(discoverUnits).not.toHaveBeenCalled();
        expect(body.tvs.map((tv) => tv.name)).toEqual(["Lent"]);
        expect(body.networks).toEqual([]);
    });

    it("answers nothing to somebody who reaches no TV", async () => {
        appTvs.mockResolvedValue({ tvs: [], network: false });
        expect(await (await ask()).json()).toEqual({ tvs: [], networks: [] });
    });
});
