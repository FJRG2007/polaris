/**
 * The ticks under a message, watched live from the sender's open page while
 * the other person reads on a phone (BUG-0310).
 *
 * The owner read a sealed message in the Android app - a webview of this same
 * page - and the sender's screen kept it at one tick: never delivered, never
 * read, until it was reloaded. Each scenario runs in a sealed one-to-one and
 * in a plain conversation of the same two people, so a red sealed case next
 * to a green plain one says the sealed path is what is broken.
 *
 * Kai never reloads: every tick is what his open page was told.
 */

import { join } from "node:path";
import * as session from "./support/session";
import { appendFileSync, mkdirSync } from "node:fs";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type BrowserContext, type Locator, type Page } from "playwright";

const { STRINGS } = session;

/** How long a tick has to reach the sender's open page. */
const TICK_BUDGET_MS = 30_000;

const ARTIFACTS = process.env.E2E_ARTIFACTS_DIR ?? join(process.cwd(), "e2e-artifacts");
const seed = session.readSeed();
const CHATS = { plain: seed.channels.receiptsPlain, sealed: seed.channels.receiptsSealed } as const;
type Chat = keyof typeof CHATS;

type Tick = "sent" | "delivered" | "read" | "none";
const LABELS: readonly [Exclude<Tick, "none">, string][] = [
    ["read", STRINGS.stateInfo(STRINGS.receiptRead)],
    ["delivered", STRINGS.stateInfo(STRINGS.receiptDelivered)],
    ["sent", STRINGS.stateInfo(session.text("messageList.receipt.sent"))]
];

let browser: Browser;
const contexts: BrowserContext[] = [];
/** Kai on a computer, Lea on a phone, and Lea's phone as the app's webview: no window focus. */
const pages: Record<"kai" | "phone" | "webview", Page | null> = {
    kai: null,
    phone: null,
    webview: null
};
/** What Lea's device told the server, in order: the evidence when a tick never comes. */
const told: string[] = [];

function report(line: string): void {
    console.log(line);
    const summary = process.env.GITHUB_STEP_SUMMARY;
    if (summary) appendFileSync(summary, `${line}\n`);
}

/** The tick drawn under the row that says `body` on the sender's page. */
async function tickOf(row: Locator): Promise<Tick> {
    for (const [tick, label] of LABELS)
        if ((await row.getByRole("button", { name: label, exact: true }).count()) > 0) return tick;
    return "none";
}

/**
 * Watch the sender's tick under `body` until it is `wanted` (read counts as
 * delivered too), and answer every tick it showed on the way, in order.
 */
async function ticksUntil(page: Page, body: string, wanted: "delivered" | "read"): Promise<Tick[]> {
    const row = session.rowWith(page, body).first();
    const shown: Tick[] = [];
    const deadline = Date.now() + TICK_BUDGET_MS;
    for (;;) {
        const tick = await tickOf(row);
        if (shown[shown.length - 1] !== tick) shown.push(tick);
        if (tick === wanted || (wanted === "delivered" && tick === "read")) return shown;
        if (Date.now() > deadline) return shown;
        await page.waitForTimeout(200);
    }
}

/**
 * Load a conversation and wait until the page is on the live stream. A sealed
 * message's second tick is said by the device that opens it, and a page opens
 * one only when its stream tells it one arrived: a message sent while the
 * reloaded page is still connecting is never announced to it, and stays at one
 * tick however long the test waits. The stream's headers reach the browser with
 * its first write, which the route makes once it is subscribed.
 */
async function openLive(page: Page, channelId: string): Promise<void> {
    const live = page.waitForResponse(
        (answer) => new URL(answer.url()).pathname === "/api/chat/stream" && answer.ok(),
        { timeout: 60_000 }
    );
    await session.openChat(page, channelId);
    await live;
}

beforeAll(async () => {
    mkdirSync(ARTIFACTS, { recursive: true });
    browser = await chromium.launch({ headless: true, args: ["--mute-audio"] });
    const desk = await session.personContext(browser);
    const phone = await session.phoneContext(browser);
    for (const context of [desk, phone]) {
        await context.tracing.start({ screenshots: true, snapshots: true });
        contexts.push(context);
    }
    phone.on("requestfinished", (request) => {
        const path = new URL(request.url()).pathname;
        if (path !== "/api/chat/delivered" && !/^\/api\/chat\/channels\/[^/]+\/read$/.test(path))
            return;
        void request
            .response()
            .then((answer) =>
                told.push(
                    `${new Date().toISOString()} ${path} ${request.postData() ?? ""} -> ${answer?.status() ?? "no answer"}`
                )
            );
    });
    pages.kai = await session.signIn(desk, "kai");
    pages.phone = await session.signIn(phone, "lea");
}, 180_000);

afterEach(async (context) => {
    if (context.task.result?.state !== "fail") return;
    const name = context.task.name.replace(/[^a-z0-9]+/gi, "-").slice(0, 60);
    for (const [who, page] of Object.entries(pages)) {
        if (!page || page.isClosed()) continue;
        await page
            .screenshot({ path: join(ARTIFACTS, `${name}-${who}.png`), fullPage: true })
            .catch(() => {});
    }
});

afterAll(async () => {
    report(
        `### What Lea's phone told the server\n\n${told.map((line) => `- ${line}`).join("\n") || "- nothing"}`
    );
    for (const [index, context] of contexts.entries()) {
        await context.tracing
            .stop({ path: join(ARTIFACTS, `receipts-trace-${index}.zip`) })
            .catch(() => {});
        await context.close().catch(() => {});
    }
    await browser?.close();
}, 120_000);

describe("ticks reach the sender's open page", () => {
    for (const chat of ["plain", "sealed"] as const satisfies readonly Chat[]) {
        const other: Chat = chat === "plain" ? "sealed" : "plain";

        it(`${chat}: delivered while Lea is in another conversation, then read when she opens it`, async () => {
            const kai = pages.kai!;
            const lea = pages.phone!;
            // Both in it first: a sealed conversation sets itself up on the first message (keys, group).
            await session.openChat(kai, CHATS[chat]);
            await session.openChat(lea, CHATS[chat]);
            const warm = session.tag(`r-${chat}-warm`);
            await session.send(kai, warm);
            await session.seen(lea, warm, 60_000);

            await openLive(lea, CHATS[other]);
            const body = session.tag(`r-${chat}-away`);
            await session.send(kai, body);
            await session.seen(kai, body, 30_000);
            const delivered = await ticksUntil(kai, body, "delivered");
            report(`${chat}, Lea elsewhere: ${delivered.join(" -> ")}`);
            expect(
                delivered.at(-1),
                `${chat}: Kai's ticks while Lea was elsewhere: ${delivered.join(" -> ")}`
            ).toBe("delivered");

            await session.switchChat(lea, CHATS[chat], body);
            const read = await ticksUntil(kai, body, "read");
            report(`${chat}, Lea opens it: ${read.join(" -> ")}`);
            expect(
                read.at(-1),
                `${chat}: Kai's ticks once Lea opened it: ${read.join(" -> ")}`
            ).toBe("read");
        }, 300_000);

        it(`${chat}: read when it lands in the conversation Lea has open`, async () => {
            const kai = pages.kai!;
            const lea = pages.phone!;
            const body = session.tag(`r-${chat}-open`);
            await session.send(kai, body);
            await session.seen(lea, body, 30_000);
            const read = await ticksUntil(kai, body, "read");
            report(`${chat}, Lea in it: ${read.join(" -> ")}`);
            expect(
                read.at(-1),
                `${chat}: Kai's ticks with Lea in the conversation: ${read.join(" -> ")}`
            ).toBe("read");
        }, 300_000);

        it(`${chat}: read when the app opens it from cold, with no window focus`, async () => {
            const kai = pages.kai!;
            // Lea closes the app: nothing of hers is open while Kai writes.
            await pages.phone!.goto("about:blank");
            const body = session.tag(`r-${chat}-cold`);
            await session.send(kai, body);
            await session.seen(kai, body, 30_000);

            // The app's webview: the page loads the conversation itself, as a tapped notice
            // does, and `document.hasFocus()` never says yes.
            const webview =
                pages.webview ?? (pages.webview = await pages.phone!.context().newPage());
            await webview.addInitScript(() => {
                Document.prototype.hasFocus = () => false;
            });
            await session.openChat(webview, CHATS[chat]);
            await session.seen(webview, body, 60_000);
            const read = await ticksUntil(kai, body, "read");
            report(`${chat}, the app opens it cold: ${read.join(" -> ")}`);
            await webview.goto("about:blank");
            expect(
                read.at(-1),
                `${chat}: Kai's ticks once the app opened it: ${read.join(" -> ")}`
            ).toBe("read");
        }, 300_000);
    }
});
