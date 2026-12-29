/**
 * What a registered credential is stored as: a typed name is checked, and one
 * that arrives without is named by the app and numbered when taken.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const passkey = { findMany: vi.fn() };

vi.mock("@polaris/db", () => ({ prisma: { passkey } }));

const { nameNewPasskey } = await import("../../src/auth.js");

const ORIGIN = { aaguid: null, userAgent: null, userAgentBrands: null, userAgentPlatform: null };
const namePasskey = vi.fn(async () => "Chrome on Windows");

beforeEach(() => {
    vi.clearAllMocks();
    passkey.findMany.mockResolvedValue([{ name: "chrome on  windows" }]);
});

describe("naming a registered passkey", () => {
    it("names one that arrives without a name, numbered past a taken one", async () => {
        expect(await nameNewPasskey("user-1", undefined, ORIGIN, namePasskey)).toEqual({
            name: "Chrome on Windows (2)"
        });
    });

    it("leaves a free typed name alone and refuses a repeated one", async () => {
        expect(await nameNewPasskey("user-1", "Laptop", ORIGIN, namePasskey)).toBeUndefined();
        await expect(
            nameNewPasskey("user-1", "Chrome on Windows", ORIGIN, namePasskey)
        ).rejects.toThrow("already called that");
        expect(namePasskey).not.toHaveBeenCalled();
    });

    it("keeps a name required where the app names none", async () => {
        await expect(nameNewPasskey("user-1", undefined, ORIGIN, undefined)).rejects.toThrow(
            "Name this passkey"
        );
    });
});
