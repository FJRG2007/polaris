/** The security-key screen says what a failed prompt means, from the browser's own reason. */

import { describe, expect, it } from "vitest";
import { keyProblem } from "@/app/oauth/security-key/key-problem";

const PUBLISHED = "polaris.example.test";
const LAN = "polaris.local";

describe("a failed passkey prompt", () => {
    it("names the published address when this one is not where the passkey was made", () => {
        expect(keyProblem("SecurityError", LAN, PUBLISHED)).toEqual({
            key: "securityKey.wrongAddress",
            values: { here: LAN, published: PUBLISHED }
        });
    });

    it("says the address cannot hold passkeys when it is already the published one", () => {
        expect(keyProblem("SecurityError", PUBLISHED, PUBLISHED)).toEqual({
            key: "securityKey.notThisAddress",
            values: { here: PUBLISHED }
        });
    });

    it("points to the browser when no key answered on another address", () => {
        expect(keyProblem("NotAllowedError", LAN, PUBLISHED)).toEqual({
            key: "securityKey.notAllowedElsewhere",
            values: { published: PUBLISHED }
        });
        expect(keyProblem("NotAllowedError", PUBLISHED, PUBLISHED)).toEqual({
            key: "securityKey.notAllowed"
        });
    });

    it("says the key is not this account's", () => {
        expect(keyProblem("InvalidStateError", PUBLISHED, null)).toEqual({
            key: "securityKey.notRegistered"
        });
    });

    it("falls back to the general sentence for anything else", () => {
        expect(keyProblem(undefined, PUBLISHED, PUBLISHED)).toEqual({
            key: "securityKey.notCompleted"
        });
        expect(keyProblem("AbortError", LAN, PUBLISHED)).toEqual({
            key: "securityKey.notCompleted"
        });
    });
});
