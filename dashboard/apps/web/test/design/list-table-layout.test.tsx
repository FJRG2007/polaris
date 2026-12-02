/**
 * List tables, laid out by a real browser.
 *
 * jsdom lays nothing out, so a table whose badges were cut to "Tem...", stacked
 * one per line, or ran into the next column passed every markup test there was.
 * This renders the real components to markup, styles them with the app's own
 * Tailwind build and tokens, and measures them in headless Chromium at the
 * content widths a laptop and a desktop actually give a page (the 15rem rail
 * and the page padding taken off the viewport).
 *
 * Skipped when Playwright's Chromium is not on this machine; CI provides it.
 */

import { existsSync } from "node:fs";
import "@/components/app-host/client";
import type { ReactNode } from "react";
import type { Locale } from "@polaris/core";
import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { withMessages } from "../setup/i18n";
import { renderToStaticMarkup } from "react-dom/server";
import type { SessionView } from "@/lib/session-directory";
import { SessionsTable } from "@/components/sessions-table";
import type { ExtensionSessionView } from "@/lib/extension/sessions";
import type { VaultClientRow } from "@/lib/vault/devices";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { DeviceSessionView } from "@/lib/device-sessions/sessions";
import type { PlayerSessionEvent } from "@polaris-app/game-servers/src/lib/minecraft/sessions";
import { MinecraftPlayers } from "@polaris-app/game-servers/src/screens/installed/minecraft-players";

vi.mock("@polaris-app/game-servers/src/screens/installed/minecraft-actions", () => ({}));
vi.mock("@/lib/session", () => ({}));
vi.mock("@polaris-app/game-servers/src/screens/installed/minecraft-login-actions", () => ({
    loginStateAction: vi.fn(),
    setLoginAction: vi.fn(),
    forgetLoginAction: vi.fn()
}));

const web = fileURLToPath(new URL("../../", import.meta.url));
const playwright = await import("playwright").catch(() => null);
const runnable = Boolean(playwright && existsSync(playwright.chromium.executablePath()));
// CI installs Chromium for this and asks for it, so a missing one fails there
// instead of skipping quietly (dashboard-ci.yml, web-mls-native).
if (process.env.POLARIS_REQUIRE_LAYOUT_BROWSER && !runnable) throw new Error("the list table layout test needs Playwright's Chromium");

// The width the page body gets: the viewport less the 15rem navigation rail and
// the page's own padding on either side.
const RAIL = 240;
const PADDING = 24;

const NOW = Date.parse("2026-11-30T12:00:00.000Z");
const KEY = "a".repeat(64);

function session(id: string, overrides: Partial<SessionView> = {}): SessionView {
    return {
        id,
        current: false,
        approval: "approved",
        locked: false,
        name: `Session ${id}`,
        device: "Brave on Windows",
        browser: "Brave",
        browserVersion: "131.0.6778",
        os: "Windows",
        osVersion: "11",
        ip: "192.168.1.40",
        publicIp: "150.228.85.119",
        country: "ES",
        host: "polaris.example.com",
        lastSeenAt: new Date(NOW - 30_000).toISOString(),
        createdAt: "2026-11-20T10:00:00.000Z",
        expiresAt: "2026-12-20T10:00:00.000Z",
        signIn: { method: "password", secondFactor: "totp" },
        authorizedBy: null,
        deviceKey: KEY,
        deviceName: "DRAGON",
        ...overrides
    };
}

const SESSIONS: SessionView[] = [
    session("s1", {
        current: true,
        name: "Temporary session for the review",
        signIn: { method: "github", secondFactor: null }
    }),
    session("s2", { name: "Work laptop browser", pinToAddress: true, pinnedByRule: false }),
    session("s3", {
        name: "Phone",
        device: "Safari on iOS",
        browser: "Safari",
        os: "iOS",
        deviceKey: null,
        deviceName: null,
        ip: "10.0.0.7",
        publicIp: null
    })
];

const EXTENSIONS: ExtensionSessionView[] = [
    {
        id: "e1",
        name: "Polaris extension",
        browser: "Brave",
        os: "Windows",
        ip: "192.168.1.40",
        host: "polaris.example.com",
        createdAt: "2026-11-20T10:00:00.000Z",
        lastSeenAt: new Date(NOW - 60_000).toISOString(),
        vaultClients: 2,
        pinToAddress: null,
        pinnedByRule: false,
        approvedBySessionId: "s1",
        deviceKey: KEY
    }
];

const DEVICES: DeviceSessionView[] = [
    {
        id: "d1",
        kind: "terminal",
        name: "DRAGON",
        hostname: "DRAGON",
        os: "Windows",
        version: "0.9.12",
        signedInIp: "192.168.1.40",
        createdAt: "2026-11-20T10:00:00.000Z",
        lastUsedAt: new Date(NOW - 90_000).toISOString(),
        lastUsedIp: "192.168.1.40",
        expiresAt: "2027-11-20T10:00:00.000Z",
        pinToAddress: null,
        pinnedByRule: false
    } as DeviceSessionView
];

const PLAYER_SESSIONS: PlayerSessionEvent[] = [
    { name: "Alexandra_Builder", kind: "join", at: "2026-11-30T11:00:00.000Z", address: "203.0.113.9" },
    {
        name: "Alexandra_Builder",
        kind: "leave",
        at: "2026-11-30T11:25:00.000Z",
        address: null,
        reason: { kind: "timeout", raw: "Timed out" }
    },
    { name: "Steve", kind: "join", at: "2026-11-30T11:50:00.000Z", address: "198.51.100.4" },
    {
        name: "Mallory",
        kind: "refused",
        at: "2026-11-30T11:31:00.000Z",
        address: null,
        reason: { kind: "whitelist", raw: "You are not white-listed on this server!" }
    }
];

const CLIENTS: VaultClientRow[] = [
    {
        id: "c1",
        name: "Polaris for Android",
        label: "Mobile app",
        kind: "mobile",
        firstSeenAt: "2026-11-01T10:00:00.000Z",
        lastSeenAt: new Date(NOW - 3_600_000).toISOString(),
        connection: null
    }
];

function sessionsTable(): ReactNode {
    return (
        <SessionsTable
            sessions={SESSIONS}
            extensions={EXTENSIONS}
            deviceSessions={DEVICES}
            clients={CLIENTS}
            busyId={null}
            emptyLabel="Nothing"
            activityHref={(row) => `/account/activity?session=${row.id}`}
            onRevoke={() => undefined}
            onPin={() => undefined}
            onSignOutDevice={() => undefined}
            onPinDevice={() => undefined}
            onSignOutGroup={() => undefined}
            onBlockGroup={() => undefined}
        />
    );
}

function playersTable(): ReactNode {
    const rule = (username: string, address: string) => ({
        id: `${username}-${address}`,
        username,
        address,
        note: null,
        createdAt: "2026-11-01T00:00:00.000Z",
        source: "manual" as const
    });
    return (
        <MinecraftPlayers
            installedAppId="server-1"
            status={{
                edition: "java",
                running: true,
                answering: true,
                players: { online: 1, max: 20, players: ["Steve"] },
                address: "mc.example.com",
                message: null,
                cpuPercent: null,
                memUsedBytes: null,
                memTotalBytes: null
            }}
            roster={{
                ops: ["Alexandra_Builder"],
                whitelist: ["Alexandra_Builder", "Steve"],
                bans: [],
                whitelistEnforced: true
            }}
            rosterAsOf={null}
            access={{
                rules: [
                    rule("Alexandra_Builder", "203.0.113.9"),
                    rule("Alexandra_Builder", "203.0.113.120"),
                    rule("Alexandra_Builder", "2001:db8::1"),
                    rule("Steve", "198.51.100.4")
                ],
                refusals: [],
                links: [],
                bindAddresses: true,
                addressesAvailable: true,
                edition: "java"
            }}
            sessions={PLAYER_SESSIONS}
            seen={{}}
            now={NOW}
            timeouts={[]}
            levels={{ Steve: 31 }}
            lastLevels={{}}
            pending={[]}
            passwords={[
                { name: "Alexandra_Builder", lastLoginAt: "2026-11-30T11:00:00.000Z" }
            ]}
            onChanged={() => undefined}
        />
    );
}

/** The app's stylesheet, built from its own Tailwind config over this markup. */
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
    // The face the dashboard draws in, so a label measures as wide as it does there.
    const faces = await Promise.all(
        (["Regular", "Medium", "SemiBold"] as const).map(async (weight, index) => {
            const file = await readFile(`${web}src/fonts/IBMPlexSans-${weight}.woff2`);
            return `@font-face{font-family:"IBM Plex Sans";font-weight:${400 + index * 100};src:url(data:font/woff2;base64,${file.toString("base64")}) format("woff2")}`;
        })
    );
    return `${faces.join("")}${result.css}:root{--font-sans:"IBM Plex Sans",Arial,sans-serif}`;
}

interface Measured {
    readonly scrolls: boolean;
    readonly cut: string[];
    readonly overlaps: string[];
    readonly tallStatus: number[];
}

/** Every badge must show its whole label and stay inside its own cell. */
function measure(): Measured {
    const scroller = document.querySelector<HTMLElement>("table")!.parentElement!;
    const cut: string[] = [];
    const overlaps: string[] = [];
    for (const badge of document.querySelectorAll<HTMLElement>("td [data-badge]")) {
        // A badge the layout folds away at this width is not drawn at all.
        if (badge.getClientRects().length === 0) continue;
        const text = (badge.textContent ?? "").trim();
        const cell = badge.closest("td")!.getBoundingClientRect();
        const box = badge.getBoundingClientRect();
        if (box.right > cell.right + 0.5 || box.left < cell.left - 0.5) overlaps.push(text);
        const labels = [badge, ...badge.querySelectorAll<HTMLElement>("span")];
        if (labels.some((label) => label.scrollWidth > label.clientWidth + 1)) cut.push(text);
    }
    // A name the column could fit is never cut either.
    for (const name of document.querySelectorAll<HTMLElement>("td [data-row-name]")) {
        if (name.scrollWidth > name.clientWidth + 1) cut.push((name.textContent ?? "").trim());
    }
    const tallStatus = [...document.querySelectorAll<HTMLElement>("td [data-status-cell]")].map(
        (cell) => Math.round(cell.getBoundingClientRect().height)
    );
    return { scrolls: scroller.scrollWidth > scroller.clientWidth + 1, cut, overlaps, tallStatus };
}

describe.skipIf(!runnable)("list tables in a real browser", () => {
    let browser: import("playwright").Browser;

    beforeAll(async () => {
        browser = await playwright!.chromium.launch({ headless: true, args: ["--mute-audio"] });
    });
    afterAll(async () => {
        await browser?.close();
    });

    async function layout(node: ReactNode, viewport: number, locale: Locale): Promise<Measured> {
        const markup = renderToStaticMarkup(withMessages(node, locale));
        const css = await stylesheet(markup);
        const page = await browser.newPage({ viewport: { width: viewport, height: 900 } });
        try {
            const main = `<main style="margin-left:${RAIL}px;padding:${PADDING}px">${markup}</main>`;
            await page.setContent(
                `<!doctype html><html class="dark"><head><style>${css}</style></head><body class="bg-background text-foreground">${main}</body></html>`
            );
            return await page.evaluate(measure);
        } finally {
            await page.close();
        }
    }

    // A laptop and a desktop: the two widths these tables were reported broken at.
    const widths = [1280, 1500];
    for (const locale of ["en-US", "es-ES"] as const) {
        for (const viewport of widths) {
            it(`lays the sessions table out whole at ${viewport}px in ${locale}`, async () => {
                const result = await layout(sessionsTable(), viewport, locale);
                expect(result.cut).toEqual([]);
                expect(result.overlaps).toEqual([]);
                expect(result.scrolls).toBe(false);
            });

            it(`lays the players table out whole at ${viewport}px in ${locale}`, async () => {
                const result = await layout(playersTable(), viewport, locale);
                expect(result.cut).toEqual([]);
                expect(result.overlaps).toEqual([]);
                expect(result.scrolls).toBe(false);
                // Status, why they went, and when: two lines at most.
                expect(result.tallStatus.length).toBeGreaterThan(0);
                for (const height of result.tallStatus) expect(height).toBeLessThanOrEqual(44);
            });
        }
    }
});
