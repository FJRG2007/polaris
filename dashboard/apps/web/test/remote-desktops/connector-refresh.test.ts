/**
 * Remote desktops: a tailnet path's row turns Connected within seconds of the
 * sign-in. It used to be read every 5 s, stop for good after one failed read,
 * and call a machine that was signed in but awaiting the tailnet admin's
 * approval "Waiting for sign-in" - a row that stayed on that word for ten
 * minutes after the reader had signed in.
 */

import { describe, expect, it, vi } from "vitest";
import { connectorPollDelay } from "@polaris-app/remote-desktops/src/model/networks";

vi.mock("@/lib/deploy/ports-hostd", () => ({ HostdPorts: class {} }));
vi.mock("@polaris/config", () => ({ getCapabilities: () => ({ deploy: true, privateNetworks: true, sealedNetworks: true }) }));

const tailnet = await import("@/lib/remote-desktops-tailnet");

describe("connectorPollDelay", () => {
    it("reads every 2 s for the first two minutes on the way to Connected, then every 5 s", () => {
        for (const state of ["starting", "needs-login", "needs-approval"] as const) {
            expect(connectorPollDelay(state, 0, 0)).toBe(2_000);
            expect(connectorPollDelay(state, 119_999, 0)).toBe(2_000);
            expect(connectorPollDelay(state, 120_000, 0)).toBe(5_000);
        }
    });

    it("keeps reading after a failed read, backing off to 30 s", () => {
        expect([1, 2, 3, 4, 5, 6, 20].map((failures) => connectorPollDelay("needs-login", 0, failures))).toEqual([2_000, 4_000, 8_000, 16_000, 30_000, 30_000, 30_000]);
        expect(connectorPollDelay("off", 0, 1)).toBe(2_000);
        expect(connectorPollDelay(null, 0, 3)).toBe(8_000);
    });

    it("checks a connected one every minute and leaves the rest to the reader", () => {
        expect(connectorPollDelay("connected", 0, 0)).toBe(60_000);
        for (const state of ["off", "stopped", "limited", "update"] as const) expect(connectorPollDelay(state, 0, 0)).toBeNull();
    });
});

describe("connectorStateOf", () => {
    it("tells a machine awaiting approval apart from one awaiting a sign-in", () => {
        expect(tailnet.connectorStateOf(JSON.stringify({ BackendState: "NeedsMachineAuth" }), "needs-login")).toBe("needs-approval");
        expect(tailnet.connectorStateOf(JSON.stringify({ BackendState: "NeedsLogin", AuthURL: "https://login.tailscale.com/a/x" }), "needs-login")).toBe("needs-login");
    });

    it("leaves every other reading alone, and a status it cannot read as it was", () => {
        expect(tailnet.connectorStateOf(JSON.stringify({ BackendState: "NeedsMachineAuth" }), "connected")).toBe("connected");
        expect(tailnet.connectorStateOf("not json", "needs-login")).toBe("needs-login");
        expect(tailnet.connectorStateOf("warning: x\n" + JSON.stringify({ BackendState: "NeedsMachineAuth" }), "needs-login")).toBe("needs-approval");
    });
});
