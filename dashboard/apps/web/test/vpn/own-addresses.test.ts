/**
 * What a Tor node is told about this Polaris: the public resolvers' answer for its
 * public names, kept through a resolver's bad minute rather than dropped.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({
    hosts: ["polaris.example.com", "share.example.com"],
    answers: new Map<string, string[] | { code: string }>()
}));

vi.mock("@/lib/domain-edge", () => ({ dashboardHosts: async () => world.hosts }));
vi.mock("@/lib/dns/public-resolver", () => ({
    publicResolver: () => ({
        resolve4: async (host: string) => {
            const answer = world.answers.get(host);
            if (!answer) throw Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" });
            if (!Array.isArray(answer)) throw Object.assign(new Error(answer.code), answer);
            return answer;
        }
    })
}));

const { polarisAddresses, forgetPolarisAddresses } = await import("@/lib/vpn/own-addresses");
const NOW = Date.UTC(2026, 11, 4);

beforeEach(() => {
    forgetPolarisAddresses();
    world.hosts = ["polaris.example.com", "share.example.com"];
    world.answers.clear();
});

describe("polarisAddresses", () => {
    it("is every public name's IPv4 addresses, once each", async () => {
        world.answers.set("polaris.example.com", ["203.0.113.10", "198.51.100.20"]);
        world.answers.set("share.example.com", ["203.0.113.10"]);
        expect(await polarisAddresses(NOW)).toEqual({
            hosts: ["polaris.example.com", "share.example.com"],
            addresses: ["198.51.100.20", "203.0.113.10"]
        });
    });

    it("counts a name with no record as none", async () => {
        world.answers.set("polaris.example.com", ["203.0.113.10"]);
        expect((await polarisAddresses(NOW)).addresses).toEqual(["203.0.113.10"]);
    });

    it("keeps the last answer when the resolvers fail", async () => {
        world.answers.set("polaris.example.com", ["203.0.113.10"]);
        await polarisAddresses(NOW);
        world.answers.set("polaris.example.com", { code: "ETIMEOUT" });
        expect((await polarisAddresses(NOW + 10 * 60_000)).addresses).toEqual(["203.0.113.10"]);
    });

    it("is none when nothing was ever known and the resolvers fail", async () => {
        world.answers.set("polaris.example.com", { code: "ESERVFAIL" });
        expect((await polarisAddresses(NOW)).addresses).toEqual([]);
    });
});
