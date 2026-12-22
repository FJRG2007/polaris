/** Joining the desktop app's search with what the server knows. */

import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchNetworkTvs, mergeTvs, networkLabel, NO_NETWORK_TVS } from "@/lib/tv/network-tvs";

const server = {
    tvs: [{ host: "192.168.40.7", port: 6466, name: "Living room", network: "IoT" }],
    networks: [{ cidr: "192.168.40.0/24", name: "IoT" }]
};

afterEach(() => vi.unstubAllGlobals());

describe("networkLabel", () => {
    it("names the network, else its range, else the /24", () => {
        expect(networkLabel("192.168.40.9", server.networks)).toBe("IoT");
        expect(networkLabel("10.0.1.9", [{ cidr: "10.0.0.0/22", name: null }])).toBe("10.0.0.0/22");
        expect(networkLabel("192.168.1.9", server.networks)).toBe("192.168.1.0/24");
    });
});

describe("mergeTvs", () => {
    it("adds the server's TVs, one per address, in address order", () => {
        expect(mergeTvs(["192.168.1.20", "192.168.40.7"], { "192.168.40.7": "TCL" }, server)).toEqual([
            { host: "192.168.1.20", name: null, network: "192.168.1.0/24" },
            { host: "192.168.40.7", name: "TCL", network: "IoT" }
        ]);
        expect(mergeTvs([], {}, server)).toEqual([{ host: "192.168.40.7", name: "Living room", network: "IoT" }]);
    });

    it("keeps the local search alone when the server knows nothing", () => {
        expect(mergeTvs(["192.168.1.20"], {}, NO_NETWORK_TVS)).toHaveLength(1);
    });
});

describe("fetchNetworkTvs", () => {
    it("is empty for a server without the route, a bad answer or no connection", async () => {
        for (const answer of [
            async () => new Response(null, { status: 404 }),
            async () => Response.json({ tvs: "no" }),
            async () => Promise.reject(new Error("offline"))
        ]) {
            vi.stubGlobal("fetch", answer);
            expect(await fetchNetworkTvs()).toEqual(NO_NETWORK_TVS);
        }
        vi.stubGlobal("fetch", async () => Response.json(server));
        expect(await fetchNetworkTvs()).toEqual(server);
    });
});
