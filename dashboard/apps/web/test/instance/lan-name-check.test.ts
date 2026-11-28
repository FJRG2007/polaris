import { describe, expect, it } from "vitest";
import { lanNameParts } from "@/lib/local-address";

describe("the values the router is told", () => {
    it("reads the address and the domain out of the LAN name", () => {
        expect(lanNameParts("lan-192-168-1-2.example.com")).toEqual({ ip: "192.168.1.2", base: "example.com" });
        expect(lanNameParts("LAN-10-0-0-7.home.example.org")).toEqual({ ip: "10.0.0.7", base: "home.example.org" });
    });

    it("is null for anything that is not a LAN name", () => {
        expect(lanNameParts("polaris.example.com")).toBeNull();
        expect(lanNameParts("lan-192-168-1.example.com")).toBeNull();
        expect(lanNameParts("lan-300-168-1-2.example.com")).toBeNull();
    });
});
