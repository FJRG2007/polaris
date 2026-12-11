/**
 * A downloaded update restarts the app on its own only while nobody has looked
 * at it for a while and nothing on it would be lost.
 */

import { describe, expect, it } from "vitest";
import { IDLE_APPLY_MS, safeToApply, type IdleApplyState } from "../../src/main/idle-apply";

const idle: IdleApplyState = {
    now: IDLE_APPLY_MS + 1,
    lastActiveAt: 0,
    ready: true,
    call: false,
    sharing: false,
    remoteDesktop: false,
    pushing: false,
    pageBusy: false
};

describe("applying an update while away", () => {
    it("applies once nothing has been on screen for the idle time", () => {
        expect(safeToApply(idle)).toBe(true);
    });

    it("waits while a window was in use recently", () => {
        expect(safeToApply({ ...idle, lastActiveAt: idle.now - IDLE_APPLY_MS + 1 })).toBe(false);
    });

    it("waits while no update is ready", () => {
        expect(safeToApply({ ...idle, ready: false })).toBe(false);
    });

    it.each(["call", "sharing", "remoteDesktop", "pushing", "pageBusy"] as const)("waits while %s is in progress", (busy) => {
        expect(safeToApply({ ...idle, [busy]: true })).toBe(false);
    });
});
