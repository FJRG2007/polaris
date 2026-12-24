import { describe, expect, it } from "vitest";
import { callClock } from "@/app/(app)/chat/call-clock";

describe("callClock", () => {
    it("reads minutes and seconds under an hour", () => {
        expect(callClock(0)).toBe("0:00");
        expect(callClock(247.9)).toBe("4:07");
    });

    it("adds the hours once there are some", () => {
        expect(callClock(3729)).toBe("1:02:09");
    });

    it("never runs backwards on a clock ahead of the server", () => {
        expect(callClock(-5)).toBe("0:00");
    });
});
