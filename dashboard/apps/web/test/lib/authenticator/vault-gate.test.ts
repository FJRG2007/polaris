/**
 * The vault must never hold the factor that unlocks it: when the account already
 * has a vault on this instance the option is blocked, otherwise it offers the link.
 */

import { describe, expect, it } from "vitest";
import { vaultOption } from "@/lib/authenticator/vault-gate";

describe("vaultOption", () => {
    it("blocks the vault of the same account on this instance", () => {
        expect(vaultOption(true)).toBe("blocked");
    });

    it("offers the setup link when there is no vault here", () => {
        expect(vaultOption(false)).toBe("copy-link");
    });
});
