import { describe, expect, it } from "vitest";
import { GUARD_ANSWER_HEADER, isGatewayFailure } from "../src/instance-fallback";

describe("isGatewayFailure", () => {
    it("takes a gateway status for an outage", () => {
        for (const status of [502, 503, 504, 520, 530]) expect(isGatewayFailure(status)).toBe(true);
        for (const status of [200, 401, 403, 404, 500]) expect(isGatewayFailure(status)).toBe(false);
    });

    it("never takes a page the edge guard wrote for an outage (BUG-0402)", () => {
        expect(GUARD_ANSWER_HEADER).toBe("x-polaris-guard-answer");
        expect(isGatewayFailure(503, "challenge")).toBe(false);
        expect(isGatewayFailure(503, "signin-unavailable")).toBe(false);
        expect(isGatewayFailure(503, null)).toBe(true);
    });
});
