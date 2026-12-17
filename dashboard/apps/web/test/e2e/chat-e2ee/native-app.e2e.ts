/**
 * Send and receive inside the Android app (docs/e2ee-readiness.md, row 3c).
 * Abe runs the real app - the debug build of mobile/android, installed on an
 * emulator and pointed at this dashboard through `adb reverse` - and Bea is in
 * a browser on the same runner. The page is driven inside the app's own
 * WebView, where `window.PolarisKeyStore` is the Keystore bridge the app adds;
 * each side sends, the other reads, and the server holds only ciphertext.
 *
 * Runs only when E2E_ANDROID=1 (the workflow's "native app" job, which starts
 * the emulator, installs the app and saves this dashboard as its server).
 */

import { join } from "node:path";
import { mkdirSync } from "node:fs";
import * as server from "./support/server";
import * as session from "./support/session";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
    _android,
    chromium,
    type AndroidDevice,
    type Browser,
    type BrowserContext
} from "playwright";

const ON = process.env.E2E_ANDROID === "1";
const PACKAGE = "app.polaris.mobile";
const ARTIFACTS = process.env.E2E_ARTIFACTS_DIR ?? join(process.cwd(), "e2e-artifacts");
const READ_MS = 60_000;
const seed = session.readSeed();

let browser: Browser;
let device: AndroidDevice | null = null;
let context: BrowserContext | null = null;

beforeAll(async () => {
    mkdirSync(join(ARTIFACTS, "ux"), { recursive: true });
    browser = await chromium.launch({ headless: true, args: ["--mute-audio"] });
}, 120_000);

afterAll(async () => {
    await context?.tracing
        .stop({ path: join(ARTIFACTS, "trace-native-browser.zip") })
        .catch(() => {});
    await context?.close().catch(() => {});
    if (device) {
        await device.screenshot({ path: join(ARTIFACTS, "native-app-last.png") }).catch(() => {});
        await device.close().catch(() => {});
    }
    await browser?.close();
    await server.closeDatabase().catch(() => {});
}, 120_000);

describe.skipIf(!ON)("the Android app in a sealed conversation", () => {
    it("a. the app sends and reads a sealed conversation with a browser, through its own key store, and the server holds only ciphertext", async ({
        skip
    }) => {
        const channel = seed.channels.native;
        const since = new Date();
        const [first] = await _android.devices();
        expect(first, "an emulator on adb").toBeTruthy();
        device = first!;
        // Android 13+ asks for notifications on first start; answered here, so no system dialog sits over the page.
        await device
            .shell(`pm grant ${PACKAGE} android.permission.POST_NOTIFICATIONS`)
            .catch(() => undefined);
        await device.shell(`am start -W -n ${PACKAGE}/.HomeActivity`);
        const webView = await device.webView({ pkg: PACKAGE }, { timeout: 120_000 });
        const abe = await webView.page();
        await abe.waitForURL((url) => url.href.startsWith(session.BASE_URL), { timeout: 120_000 });
        // What the app's page says goes wrong, printed if the scenario fails.
        const said: string[] = [];
        abe.on("console", (message) => {
            if (message.type() === "error" || message.type() === "warning")
                said.push(`${message.type()}: ${message.text().slice(0, 300)}`);
        });
        abe.on("pageerror", (error) => said.push(`pageerror: ${error.message.slice(0, 300)}`));
        console.log(`Android: ${await abe.evaluate(() => navigator.userAgent)}`);
        // Sealed chat signs with WebCrypto's Ed25519 (Chromium 137+); an older system WebView has none.
        const ed25519 = await abe.evaluate(() =>
            crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"]).then(
                () => "yes",
                (error: unknown) => `no (${error instanceof Error ? error.name : String(error)})`
            )
        );
        console.log(`Android: WebCrypto Ed25519 ${ed25519}`);
        if (ed25519 !== "yes") {
            // The emulator image's own WebView is not updated by any store, so this is the image's limit, not the app's.
            const note = `the emulator's WebView has no WebCrypto Ed25519 (${ed25519}), which sealed chat needs; the scenario cannot run on it`;
            console.log(`::warning title=Android app scenario not run::${note}`);
            skip(note);
        }
        await session.signInOn(abe, "abe");

        const bridge = await abe.evaluate(() => {
            const store = (
                window as unknown as { PolarisKeyStore?: { seal?: unknown; open?: unknown } }
            ).PolarisKeyStore;
            return typeof store?.seal === "function" && typeof store?.open === "function";
        });
        expect(bridge, "the app's Keystore bridge on the page").toBe(true);

        context = await session.personContext(browser);
        await context.tracing.start({ screenshots: true, snapshots: true });
        const bea = await session.signIn(context, "bea");
        await session.openChat(abe, channel);
        await session.openChat(bea, channel);

        const tag = session.tag("na");
        try {
            await session.send(abe, `${tag} from the Android app`);
            await session.seen(bea, `${tag} from the Android app`, READ_MS);
            await session.send(bea, `${tag} from a browser`);
            await session.seen(abe, `${tag} from a browser`, READ_MS);
        } catch (caught) {
            console.log(`Android page said:\n${said.slice(-40).join("\n") || "nothing"}`);
            await abe
                .screenshot({ path: join(ARTIFACTS, "native-app-page.png"), fullPage: true })
                .catch(() => {});
            throw caught;
        }
        await device
            .screenshot({ path: join(ARTIFACTS, "ux", "native-app-sealed-chat.png") })
            .catch(() => {});

        const stored = [
            ...(await server.storedBy(channel, seed.users.abe, since)),
            ...(await server.storedBy(channel, seed.users.bea, since))
        ];
        // The conversation's own notices are the server's and never sealed; none carries the words.
        expect(
            stored.filter((row) => row.sealed).length,
            "sealed messages stored"
        ).toBeGreaterThanOrEqual(2);
        expect(
            stored.filter((row) => row.plainBody.includes(tag)),
            "messages whose words the server holds"
        ).toEqual([]);
    }, 900_000);
});
