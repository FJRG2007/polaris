/**
 * What an account's devices read without anybody doing anything:
 *
 * - A second device signed in, never handed the account key and never opening
 *   the conversation, reads a message sent a moment ago: the sender's device
 *   adds it to the group first. The hand-over is refused, so nothing else
 *   could open it.
 * - A single device reads its history again after a reload.
 *
 * Gus and Hana, after device-trust.e2e.ts is done counting Gus's alerts.
 */

import * as server from "./support/server";
import * as session from "./support/session";
import { chromium, type Browser, type BrowserContext } from "playwright";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

const seed = session.readSeed();

let browser: Browser;
const contexts: BrowserContext[] = [];

async function keep(context: Promise<BrowserContext>): Promise<BrowserContext> {
    const made = await context;
    contexts.push(made);
    return made;
}

beforeAll(async () => {
    browser = await chromium.launch();
});

afterEach(async () => {
    await Promise.all(contexts.splice(0).map((context) => context.close()));
});

afterAll(async () => {
    await browser.close();
    await server.closeDatabase();
});

describe("the devices of an account", () => {
    it("a second device without the account key opens a message sent a moment ago", async () => {
        const channel = seed.channels.convenient;
        const tag = session.tag("sd");

        const desk = await session.signIn(await keep(session.personContext(browser)), "gus");
        await session.openChat(desk, channel);
        await session.send(desk, `${tag} before the second device`);

        const phoneContext = await keep(session.phoneContext(browser));
        // What the sealed chat code warns of, in the job's log: the join or the addition that failed.
        for (const [name, context] of [["desk", desk.context()], ["phone", phoneContext]] as const)
            context.on("console", (message) => {
                const line = message.text();
                if (line.startsWith("polaris:") && !line.startsWith("polaris: csp")) console.log(`[${name}] ${line}`);
            });
        const phone = await session.signInWithoutChatKey(phoneContext, "gus");
        await session.refuseHandover(phoneContext);
        const before = new Set(await server.keyPackageDevicesOf(seed.users.gus));
        // A chat screen, not the conversation: the device registers and joins nothing.
        await phone.goto("/chat");
        // The phone's own device, not a top-up by another of gus's browsers.
        let device: string | undefined;
        await expect
            .poll(async () => (device = (await server.keyPackageDevicesOf(seed.users.gus)).find((id) => !before.has(id))), { timeout: 60_000 })
            .toBeDefined();

        await session.send(desk, `${tag} a moment ago`);
        await session.seen(desk, `${tag} a moment ago`, 30_000);
        await session.openChat(phone, channel);
        await session.seen(phone, `${tag} a moment ago`, 45_000).catch(async (caught: unknown) => {
            console.log(await server.deviceInGroup(channel, seed.users.gus, device!));
            throw caught;
        });
    });

    it("a single device opens its history again after a reload", async () => {
        const channel = seed.channels.convenient;
        const tag = session.tag("sr");

        const page = await session.signIn(await keep(session.personContext(browser)), "hana");
        await session.openChat(page, channel);
        await session.send(page, `${tag} kept`);
        await session.seen(page, `${tag} kept`, 30_000);

        await page.reload();
        await session.seen(page, `${tag} kept`, 45_000);
    });
});
