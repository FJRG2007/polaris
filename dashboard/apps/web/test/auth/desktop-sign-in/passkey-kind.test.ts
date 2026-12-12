/** Account > Security tells a physical security key apart from a passkey. */

import { describe, expect, it, vi } from "vitest";

vi.mock("@polaris/db", () => ({ prisma: {} }));
const { passkeyKind } = await import("@/lib/passkey-directory");

describe("a credential's kind", () => {
    it("is a security key when it is reached over USB, NFC or Bluetooth and lives on the key alone", () => {
        expect(passkeyKind("usb", "singleDevice", false)).toBe("security-key");
        expect(passkeyKind("nfc,usb", "singleDevice", false)).toBe("security-key");
    });

    it("is a passkey when the device keeps it or an account syncs it", () => {
        expect(passkeyKind("internal", "singleDevice", false)).toBe("passkey");
        expect(passkeyKind("hybrid,internal", "multiDevice", true)).toBe("passkey");
        expect(passkeyKind("usb", "multiDevice", true)).toBe("passkey");
    });

    it("is a passkey when the authenticator reported nothing", () => {
        expect(passkeyKind(null, "singleDevice", false)).toBe("passkey");
    });
});
