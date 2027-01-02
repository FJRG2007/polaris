import { describe, expect, it } from "vitest";
import { isLocalNetworkHost } from "../src/index.js";

describe("a machine inside a local network", () => {
    it.each(["192.168.1.20", "10.0.0.5", "100.64.0.9", "fd00::1", "[fe80::1]", "nas", "NAS.local", "files.home.arpa."])(
        "%s is one",
        (host) => expect(isLocalNetworkHost(host)).toBe(true)
    );

    it.each(["203.0.114.10", "2606:4700::1111", "files.example.com"])("%s is not", (host) =>
        expect(isLocalNetworkHost(host)).toBe(false)
    );
});
