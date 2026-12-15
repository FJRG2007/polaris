/**
 * Answering a call, and joining one already running, draws everybody at once
 * (BUG-0347).
 *
 * Two and three real accounts in real browsers, against a production build and
 * a real call server: Una calls Vic, Vic answers from the ring card, and both
 * screens hold both people within a second - the faces first, saying they are
 * connecting, and the sound attached after. Then, in a group, Wes walks into a
 * call Una and Vic are already in and finds both of them there on arrival.
 *
 * Fake devices only and the sound muted: nothing here plays out of a speaker.
 */

import { join } from "node:path";
import { mkdirSync } from "node:fs";
import * as server from "./support/server";
import * as session from "./support/session";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type BrowserContext, type Locator, type Page } from "playwright";

const componentText = session.componentText;

const WORDS = {
    startCall: session.text("channelHeader.startACall"),
    join: session.text("callPreview.join"),
    leave: session.text("callRoom.leaveTheCall"),
    you: session.text("callRoom.you"),
    answer: componentText("calls.answer")
};

/** How soon everybody has to be on screen once the room opens. */
const SHOWN_MS = 1_000;
/** How long the sound may take to arrive after that: a real connection. */
const MEDIA_MS = 60_000;

const ARTIFACTS = process.env.E2E_ARTIFACTS_DIR ?? join(process.cwd(), "e2e-artifacts");
const seed = session.readSeed();

let browser: Browser;
const contexts: BrowserContext[] = [];
const pages = new Map<string, Page>();

async function as(username: keyof typeof seed.users): Promise<Page> {
    const open = pages.get(username);
    if (open && !open.isClosed()) return open;
    const context = await session.personContext(browser);
    await context.grantPermissions(["microphone", "camera"]);
    await context.tracing.start({ screenshots: true, snapshots: true });
    contexts.push(context);
    const page = await session.signIn(context, username);
    pages.set(username, page);
    return page;
}

/** A person's tile or face in the call, by what its plate says. */
function tile(page: Page, label: string): Locator {
    return page.locator("[data-call-tile]").filter({ hasText: label }).first();
}

/** What the call screen draws right now, for the log when a wait runs long. */
async function drawn(page: Page): Promise<string> {
    const tiles = await page
        .locator("[data-call-tile]")
        .evaluateAll((nodes) => nodes.map((node) => `${node.getAttribute("data-call-tile")}:${(node.textContent ?? "").trim().slice(0, 40)}`))
        .catch(() => []);
    return tiles.length > 0 ? tiles.join(" | ") : "(no call tiles)";
}

/** Wait until every label has a tile; how long it took, from `since`. */
async function allShown(page: Page, labels: readonly string[], since: number): Promise<number> {
    await Promise.all(labels.map((label) => tile(page, label).waitFor({ state: "visible", timeout: 30_000 })));
    return Date.now() - since;
}

/** The sound of somebody else playing: an audio element holding a live track. */
async function soundAttached(page: Page): Promise<void> {
    await page.waitForFunction(
        () =>
            [...document.querySelectorAll("audio")].some((element) => {
                const stream = element.srcObject as MediaStream | null;
                return stream?.getAudioTracks().some((track) => track.readyState === "live") ?? false;
            }),
        undefined,
        { timeout: MEDIA_MS, polling: 250 }
    );
}

async function leave(page: Page): Promise<void> {
    await page.getByRole("button", { name: WORDS.leave }).first().click();
    await page.locator("[data-call-tile]").first().waitFor({ state: "detached", timeout: 30_000 });
}

beforeAll(async () => {
    mkdirSync(ARTIFACTS, { recursive: true });
    browser = await chromium.launch({
        headless: true,
        args: ["--mute-audio", "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"]
    });
}, 120_000);

afterEach(async (context) => {
    if (context.task.result?.state !== "fail") return;
    const name = context.task.name.replace(/[^a-z0-9]+/gi, "-").slice(0, 60);
    for (const [username, page] of pages) {
        if (page.isClosed()) continue;
        await page.screenshot({ path: join(ARTIFACTS, `calls-${name}-${username}.png`), fullPage: true }).catch(() => {});
    }
});

afterAll(async () => {
    for (const [index, context] of contexts.entries()) {
        await context.tracing.stop({ path: join(ARTIFACTS, `trace-calls-${index}.zip`) }).catch(() => {});
        await context.close().catch(() => {});
    }
    await browser?.close();
    await server.closeDatabase().catch(() => {});
}, 120_000);

describe("a call answered or joined shows everybody at once", () => {
    it("a. Una calls Vic, Vic answers from the card: both see both tiles within a second, the sound after", async () => {
        const channel = seed.channels.callDirect;
        const una = await as("una");
        const vic = await as("vic");
        // Vic is somewhere else in Polaris, so the call reaches him as the card.
        await vic.goto("/chat");
        await session.openChat(una, channel);

        await una.getByRole("button", { name: WORDS.startCall, exact: true }).first().click();
        // The caller's own room is there while it rings.
        await tile(una, WORDS.you)
            .waitFor({ state: "visible", timeout: 30_000 })
            .catch(async (error: unknown) => {
                const alerts = await una.getByRole("alert").allTextContents().catch(() => []);
                throw new Error(`Una's call never opened: ${await drawn(una)}; on screen: ${alerts.join(" / ")}`, { cause: error });
            });

        const answer = vic.getByRole("link", { name: WORDS.answer, exact: true }).first();
        await answer.waitFor({ state: "visible", timeout: 60_000 });
        const pressed = Date.now();
        await answer.click();
        setTimeout(() => void drawn(vic).then((now) => console.log(`[calls] Vic 300 ms after answering: ${now}`)), 300);
        await vic.waitForURL((url) => url.pathname === `/chat/c/${channel}`, { timeout: 30_000 });
        const opened = Date.now();

        // Vic: himself and Una, from the moment the conversation opens.
        const vicShown = await allShown(vic, [WORDS.you, "Una"], opened);
        // Una: Vic arrives on her screen once his seat exists.
        const unaShown = await allShown(una, [WORDS.you, "Vic"], pressed);
        console.log(
            `[calls] answer -> conversation ${opened - pressed} ms; conversation -> both tiles on Vic ${vicShown} ms; answer -> Vic on Una ${unaShown} ms`
        );
        expect(vicShown, "Vic sees himself and Una within a second of the conversation opening").toBeLessThanOrEqual(SHOWN_MS);
        expect(unaShown, "Una sees Vic within a second of his answer reaching the conversation").toBeLessThanOrEqual(
            SHOWN_MS + (opened - pressed)
        );

        // The media comes after, and the faces stop saying they are connecting.
        await Promise.all([soundAttached(vic), soundAttached(una)]);
        for (const page of [una, vic]) {
            await expect
                .poll(() => page.locator('[data-call-tile="connecting"]').count(), { timeout: MEDIA_MS })
                .toBe(0);
        }
        // Nobody vanished on the way: each still holds the other.
        await expect(tile(vic, "Una").isVisible()).resolves.toBe(true);
        await expect(tile(una, "Vic").isVisible()).resolves.toBe(true);

        await leave(vic);
        await leave(una);
    });

    it("b. Wes joins a group call Una and Vic are in: everybody is there on arrival", async () => {
        const channel = seed.channels.callGroup;
        const una = await as("una");
        const vic = await as("vic");
        const wes = await as("wes");
        await vic.goto("/chat");
        await session.openChat(una, channel);

        await una.getByRole("button", { name: WORDS.startCall, exact: true }).first().click();
        const answer = vic.getByRole("link", { name: WORDS.answer, exact: true }).first();
        await answer.waitFor({ state: "visible", timeout: 60_000 });
        await answer.click();
        await allShown(una, [WORDS.you, "Vic"], Date.now());
        await allShown(vic, [WORDS.you, "Una"], Date.now());
        await Promise.all([soundAttached(vic), soundAttached(una)]);

        // Wes opens the group and sees the call running with both of them in it.
        await session.openChat(wes, channel);
        const join = wes.getByRole("button", { name: WORDS.join, exact: true }).first();
        await join.waitFor({ state: "visible", timeout: 60_000 });
        await expect.poll(async () => (await wes.getByText("Vic").count()) > 0 && (await wes.getByText("Una").count()) > 0, { timeout: 30_000 }).toBe(true);

        await join.click();
        // From the press having landed: the click itself waits for the button
        // to be still, which is the test's time, not the screen's.
        const pressed = Date.now();
        setTimeout(() => void drawn(wes).then((now) => console.log(`[calls] Wes 300 ms after joining: ${now}`)), 300);
        const wesShown = await allShown(wes, [WORDS.you, "Una", "Vic"], pressed);
        console.log(`[calls] join -> everybody on Wes ${wesShown} ms`);
        expect(wesShown, "Wes sees himself, Una and Vic within a second of pressing Join").toBeLessThanOrEqual(SHOWN_MS);

        // And the two already there see him arrive.
        await allShown(una, ["Wes"], pressed);
        await allShown(vic, ["Wes"], pressed);
        await soundAttached(wes);
        await expect
            .poll(() => wes.locator('[data-call-tile="connecting"]').count(), { timeout: MEDIA_MS })
            .toBe(0);
        await expect(tile(wes, "Una").isVisible()).resolves.toBe(true);
        await expect(tile(wes, "Vic").isVisible()).resolves.toBe(true);

        await leave(wes);
        await leave(vic);
        await leave(una);
    });
});
