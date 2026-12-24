import { describe, expect, it } from "vitest";
import { storedVisitIp } from "../src/analytics-ip.js";

describe("stored visit address", () => {
    it("keeps the network, not the machine, by default", () => {
        expect(storedVisitIp("203.0.113.77", false)).toBe("203.0.113.0/24");
        expect(storedVisitIp("::ffff:203.0.113.77", false)).toBe("203.0.113.0/24");
        expect(storedVisitIp("2001:db8:abcd:12::1", false)).toBe("2001:db8:abcd::/48");
    });

    it("keeps the whole address only when the site opts in", () => {
        expect(storedVisitIp("203.0.113.77", true)).toBe("203.0.113.77");
        expect(storedVisitIp(" 2001:db8::1 ", true)).toBe("2001:db8::1");
    });

    it("stores nothing for an empty or placeholder address", () => {
        expect(storedVisitIp("", false)).toBeNull();
        expect(storedVisitIp("-", true)).toBeNull();
    });
});
