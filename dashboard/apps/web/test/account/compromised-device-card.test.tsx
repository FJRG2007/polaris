// @vitest-environment jsdom
/**
 * "Lost or compromised device" on /account/sessions: securing a shared device
 * also reaches past the reporter's own account, and the result screen has to
 * say so - the other accounts it signed out there, the organizations it told,
 * and what it only lists for the reporter to act on (tokens, secrets, share
 * links), never acting on those itself.
 */

import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { withMessages } from "../setup/i18n";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { CompromiseOutcome } from "@/lib/device-sessions/compromised-device";

const calls = vi.hoisted(() => ({
    asked: [] as unknown[]
}));

vi.mock("@/components/use-step-up-gate", () => ({
    useStepUpGate: () => ({
        run: (attempt: () => Promise<unknown>) => attempt(),
        cancel: () => {},
        dialog: null,
        panel: null,
        pending: false
    })
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("@/lib/chat/e2ee/mls-browser", () => ({ existingBrowserDeviceId: () => null }));
vi.mock("../../src/app/(app)/account/sessions/actions", () => ({
    reportCompromisedDeviceAction: async (input: unknown) => {
        calls.asked.push(input);
        const outcome: CompromiseOutcome = {
            signedOut: 2,
            blocked: false,
            trustedForgotten: 1,
            passkeysRemoved: 1,
            passkeysKept: 0,
            sealedRetired: 1,
            otherAccounts: 1,
            otherSessions: 2,
            orgsNotified: 1,
            orgTokens: [
                {
                    id: "t1",
                    name: "Deploy token",
                    prefix: "plk_a1b2",
                    projectId: "p1",
                    projectName: "Marketing site",
                    orgName: "Acme Inc"
                }
            ],
            orgSecrets: [
                { projectId: "p1", projectName: "Marketing site", orgName: "Acme Inc", count: 3 }
            ],
            shareLinks: 2
        };
        return { outcome };
    }
}));

const { CompromisedDeviceCard } =
    await import("../../src/app/(app)/account/sessions/compromised-device-card");

const USER = "11111111-1111-4111-8111-111111111111";
const CANDIDATE = {
    id: "device-1",
    target: { key: "a".repeat(64) },
    label: "Work laptop",
    os: "Windows 11",
    lastSeenAt: "2026-11-20T10:00:00.000Z"
};

async function secureDevice() {
    render(withMessages(<CompromisedDeviceCard userId={USER} candidates={[CANDIDATE]} />));
    // The browser's own encrypted-chat device id is read after paint.
    await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
    fireEvent.click(screen.getByRole("button", { name: "Secure a device" }));
    fireEvent.click(await screen.findByRole("radio", { name: /Work laptop/ }));
    await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Secure my account" }));
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
}

beforeEach(() => {
    calls.asked = [];
});
afterEach(cleanup);

describe("the lost-or-compromised-device card", () => {
    it("reports what it reached beyond the reporter's own account, and only lists the rest for review", async () => {
        await secureDevice();
        expect(await screen.findByText("Device cut off")).toBeTruthy();
        expect(screen.getByText("2 sessions signed out")).toBeTruthy();
        expect(screen.getByText("1 other account signed out there")).toBeTruthy();
        expect(screen.getByText("Admins of 1 organization told")).toBeTruthy();
        expect(
            screen.getByText(/Some other accounts on it may not have been reached/)
        ).toBeTruthy();
        // Tokens and secrets are reviewed by the reporter, never acted on here.
        expect(screen.getByText("Deploy token")).toBeTruthy();
        expect(screen.getByText("Marketing site - Acme Inc")).toBeTruthy();
        expect(screen.getAllByRole("link", { name: "Review" })).toHaveLength(1);
        expect(screen.getByRole("link", { name: "Rotate" })).toBeTruthy();
        expect(screen.getByText(/2 share links are open/)).toBeTruthy();
    });
});

/**
 * Visual evidence only: renders the result screen the user actually sees,
 * styled with the app's own Tailwind build, in headless Chromium. Skipped
 * when Playwright's Chromium is not on this machine.
 */
const web = `${process.cwd()}/`;
const playwright = await import("playwright").catch(() => null);
const runnable = Boolean(playwright && existsSync(playwright.chromium.executablePath()));
const EVIDENCE_DIR = process.env.POLARIS_EVIDENCE_DIR;

async function stylesheet(markup: string): Promise<string> {
    const require = createRequire(import.meta.url);
    const postcss = require("postcss") as typeof import("postcss");
    const tailwind = require("tailwindcss") as (config: object) => import("postcss").AcceptedPlugin;
    const config = (await import("../../tailwind.config")).default;
    const tokens = await readFile(require.resolve("@polaris/ui/styles.css"), "utf8");
    const globals = (await readFile(`${web}src/app/globals.css`, "utf8")).replace(
        /@import\s+"@polaris\/ui\/styles\.css";/,
        tokens
    );
    const result = await postcss([
        tailwind({ ...config, content: [{ raw: markup, extension: "html" }] })
    ]).process(globals, { from: undefined });
    const faces = await Promise.all(
        (["Regular", "Medium", "SemiBold"] as const).map(async (weight, index) => {
            const file = await readFile(`${web}src/fonts/IBMPlexSans-${weight}.woff2`);
            return `@font-face{font-family:"IBM Plex Sans";font-weight:${400 + index * 100};src:url(data:font/woff2;base64,${file.toString("base64")}) format("woff2")}`;
        })
    );
    return `${faces.join("")}${result.css}:root{--font-sans:"IBM Plex Sans",Arial,sans-serif}`;
}

describe.skipIf(!runnable || !EVIDENCE_DIR)("the result screen, drawn by a real browser", () => {
    it("screenshots what the reporter is shown after securing a shared device", async () => {
        await secureDevice();
        const dialog = screen.getByRole("dialog");
        const markup = dialog.outerHTML;
        const css = await stylesheet(markup);
        const browser = await playwright!.chromium.launch({
            headless: true,
            args: ["--mute-audio"]
        });
        try {
            const page = await browser.newPage({ viewport: { width: 640, height: 900 } });
            // The dialog's own enter transition is still running right after the
            // markup is set; a screenshot taken then catches it mid-animation,
            // part-way through its own translate, which looks like a broken layout
            // rather than the settled screen a reporter actually sees.
            const freeze =
                "*, *::before, *::after { animation: none !important; transition: none !important; }";
            await page.setContent(
                `<!doctype html><html class="dark"><head><style>${css}${freeze}</style></head><body class="flex items-center justify-center bg-background p-6 text-foreground">${markup}</body></html>`
            );
            const fs = await import("node:fs/promises");
            await fs.mkdir(EVIDENCE_DIR!, { recursive: true });
            await page.locator('[role="dialog"]').screenshot({
                path: `${EVIDENCE_DIR}/compromised-device-result.png`
            });
        } finally {
            await browser.close();
        }
    });
});
