/**
 * Disconnect ends the session on the screen at once. A client that froze never
 * reports its own end, and the screen used to wait for it forever.
 */

import { describe, expect, it, vi } from "vitest";
import { endingOnce } from "@polaris-app/remote-desktops/src/screens/engines";

describe("a remote desktop session's end", () => {
    it("is told to the screen once, however many times the client reports it", () => {
        const ended = vi.fn();
        const events = endingOnce({ connected: vi.fn(), ended });
        events.ended(null);
        events.ended("lost", "socket closed");
        expect(ended).toHaveBeenCalledTimes(1);
        expect(ended).toHaveBeenCalledWith(null);
    });

    it("still passes the connection through", () => {
        const connected = vi.fn();
        endingOnce({ connected, ended: vi.fn() }).connected();
        expect(connected).toHaveBeenCalledTimes(1);
    });
});
