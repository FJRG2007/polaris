import { describe, expect, it } from "vitest";
import {
    desiredRules,
    diffRules,
    portRange,
    ruleKey
} from "@polaris-app/cloud-servers/src/lib/firewall-rules";

describe("desiredRules", () => {
    it("always keeps SSH open, even with nothing allowed", () => {
        expect(desiredRules([])).toEqual([{ protocol: "tcp", from: 22, to: 22 }]);
    });

    it("joins consecutive ports into one range per protocol", () => {
        expect(desiredRules(["tcp:80", "tcp:443", "udp:27015", "udp:27016", "tcp:23"])).toEqual([
            { protocol: "tcp", from: 22, to: 23 },
            { protocol: "tcp", from: 80, to: 80 },
            { protocol: "tcp", from: 443, to: 443 },
            { protocol: "udp", from: 27015, to: 27016 }
        ]);
    });

    it("drops malformed words and ports outside 1..65535", () => {
        expect(
            desiredRules(["tcp:0", "udp:65536", "icmp:1", "tcp:abc", "80", " TCP:8080 "])
        ).toEqual([
            { protocol: "tcp", from: 22, to: 22 },
            { protocol: "tcp", from: 8080, to: 8080 }
        ]);
    });

    it("ignores duplicates", () => {
        expect(desiredRules(["udp:53", "udp:53", "tcp:22"])).toEqual([
            { protocol: "tcp", from: 22, to: 22 },
            { protocol: "udp", from: 53, to: 53 }
        ]);
    });
});

describe("diffRules", () => {
    const ssh = { protocol: "tcp", from: 22, to: 22 } as const;
    const web = { protocol: "tcp", from: 443, to: 443 } as const;
    const game = { protocol: "udp", from: 27015, to: 27016 } as const;

    it("adds what is missing and removes what is no longer wanted", () => {
        expect(diffRules([ssh, web], [ssh, game])).toEqual({ toAdd: [web], toRemove: [game] });
    });

    it("is a no-op once the rules match, so a retry changes nothing", () => {
        expect(diffRules([ssh, game], [game, ssh])).toEqual({ toAdd: [], toRemove: [] });
    });

    it("never lists the same rule twice", () => {
        expect(diffRules([web, web], [game, game])).toEqual({ toAdd: [web], toRemove: [game] });
    });

    it("treats a changed range as a different rule", () => {
        const wider = { protocol: "udp", from: 27015, to: 27017 } as const;
        expect(diffRules([wider], [game])).toEqual({ toAdd: [wider], toRemove: [game] });
    });
});

describe("portRange and ruleKey", () => {
    it("writes a single port bare and a range with a dash", () => {
        expect(portRange({ protocol: "tcp", from: 22, to: 22 })).toBe("22");
        expect(portRange({ protocol: "udp", from: 8000, to: 8010 })).toBe("8000-8010");
        expect(ruleKey({ protocol: "udp", from: 8000, to: 8010 })).toBe("udp:8000-8010");
    });
});
