import { describe, expect, it } from "vitest";
import { nearShare } from "@/lib/polar/gateway/app-warnings";
import { appRulesSchema } from "@/lib/polar/gateway/app-rules";
import { NO_APP_USAGE } from "@/lib/polar/gateway/app-resolve";
import { openConnections } from "@/lib/polar/gateway/app-open";

const rules = (over: object = {}) =>
    appRulesSchema.parse({
        access: "chosen",
        connections: [{ provider: "openai", dayRequests: 2 }, { provider: "mistral" }],
        ...over
    });
const used = { ...NO_APP_USAGE, day: new Map([["openai", 2]]) };
const serves = () => true;

describe("connection limits off the chat path", () => {
    it("leaves out a connection at its limit", () => {
        const open = openConnections(rules(), used, serves);
        expect(open?.connections.map((entry) => entry.provider)).toEqual(["mistral"]);
    });

    it("stops instead when the app says so", () => {
        expect(openConnections(rules({ atLimit: "stop" }), used, serves)).toBeNull();
    });

    it("refuses when none that could serve has room", () => {
        expect(openConnections(rules(), used, (provider) => provider === "openai")).toBeNull();
    });
});

describe("near a limit", () => {
    it("warns between 80% and the limit only", () => {
        expect(nearShare([[79, 100]])).toBeNull();
        expect(nearShare([[80, 100], [85, 100], [1, null]])).toBe(0.85);
        expect(nearShare([[100, 100]])).toBeNull();
    });
});
