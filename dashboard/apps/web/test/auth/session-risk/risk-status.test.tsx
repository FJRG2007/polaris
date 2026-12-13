// @vitest-environment jsdom
/**
 * The session-security popover on the sign-in screen and in Account > Security:
 * every row it promises, the signed-in session's length and why, and a private
 * window shown as a 24-hour sign-in before anyone signs in.
 */

import { describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";

const local = { privateMode: false as boolean | null };
vi.mock("@/components/i18n/i18n-provider", () => ({
    useTranslations: () => (key: string, params?: Record<string, unknown>) =>
        params && "count" in params ? `${key}:${String(params.count)}` : key
}));
vi.mock("@/lib/session-risk/client", () => ({
    browserName: () => "Firefox",
    detectAdBlocker: async () => true,
    deviceKeyCapable: () => true,
    passkeyCapable: async () => false
}));
vi.mock("@/lib/session-risk/private-mode", () => ({
    detectPrivateMode: async () => local.privateMode
}));

const { RiskStatus, expectedSignIn } =
    await import("../../../src/components/session-risk/risk-status");

async function open(element: React.ReactElement) {
    await act(async () => {
        render(element);
    });
    return screen.getByTestId("risk-status");
}

describe("RiskStatus", () => {
    it("lists browser, ad blocker, private window, device support, trust and session length", async () => {
        const panel = await open(
            <RiskStatus
                defaultOpen
                status={{
                    deviceState: "known",
                    sessionMinutes: 7 * 24 * 60,
                    policyReasons: ["new-device"],
                    level: "low"
                }}
            />
        );
        const text = panel.textContent ?? "";
        for (const label of [
            "sessionRisk.browser",
            "sessionRisk.adBlocker",
            "sessionRisk.privateMode",
            "sessionRisk.deviceSupport",
            "sessionRisk.trustLevel",
            "sessionRisk.sessionLength"
        ])
            expect(text).toContain(label);
        expect(text).toContain("Firefox");
        expect(text).toContain("sessionRisk.support.deviceKey");
        expect(text).toContain("sessionRisk.trust.known");
        expect(text).toContain("sessionRisk.days:7");
        expect(text).toContain("sessionRisk.why.new-device");
    });

    it("before sign-in, shows a private window as a 24-hour sign-in and no trust level yet", async () => {
        local.privateMode = true;
        const panel = await open(<RiskStatus defaultOpen />);
        const text = panel.textContent ?? "";
        expect(text).toContain("sessionRisk.hours:24");
        expect(text).toContain("sessionRisk.why.private-mode");
        expect(text).toContain("sessionRisk.trust.signedOut");
        local.privateMode = false;
    });
});

describe("expectedSignIn", () => {
    it("is never longer than the instance profile allows", () => {
        expect(expectedSignIn(false, 0)).toEqual({ minutes: 30 * 24 * 60, reason: "default" });
        expect(expectedSignIn(true, 0)).toEqual({ minutes: 24 * 60, reason: "private-mode" });
        expect(expectedSignIn(false, 12 * 60)).toEqual({ minutes: 12 * 60, reason: "profile" });
    });
});
