/**
 * The marks that tie a session to the physical browser and computer it lives in:
 * a keyed HMAC of the browser's cookie and of the desktop's raw id, the same on
 * every account (that is what links them) and never the value itself.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const SECRET = "fixture-auth-secret-0123456789abcdef";
let cookie: string | undefined;
let proto = "https";

vi.mock("@polaris/db", () => ({ prisma: {} }));
vi.mock("@polaris/config", () => ({
    loadEnv: () => ({ POLARIS_AUTH_SECRET: SECRET, POLARIS_SECURE_COOKIES: false })
}));
vi.mock("next/headers", () => ({
    headers: async () =>
        new Headers({ "x-forwarded-proto": proto, ...(cookie === undefined ? {} : { cookie }) })
}));

const { changedMarks, deviceMark, deviceKeyFor, requestDeviceMarks } =
    await import("@/lib/device-sessions/device-key");

const MARK = "A".repeat(43);
const DEVICE = "d".repeat(64);

beforeEach(() => {
    cookie = undefined;
    proto = "https";
});

describe("deviceMark", () => {
    it("is keyed, labelled by kind, and never the value", () => {
        const browser = deviceMark("browser", MARK);
        expect(browser).toMatch(/^[a-f0-9]{64}$/);
        expect(browser).not.toContain(MARK);
        expect(deviceMark("machine", MARK)).not.toBe(browser);
        expect(deviceMark("browser", "B".repeat(43))).not.toBe(browser);
    });

    it("is the same across accounts, unlike the per-account device key", () => {
        expect(deviceKeyFor("user-a", DEVICE)).not.toBe(deviceKeyFor("user-b", DEVICE));
        expect(deviceMark("machine", DEVICE)).toBe(deviceMark("machine", DEVICE));
    });
});

describe("requestDeviceMarks", () => {
    it("reads the browser's cookie and the desktop's id", async () => {
        cookie = `__Host-polaris.browser_mark=${MARK}`;
        expect(await requestDeviceMarks(DEVICE)).toEqual({
            browserMark: deviceMark("browser", MARK),
            machineMark: deviceMark("machine", DEVICE)
        });
    });

    it("carries nothing for a missing or forged cookie and no device", async () => {
        expect(await requestDeviceMarks(null)).toEqual({ browserMark: null, machineMark: null });
        cookie = "__Host-polaris.browser_mark=forged";
        expect(await requestDeviceMarks(null)).toEqual({ browserMark: null, machineMark: null });
    });

    it("over HTTPS believes only the __Host- name, which a sibling host cannot set", async () => {
        cookie = `polaris.browser_mark=${MARK}`;
        expect((await requestDeviceMarks(null)).browserMark).toBeNull();
        cookie = `polaris.browser_mark=${"B".repeat(43)}; __Host-polaris.browser_mark=${MARK}`;
        expect((await requestDeviceMarks(null)).browserMark).toBe(deviceMark("browser", MARK));
    });

    it("over plain HTTP reads the bare name, the only one there is", async () => {
        proto = "http";
        cookie = `polaris.browser_mark=${MARK}`;
        expect((await requestDeviceMarks(null)).browserMark).toBe(deviceMark("browser", MARK));
    });
});

describe("changedMarks", () => {
    it("records what is presented and differs, and keeps what is not presented", () => {
        expect(
            changedMarks(
                { browserMark: null, machineMark: null },
                { browserMark: "b", machineMark: null }
            )
        ).toEqual({
            browserMark: "b"
        });
        expect(
            changedMarks(
                { browserMark: "b", machineMark: "m" },
                { browserMark: "b", machineMark: null }
            )
        ).toBeNull();
        expect(
            changedMarks(
                { browserMark: "b", machineMark: null },
                { browserMark: "c", machineMark: "m" }
            )
        ).toEqual({
            browserMark: "c",
            machineMark: "m"
        });
    });
});
