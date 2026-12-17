/**
 * The desktop app in a sealed conversation with a browser and a phone
 * (docs/e2ee-readiness.md, row 2b). Uma runs the real Polaris desktop app -
 * its own main process, preload and window, built from clients/desktop and
 * pointed at this dashboard the way its settings point it - and Ted is on a
 * computer's browser and on his phone. Each of the three sends; the other two
 * read it, and the server holds only ciphertext for all of it.
 *
 * The app's key store is checked too: its `keyWrap` bridge seals and opens
 * through Electron's safeStorage, against the secret service the job starts
 * (gnome-keyring), as it does on a Linux desktop.
 *
 * Runs only when E2E_DESKTOP_DIR names a built clients/desktop (the workflow's
 * "Run the desktop app scenario" step, under xvfb and a session bus).
 */

import { join } from "node:path";
import * as server from "./support/server";
import { createRequire } from "node:module";
import * as session from "./support/session";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import {
    _electron,
    chromium,
    type Browser,
    type BrowserContext,
    type ElectronApplication,
    type Page
} from "playwright";

const DESKTOP_DIR = process.env.E2E_DESKTOP_DIR ?? "";
const ARTIFACTS = process.env.E2E_ARTIFACTS_DIR ?? join(process.cwd(), "e2e-artifacts");
const READ_MS = 30_000;
const seed = session.readSeed();

let browser: Browser;
let app: ElectronApplication | null = null;
let home = "";
const contexts: BrowserContext[] = [];

/** The app's main window, once it shows this dashboard. */
async function dashboardWindow(electron: ElectronApplication): Promise<Page> {
    const deadline = Date.now() + 120_000;
    for (;;) {
        const window = electron.windows().find((page) => page.url().startsWith(session.BASE_URL));
        if (window) return window;
        if (Date.now() > deadline)
            throw new Error(
                `No desktop window opened the dashboard; windows: ${
                    electron
                        .windows()
                        .map((page) => page.url())
                        .join(", ") || "none"
                }`
            );
        await new Promise((resolve) => setTimeout(resolve, 500));
    }
}

beforeAll(async () => {
    mkdirSync(ARTIFACTS, { recursive: true });
    browser = await chromium.launch({ headless: true, args: ["--mute-audio"] });
}, 120_000);

afterAll(async () => {
    for (const [index, context] of contexts.entries()) {
        await context.tracing
            .stop({ path: join(ARTIFACTS, `trace-desktop-${index}.zip`) })
            .catch(() => {});
        await context.close().catch(() => {});
    }
    await app
        ?.context()
        .tracing.stop({ path: join(ARTIFACTS, "trace-desktop-app.zip") })
        .catch(() => {});
    await app?.close().catch(() => {});
    await browser?.close();
    await server.closeDatabase().catch(() => {});
    if (home) rmSync(home, { recursive: true, force: true });
}, 120_000);

describe.skipIf(!DESKTOP_DIR)(
    "the desktop app in a sealed conversation with a browser and a phone",
    () => {
        it("a. the app, a computer's browser and a phone each send, the other two read it, and the server holds only ciphertext", async () => {
            const channel = seed.channels.desktop;
            const since = new Date();

            // The app's settings name this dashboard, as its connect screen would have saved it.
            home = mkdtempSync(join(process.env.RUNNER_TEMP ?? ARTIFACTS, "desktop-home-"));
            mkdirSync(join(home, "Polaris"), { recursive: true });
            writeFileSync(
                join(home, "Polaris", "settings.json"),
                `${JSON.stringify({ server: session.BASE_URL }, null, 4)}\n`
            );
            const electronPath = createRequire(join(DESKTOP_DIR, "package.json"))(
                "electron"
            ) as unknown as string;
            app = await _electron.launch({
                executablePath: electronPath,
                // Chromium picks the secret service by desktop; named, so a runner with none is never "basic_text".
                args: [DESKTOP_DIR, "--mute-audio", "--password-store=gnome-libsecret"],
                cwd: DESKTOP_DIR,
                env: { ...process.env, XDG_CONFIG_HOME: home } as Record<string, string>,
                timeout: 120_000
            });
            await app.context().tracing.start({ screenshots: true, snapshots: true });
            const uma = await session.signInOn(await dashboardWindow(app), "uma");

            // The desktop app's own key store, through the bridge the page uses.
            const wrap = await uma.evaluate(async () => {
                const bridge = (
                    window as unknown as {
                        polarisDesktop?: {
                            keyWrap?: {
                                seal(data: string): Promise<string | null>;
                                open(sealed: string): Promise<string | null>;
                            };
                        };
                    }
                ).polarisDesktop?.keyWrap;
                if (!bridge) return "no bridge";
                const sealed = await bridge.seal("fixture-probe");
                if (!sealed) return "refused";
                return (await bridge.open(sealed)) === "fixture-probe" ? "round trip" : "mismatch";
            });
            console.log(`Desktop: keyWrap ${wrap}`);
            expect(wrap, "the desktop app's key store").toBe("round trip");

            const desk = await session.personContext(browser);
            const phone = await session.phoneContext(browser);
            for (const context of [desk, phone]) {
                await context.tracing.start({ screenshots: true, snapshots: true });
                contexts.push(context);
            }
            const ted = await session.signIn(desk, "ted");
            const tedPhone = await session.signIn(phone, "ted");
            for (const page of [uma, ted, tedPhone]) await session.openChat(page, channel);

            const tag = session.tag("dk");
            await session.send(uma, `${tag} from the desktop app`);
            await session.seen(ted, `${tag} from the desktop app`, READ_MS);
            await session.seen(tedPhone, `${tag} from the desktop app`, READ_MS);
            await session.send(ted, `${tag} from a browser`);
            await session.seen(uma, `${tag} from a browser`, READ_MS);
            await session.seen(tedPhone, `${tag} from a browser`, READ_MS);
            await session.send(tedPhone, `${tag} from a phone`);
            await session.seen(uma, `${tag} from a phone`, READ_MS);
            await session.seen(ted, `${tag} from a phone`, READ_MS);
            await session.uxShot(uma, "desktop-app-sealed-chat");

            const stored = [
                ...(await server.storedBy(channel, seed.users.uma, since)),
                ...(await server.storedBy(channel, seed.users.ted, since))
            ];
            // The conversation's own notices are the server's and never sealed; none carries the words.
            expect(
                stored.filter((row) => row.sealed).length,
                "sealed messages stored"
            ).toBeGreaterThanOrEqual(3);
            expect(
                stored.filter((row) => row.plainBody.includes(tag)),
                "messages whose words the server holds"
            ).toEqual([]);
        }, 600_000);
    }
);
