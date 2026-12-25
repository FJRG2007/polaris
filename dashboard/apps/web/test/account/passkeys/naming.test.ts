/**
 * The name a passkey gets when nobody typed one: the provider from its AAGUID,
 * the browser and system from what the request claimed, numbered when taken.
 */

import { describe, expect, it, vi } from "vitest";
import { numberedPasskeyName, passkeyNameKey, PASSKEY_NAME_MAX } from "@polaris/core";

const db = vi.hoisted(() => ({ findMany: vi.fn(), updateMany: vi.fn() }));
vi.mock("@polaris/db", () => ({ prisma: { passkey: db } }));
vi.mock("@/lib/i18n/request", async () => {
    const { webCatalogs } = await import("../../../messages");
    const messages = webCatalogs.pick("en-US", webCatalogs.namespaces);
    return {
        getTranslations: async () => (key: string) =>
            key === "passkeys.fallbackName"
                ? messages.accountSecurity.passkeys.fallbackName
                : "Chrome on Windows"
    };
});

const { namePasskey, derivedPasskeyName, passkeyProviderName, backfillPasskeyNames } = await import(
    "@/lib/passkey-naming"
);

const WINDOWS_HELLO = "08987058-cadc-4b81-b6e1-30de50dcbe96";
const CHROME =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
const origin = { aaguid: null, userAgent: CHROME, userAgentBrands: null, userAgentPlatform: null };

describe("naming a passkey", () => {
    it("reads the provider from the AAGUID, however it is cased", () => {
        expect(passkeyProviderName(WINDOWS_HELLO.toUpperCase())).toBe("Windows Hello");
        expect(passkeyProviderName("00000000-0000-0000-0000-000000000000")).toBeNull();
        expect(passkeyProviderName(null)).toBeNull();
    });

    it("puts the provider before the device, or says the device alone", async () => {
        expect(await namePasskey({ ...origin, aaguid: WINDOWS_HELLO })).toBe(
            "Windows Hello - Chrome on Windows"
        );
        expect(await namePasskey(origin)).toBe("Chrome on Windows");
    });

    it("keeps within the limit and always says something", () => {
        expect(derivedPasskeyName(null, null, "Passkey")).toBe("Passkey");
        const long = "x".repeat(PASSKEY_NAME_MAX - 2);
        expect(derivedPasskeyName(long, "Chrome on Windows", "Passkey")).toBe(long);
        expect(derivedPasskeyName(`${long}yyyy`, null, "Passkey")).toHaveLength(PASSKEY_NAME_MAX);
    });

    it("numbers a taken name, within the limit", () => {
        const taken = new Set([passkeyNameKey("chrome on windows"), "chrome on windows (2)"]);
        expect(numberedPasskeyName("Chrome on Windows", taken)).toBe("Chrome on Windows (3)");
        const long = "x".repeat(PASSKEY_NAME_MAX);
        const numbered = numberedPasskeyName(long, new Set([long]));
        expect(numbered).toHaveLength(PASSKEY_NAME_MAX);
        expect(numbered.endsWith(" (2)")).toBe(true);
    });

    it("fills in only rows stored without a name", async () => {
        db.findMany
            .mockResolvedValueOnce([{ id: "a", ...origin }, { id: "b", ...origin }])
            .mockResolvedValueOnce([{ name: null }, { name: "Chrome on Windows" }]);
        await backfillPasskeyNames("user");
        expect(db.updateMany.mock.calls.map(([call]) => call.data.name)).toEqual([
            "Chrome on Windows (2)",
            "Chrome on Windows (3)"
        ]);
        expect(db.updateMany.mock.calls[0]?.[0].where.OR).toBeDefined();
    });
});
