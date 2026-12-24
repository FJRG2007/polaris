import { describe, expect, it } from "vitest";
import { insertOutcome } from "@/app/(app)/account/terminals/insert-outcome";

describe("insertOutcome", () => {
    it("tells a terminal that refuses control apart from one that could not be reached", () => {
        const refused = { response: { status: "error", error: { code: "local_control_disabled" } } };
        expect(insertOutcome({ envelope: refused })).toBe("controlOff");
        expect(insertOutcome({ code: "offline" })).toBe("offline");
        expect(insertOutcome({ envelope: { response: { status: "error", error: { code: "invalid_params" } } } })).toBe("failed");
        expect(insertOutcome({ envelope: { response: { status: "ok" } } })).toBe("inserted");
    });
});
