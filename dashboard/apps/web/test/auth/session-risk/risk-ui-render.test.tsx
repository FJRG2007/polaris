// @vitest-environment jsdom
/**
 * Renders the two surfaces a reader actually sees - the sign-in risk card in
 * Account > Security, and the session-security popover on the sign-in screen -
 * with real en-US strings, and saves the resulting markup as a reviewable HTML
 * artifact. A text assertion can pass while the layout breaks; this is what
 * confirms the rows a reviewer would see on screen actually render.
 */

import { dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { mkdirSync, writeFileSync } from "node:fs";
import { translatorFor } from "@/lib/i18n/translate";
import { DEFAULT_DISPLAY_FORMAT } from "@polaris/core";
import { renderToStaticMarkup } from "react-dom/server";
import { act, render, screen } from "@testing-library/react";

const EVIDENCE_DIR =
    process.env.ENIGMA_EVIDENCE_DIR ??
    join(
        "C:\\Users\\admin\\AppData\\Local\\Temp\\enigma-gate-evidence",
        "01M9NRNBX0QE6EXE60HS4AZDF3"
    );

vi.mock("@/lib/i18n/request", () => ({
    getTranslations: async (namespace: string) => translatorFor("en-US", namespace as never)
}));
vi.mock("@/lib/display-prefs-service", () => ({
    getDisplayFormat: async () => DEFAULT_DISPLAY_FORMAT
}));

function saveArtifact(name: string, body: string) {
    const page = `<!doctype html><html lang="en-US"><head><meta charset="utf-8"><title>${name}</title>
<style>body{font-family:system-ui,sans-serif;background:#0b0d12;color:#e6e8eb;padding:2rem;max-width:40rem}
.card{border:1px solid #2a2e37;border-radius:12px;padding:1rem}
[data-badge]{display:inline-block;padding:.125rem .5rem;border-radius:999px;font-size:.75rem;font-weight:600}
[data-badge="danger"]{background:#3a1420;color:#ff8fa3}
[data-badge="neutral"]{background:#1d2129;color:#c7ccd4}
a{color:#7aa2ff}
ul{list-style:none;padding:0;margin:0}
li{border-top:1px solid #2a2e37;padding:.5rem 0}
li:first-child{border-top:none}
h2{margin:0 0 .25rem}
</style></head><body>${body}</body></html>`;
    const path = join(EVIDENCE_DIR, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, page, "utf-8");
    return path;
}

describe("session-risk UI render evidence", () => {
    it("renders the Account > Security sign-in risk card with real decisions and strings", async () => {
        const { SignInRiskCard } =
            await import("../../../src/app/(app)/account/security/sign-in-risk-card");
        const decisions = [
            {
                id: "dec-1",
                kind: "signed-in" as const,
                at: "2026-12-10T08:15:00.000Z",
                breach: null,
                reasons: [] as string[],
                policy: ["new-device"],
                sessionMinutes: 60 * 24,
                device: "Chrome on Windows"
            },
            {
                id: "dec-2",
                kind: "asked" as const,
                at: "2026-12-11T14:02:00.000Z",
                breach: null,
                reasons: ["geo-jump", "network-jump"],
                policy: [] as string[],
                sessionMinutes: null,
                device: "Safari on iPhone"
            },
            {
                id: "dec-3",
                kind: "revoked" as const,
                at: "2026-12-12T03:47:00.000Z",
                breach: "token-reuse",
                reasons: [] as string[],
                policy: [] as string[],
                sessionMinutes: null,
                device: "Firefox on Linux"
            }
        ];

        const element = await SignInRiskCard({ decisions });
        const markup = renderToStaticMarkup(element);

        expect(markup).toContain("Sign-in risk");
        expect(markup).toContain("Signed in");
        expect(markup).toContain("Asked to confirm it is you");
        expect(markup).toContain("Signed out as stolen");
        expect(markup).toContain("Different country from the last sign-in");
        expect(markup).toContain("An old copy of the session cookie was used");
        expect(markup).toContain("First sign-in from this device");
        expect(markup).toContain("Review sessions");

        const path = saveArtifact("sign-in-risk-card.html", markup);
        expect(path).toContain("enigma-gate-evidence");
    });

    it("renders the session-security popover open, with real labels and a flagged device", async () => {
        vi.resetModules();
        vi.doMock("@/components/i18n/i18n-provider", () => ({
            useTranslations: () => translatorFor("en-US", "accountSecurity")
        }));
        vi.doMock("@/lib/session-risk/client", () => ({
            browserName: () => "Firefox",
            detectAdBlocker: async () => true,
            deviceKeyCapable: () => true,
            passkeyCapable: async () => false
        }));
        vi.doMock("@/lib/session-risk/private-mode", () => ({
            detectPrivateMode: async () => false
        }));

        const { RiskStatus } = await import("../../../src/components/session-risk/risk-status");
        await act(async () => {
            render(
                <RiskStatus
                    defaultOpen
                    status={{
                        deviceState: "flagged",
                        sessionMinutes: 24 * 60,
                        policyReasons: ["flagged-device"],
                        level: "high"
                    }}
                />
            );
        });
        const panel = screen.getByTestId("risk-status");
        expect(panel.textContent).toContain("Flagged");
        expect(panel.textContent).toContain("A session on this device was taken over recently");

        const path = saveArtifact("risk-status-popover.html", document.body.innerHTML);
        expect(path).toContain("enigma-gate-evidence");
    });
});
