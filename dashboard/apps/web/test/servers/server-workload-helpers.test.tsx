/** A service on a server's page is not healthy while one of its helpers is down. */

import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { withMessages } from "../setup/i18n";

let helperState = "running";

vi.mock("@/components/use-live-resource", () => ({
    useLiveResource: () => ({
        data: {
            overview: { memTotal: 1000 },
            statsAt: null,
            containers: [
                {
                    id: "a1",
                    name: "plan",
                    image: "app",
                    state: "running",
                    cpuPercent: 1,
                    memUsage: 1
                },
                {
                    id: "b1",
                    name: "plan-p80",
                    image: "alpine/socat",
                    networkMode: "container:plan",
                    state: helperState,
                    cpuPercent: null,
                    memUsage: null
                }
            ]
        },
        loading: false,
        error: null,
        stale: null
    })
}));

const { ServerWorkload } =
    await import("../../src/app/(app)/apps/servers/[serverId]/server-workload");

function render(state: string): string {
    helperState = state;
    return renderToStaticMarkup(withMessages(<ServerWorkload connectionId="local" />));
}

describe("a server's workload", () => {
    it("shows the state of a helper that is down, and which one it is", () => {
        const markup = render("exited");
        expect(markup).toContain(">plan-p80</span>");
        expect(markup).toMatch(/\b0 of 1\b/);
        expect(markup).toMatch(/title="plan-p80: [^"]+"/);
        expect(markup).toContain('title="app - 1 helper"');
    });

    it("says nothing while every part runs", () => {
        const markup = render("running");
        expect(markup).not.toContain(">plan-p80</span>");
        expect(markup).toMatch(/\b1 of 1\b/);
    });
});
