/**
 * Answering a call, and joining one already running, draws everybody at once
 * (BUG-0347).
 *
 * Two and three real accounts in real browsers, against a production build and
 * a real call server: Gia calls Huw, Huw answers from the ring card, and both
 * screens hold both people within a second - the faces first, saying they are
 * connecting, and the sound attached after. Then, in a group, Quin walks into a
 * call Gia and Huw are already in and finds both of them there on arrival.
 *
 * Fake devices only and the sound muted: nothing here plays out of a speaker.
 *
 * Accounts of its own (seed.mjs): Gia, Huw and Quin. Skipped where no media
 * server was given (E2E_CALL_SERVER_URL).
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
        await page.screenshot({ path: join(ARTIFACTS, `call-join-${name}-${username}.png`), fullPage: true }).catch(() => {});
    }
});

afterAll(async () => {
    for (const [index, context] of contexts.entries()) {
        await context.tracing.stop({ path: join(ARTIFACTS, `trace-call-join-${index}.zip`) }).catch(() => {});
        await context.close().catch(() => {});
    }
    await browser?.close();
    await server.closeDatabase().catch(() => {});
}, 120_000);

describe.skipIf(!process.env.E2E_CALL_SERVER_URL)("a call answered or joined shows everybody at once", () => {
    it("a. Gia calls Huw, Huw answers from the card: both see both tiles within a second, the sound after", async () => {
        const channel = seed.channels.joinDirect;
        const gia = await as("gia");
        const huw = await as("huw");
        // Huw is somewhere else in Polaris, so the call arrives as the card.
        await huw.goto("/chat");
        await session.openChat(gia, channel);

        await gia.getByRole("button", { name: WORDS.startCall, exact: true }).first().click();
        // The caller's own room is there while it rings.
        await tile(gia, WORDS.you)
            .waitFor({ state: "visible", timeout: 30_000 })
            .catch(async (error: unknown) => {
                const alerts = await gia.getByRole("alert").allTextContents().catch(() => []);
                throw new Error(`Gia's call never opened: ${await drawn(gia)}; on screen: ${alerts.join(" / ")}`, { cause: error });
            });

        const answer = huw.getByRole("link", { name: WORDS.answer, exact: true }).first();
        await answer.waitFor({ state: "visible", timeout: 60_000 });
        const pressed = Date.now();
        await answer.click();
        setTimeout(() => void drawn(huw).then((now) => console.log(`[calls] Huw 300 ms after answering: ${now}`)), 300);
        await huw.waitForURL((url) => url.pathname === `/chat/c/${channel}`, { timeout: 30_000 });
        const opened = Date.now();

        // Huw: both tiles, own and Gia's, from the moment the conversation opens.
        // Gia: Huw arrives on that screen once the seat exists.
        // Waited for side by side: one after the other, Gia's time held Huw's too.
        const [huwShown, giaShown] = await Promise.all([
            allShown(huw, [WORDS.you, "Gia"], opened),
            allShown(gia, [WORDS.you, "Huw"], pressed)
        ]);
        console.log(
            `[calls] answer -> conversation ${opened - pressed} ms; conversation -> both tiles on Huw ${huwShown} ms; answer -> Huw on Gia ${giaShown} ms`
        );
        expect(huwShown, "Huw sees both tiles within a second of the conversation opening").toBeLessThanOrEqual(SHOWN_MS);
        expect(giaShown, "Gia sees Huw within a second of the answer reaching the conversation").toBeLessThanOrEqual(
            SHOWN_MS + (opened - pressed)
        );

        // The media comes after, and the faces stop saying they are connecting.
        await Promise.all([soundAttached(huw), soundAttached(gia)]);
        for (const page of [gia, huw]) {
            await expect
                .poll(() => page.locator('[data-call-tile="connecting"]').count(), { timeout: MEDIA_MS })
                .toBe(0);
        }
        // Nobody vanished on the way: each still holds the other.
        await expect(tile(huw, "Gia").isVisible()).resolves.toBe(true);
        await expect(tile(gia, "Huw").isVisible()).resolves.toBe(true);

        await leave(huw);
        await leave(gia);
    });

    it("b. Quin joins a group call Gia and Huw are in: everybody is there on arrival", async () => {
        const channel = seed.channels.joinGroup;
        const gia = await as("gia");
        const huw = await as("huw");
        const quin = await as("quin");
        await huw.goto("/chat");
        await session.openChat(gia, channel);

        await gia.getByRole("button", { name: WORDS.startCall, exact: true }).first().click();
        const answer = huw.getByRole("link", { name: WORDS.answer, exact: true }).first();
        await answer.waitFor({ state: "visible", timeout: 60_000 });
        await answer.click();
        await allShown(gia, [WORDS.you, "Huw"], Date.now());
        await allShown(huw, [WORDS.you, "Gia"], Date.now());
        await Promise.all([soundAttached(huw), soundAttached(gia)]);

        // Quin opens the group and sees the call running with both of them in it.
        await session.openChat(quin, channel);
        const join = quin.getByRole("button", { name: WORDS.join, exact: true }).first();
        await join.waitFor({ state: "visible", timeout: 60_000 });
        await expect.poll(async () => (await quin.getByText("Huw").count()) > 0 && (await quin.getByText("Gia").count()) > 0, { timeout: 30_000 }).toBe(true);

        await join.click();
        // From the press having landed: the click itself waits for the button
        // to be still, which is the test's time, not the screen's.
        const pressed = Date.now();
        setTimeout(() => void drawn(quin).then((now) => console.log(`[calls] Quin 300 ms after joining: ${now}`)), 300);
        const quinShown = await allShown(quin, [WORDS.you, "Gia", "Huw"], pressed);
        console.log(`[calls] join -> everybody on Quin ${quinShown} ms`);
        expect(quinShown, "Quin sees all three within a second of pressing Join").toBeLessThanOrEqual(SHOWN_MS);

        // And the two already there see him arrive.
        await allShown(gia, ["Quin"], pressed);
        await allShown(huw, ["Quin"], pressed);
        await soundAttached(quin);
        await expect
            .poll(() => quin.locator('[data-call-tile="connecting"]').count(), { timeout: MEDIA_MS })
            .toBe(0);
        await expect(tile(quin, "Gia").isVisible()).resolves.toBe(true);
        await expect(tile(quin, "Huw").isVisible()).resolves.toBe(true);

        await leave(quin);
        await leave(huw);
        await leave(gia);
    });
});
