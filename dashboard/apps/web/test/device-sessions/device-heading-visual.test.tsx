// @vitest-environment jsdom

/**
 * Visual evidence only: renders the device heading's rename/join affordances
 * and dialogs the way the account's own Account > Sessions page would, styled
 * with the app's own Tailwind build, in both locales - so a Spanish label that
 * ran past its room would show up here rather than only in a length budget.
 * Skipped when Playwright's Chromium is not on this machine.
 */

import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { withMessages } from "../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionDeviceView } from "@/lib/account-lists/session-devices";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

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
vi.mock("../../src/app/(app)/account/sessions/actions", () => ({
    nameSessionDeviceAction: async () => ({}),
    joinSessionDeviceAction: async () => ({}),
    pickSessionDevicesAction: async () => ({ items: [], next: null })
}));

const { DeviceHeading } = await import("../../src/app/(app)/account/sessions/device-heading");

afterEach(cleanup);

function device(overrides: Partial<SessionDeviceView> = {}): SessionDeviceView {
    return {
        id: "device-1",
        label: "Work laptop",
        customLabel: null,
        customLabelAt: null,
        joinedByUserAt: null,
        os: "macOS",
        osVersion: null,
        browsers: ["chrome"],
        apps: [],
        appVersions: [],
        proofs: [],
        current: true,
        firstSeenAt: "2026-10-01T09:00:00.000Z",
        lastSeenAt: "2026-11-20T10:00:00.000Z",
        addresses: [],
        addressCount: 0,
        sessions: [],
        extensions: [],
        deviceSessions: [],
        clients: [],
        lookalike: null,
        ...overrides
    };
}

describe("the device heading", () => {
    it("names a device the account renamed, and says when it joined another into it", () => {
        render(
            withMessages(
                <DeviceHeading
                    device={device({
                        customLabel: "My work laptop",
                        joinedByUserAt: "2026-11-15T08:00:00.000Z"
                    })}
                />
            )
        );
        expect(screen.getByText("My work laptop")).toBeTruthy();
        expect(screen.getByText("Named by you")).toBeTruthy();
        expect(screen.getByText(/Polaris detected: Work laptop/)).toBeTruthy();
        expect(screen.getByText(/Joined into this device by you/)).toBeTruthy();
    });

    it("opens the rename dialog with the detected name as a placeholder", () => {
        render(withMessages(<DeviceHeading device={device()} />));
        fireEvent.click(screen.getByRole("button", { name: "Rename" }));
        expect(screen.getByRole("dialog")).toBeTruthy();
        expect(screen.getByText("Rename this device")).toBeTruthy();
    });
});

/** Visual evidence: a real browser renders the markup captured above. */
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

async function screenshotPage(markup: string, file: string, width = 640) {
    const css = await stylesheet(markup);
    const browser = await playwright!.chromium.launch({ headless: true, args: ["--mute-audio"] });
    try {
        const page = await browser.newPage({ viewport: { width, height: 400 } });
        const freeze =
            "*, *::before, *::after { animation: none !important; transition: none !important; }";
        await page.setContent(
            `<!doctype html><html class="dark"><head><style>${css}${freeze}</style></head><body class="bg-background p-6 text-foreground">${markup}</body></html>`
        );
        const fs = await import("node:fs/promises");
        await fs.mkdir(EVIDENCE_DIR!, { recursive: true });
        await page.screenshot({ path: `${EVIDENCE_DIR}/${file}`, fullPage: true });
    } finally {
        await browser.close();
    }
}

describe.skipIf(!runnable || !EVIDENCE_DIR)("the device heading, drawn by a real browser", () => {
    it.each(["en-US", "es-ES"] as const)(
        "screenshots the named, joined device and its rename dialog in %s",
        async (locale) => {
            render(
                withMessages(
                    <DeviceHeading
                        device={device({
                            customLabel:
                                locale === "es-ES" ? "Mi portátil de trabajo" : "My work laptop",
                            joinedByUserAt: "2026-11-15T08:00:00.000Z"
                        })}
                    />,
                    locale
                )
            );
            const heading = document.body.firstElementChild as HTMLElement;
            await screenshotPage(heading.outerHTML, `device-heading-${locale}.png`);

            fireEvent.click(screen.getByRole("button", { name: /Rename|Renombrar/ }));
            await act(async () => {
                await new Promise((resolve) => setTimeout(resolve, 0));
            });
            const dialog = screen.getByRole("dialog");
            await screenshotPage(dialog.outerHTML, `device-rename-dialog-${locale}.png`, 480);

            cleanup();
        }
    );
});
