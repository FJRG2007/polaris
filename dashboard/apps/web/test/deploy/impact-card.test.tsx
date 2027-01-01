// @vitest-environment jsdom

/** The comparison as somebody reads it on a release. */

import { MessagesWrapper } from "../setup/i18n";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DeployImpactCard } from "@/app/(app)/apps/deploy/deploy-impact";

const answer = vi.hoisted(() => ({ impact: null as unknown }));
vi.mock("@/app/(app)/apps/deploy/deploy-polls", () => ({
    deployImpact: async () => ({ impact: answer.impact })
}));

const SIDE = { requests: 100, perMinute: 10, errorRate: 0, failures: 0, p95Ms: 80, cpuPercent: 5, memoryBytes: 1024 * 1024 };
beforeEach(() => sessionStorage.clear());
afterEach(cleanup);

let id = 0;
const show = (impact: unknown) => {
    answer.impact = impact;
    return render(
        <MessagesWrapper>
            <DeployImpactCard deploymentId={`d${++id}`} />
        </MessagesWrapper>
    );
};

describe("a release's effect", () => {
    it("says what got worse, with both figures", async () => {
        show({ ready: true, minutes: 30, before: SIDE, after: { ...SIDE, errorRate: 12.5 }, concerns: ["errors"], newErrors: 2 });
        expect(await screen.findByText("More requests fail.")).toBeTruthy();
        expect(screen.getByText("12.5%")).toBeTruthy();
        expect(screen.getByText("2 new errors in Telemetry")).toBeTruthy();
    });

    it("says so when nothing did, and leaves a dash for what was not recorded", async () => {
        show({ ready: true, minutes: 30, before: { ...SIDE, p95Ms: null }, after: SIDE, concerns: [], newErrors: 0 });
        expect(await screen.findByText("Nothing got worse.")).toBeTruthy();
        expect(screen.getByText("-")).toBeTruthy();
        expect(screen.queryByText(/new error/)).toBeNull();
    });

    it("says when it will be known", async () => {
        show({ ready: false, minutes: 0, before: null, after: null, concerns: [], newErrors: null });
        expect(await screen.findByText(/live for 5 minutes/)).toBeTruthy();
    });
});
