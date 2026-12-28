/** The support code card's body, state and button, as both sides read them. */

import { describe, expect, it } from "vitest";
import { isPrivateInvitation } from "@/lib/chat/private-invitation";
import {
    remoteHelpIn,
    remoteHelpMark,
    remoteHelpPath,
    remoteHelpState
} from "@/lib/chat/remote-help-card";

const HANDLE = `11111111-1111-4111-8111-111111111111.${"a".repeat(43)}`;
const NOW = new Date("2026-01-01T12:00:00Z");
const LATER = new Date(NOW.getTime() + 60_000);

describe("the body", () => {
    it("carries no digits unless given them", () => {
        const plain = remoteHelpMark(HANDLE, "Remote help code");
        expect(plain).not.toContain("#");
        expect(remoteHelpIn(plain)).toEqual({ handle: HANDLE, digits: null });
        expect(remoteHelpIn(remoteHelpMark(HANDLE, "x", "123456789"))?.digits).toBe("123456789");
    });

    it("refuses a wrong code and reads nothing else as a card", () => {
        expect(() => remoteHelpMark(HANDLE, "x", "123")).toThrow(RangeError);
        expect(remoteHelpIn(`see [x](polaris-remote-help:${HANDLE})`)).toBeNull();
        expect(remoteHelpIn(`[x](polaris-remote-help:${HANDLE}#12)`)).toBeNull();
    });

    it("is never forwarded", () => {
        expect(isPrivateInvitation(remoteHelpMark(HANDLE, "x"))).toBe(true);
    });
});

describe("the state", () => {
    const code = { expiresAt: LATER, consumedAt: null, revokedAt: null };
    const open = { endedAt: null, helperId: "a", hostUserId: null, code };

    it("waits, connects, is used or expires", () => {
        expect(remoteHelpState(open, NOW)).toBe("waiting");
        expect(remoteHelpState({ ...open, hostUserId: "b" }, NOW)).toBe("connected");
        expect(remoteHelpState({ ...open, hostUserId: "b", endedAt: NOW }, NOW)).toBe("used");
        expect(remoteHelpState({ ...open, endedAt: NOW }, NOW)).toBe("expired");
        expect(remoteHelpState(open, LATER)).toBe("expired");
        expect(remoteHelpState({ ...open, code: null }, NOW)).toBe("expired");
    });
});

describe("the button", () => {
    it("stays on the reader's own address", () => {
        const ref = { handle: HANDLE, digits: "123456789" };
        const helpPage = "/help-screen";
        expect(remoteHelpPath({ issuer: "viewer", helpPage }, ref)).toBe(
            `/h?i=${HANDLE}#123456789`
        );
        expect(remoteHelpPath({ issuer: "host", helpPage }, ref)).toBe("/help-screen#123456789");
        expect(remoteHelpPath({ issuer: "host", helpPage }, { ...ref, digits: null })).toBe(
            "/help-screen"
        );
        expect(remoteHelpPath({ issuer: "host", helpPage: null }, ref)).toBeNull();
    });
});
