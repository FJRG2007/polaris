/**
 * The secret is what somebody types when the QR code cannot be scanned.
 */

import { describe, expect, it } from "vitest";
import { groupSecret, secretFromUri } from "@/lib/authenticator/totp-uri";

describe("secretFromUri", () => {
    it("reads the secret out of an otpauth link", () => {
        expect(secretFromUri("otpauth://totp/Polaris:ana?secret=JBSWY3DPEHPK3PXP&issuer=Polaris")).toBe(
            "JBSWY3DPEHPK3PXP"
        );
    });

    it("answers empty for a link with no secret or no link", () => {
        expect(secretFromUri("otpauth://totp/x")).toBe("");
        expect(secretFromUri("")).toBe("");
        expect(secretFromUri("not a url")).toBe("");
    });
});

describe("groupSecret", () => {
    it("groups by four", () => {
        expect(groupSecret("JBSWY3DPEHPK3PXP")).toBe("JBSW Y3DP EHPK 3PXP");
    });

    it("keeps a short or empty secret intact", () => {
        expect(groupSecret("ABC")).toBe("ABC");
        expect(groupSecret("")).toBe("");
    });
});
