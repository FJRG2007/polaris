/** The address a copied help link is built on, and the code a card brings. */

import { describe, expect, it, vi } from "vitest";
import {
    SUPPORT_CODE_DIGITS,
    formatSupportCode,
    parseSupportCode
} from "@polaris/core/support-protocol";
import { helpJoinDigits, shareOrigin } from "../../../remote-desktops/src/screens/support-links";

const PUBLIC = "https://polaris.example";
const LOCAL = "https://10.0.0.5";

describe("the code format", () => {
    it("is nine digits read in threes", () => {
        expect(SUPPORT_CODE_DIGITS).toBe(9);
        expect(formatSupportCode(parseSupportCode("123456789")!)).toBe("123 456 789");
        expect(helpJoinDigits("#123456789")).toEqual({ rendezvous: "1234", secret: "56789" });
        expect(helpJoinDigits("#12345")).toBeNull();
    });
});

describe("shareOrigin", () => {
    it("keeps the public address while it answers, asking once", async () => {
        const probe = vi.fn(async () => undefined);
        expect(await shareOrigin(PUBLIC, LOCAL, probe)).toBe(PUBLIC);
        expect(probe).toHaveBeenCalledTimes(1);
    });

    it("takes the address this tab is on when the public one does not answer", async () => {
        const probe = vi.fn(async () => Promise.reject(new TypeError("offline")));
        expect(await shareOrigin(PUBLIC, LOCAL, probe)).toBe(LOCAL);
        expect(probe).toHaveBeenCalledTimes(1);
    });

    it("asks nothing on the public address or over http", async () => {
        const probe = vi.fn(async () => undefined);
        expect(await shareOrigin(PUBLIC, PUBLIC, probe)).toBe(PUBLIC);
        expect(await shareOrigin(PUBLIC, "http://10.0.0.5", probe)).toBe(PUBLIC);
        expect(probe).not.toHaveBeenCalled();
    });
});
