import { describe, expect, it } from "vitest";
import {
    DEVICE_NAME_MAX,
    detectedDeviceName,
    deviceNameSchema,
    normalizeDeviceName
} from "@/lib/device-sessions/device-name";

describe("device names", () => {
    it("reads a typed name the same way on both sides", () => {
        expect(normalizeDeviceName("  Work\u0000  laptop\u200b ")).toBe("Work laptop");
        expect(deviceNameSchema.parse("   ")).toBe("");
        expect(deviceNameSchema.safeParse("x".repeat(DEVICE_NAME_MAX + 1)).success).toBe(false);
    });

    it("names what Polaris detected: the computer, else its system and browsers", () => {
        expect(
            detectedDeviceName({ label: "DESKTOP-1", os: "Windows", browsers: ["chrome"] })
        ).toBe("DESKTOP-1");
        expect(
            detectedDeviceName({ label: null, os: "Windows", browsers: ["chrome", "edge"] })
        ).toBe("Windows - Chrome - Edge");
        expect(detectedDeviceName({ label: null, os: null, browsers: [] })).toBeNull();
    });
});
