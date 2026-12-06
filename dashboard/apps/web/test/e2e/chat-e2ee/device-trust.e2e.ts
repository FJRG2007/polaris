/**
 * A new device of an account reaching its end-to-end key from the account's
 * other devices (docs/chat-e2ee-mls.md, "New devices of an account"), in both
 * device-trust modes, driven through the screens against a running dashboard
 * and PostgreSQL (.github/workflows/chat-e2ee-e2e.yml).
 *
 * The new device is a phone (Pixel 7: Android Chrome's agent and viewport, what
 * the Android app's webview runs) whose sign-in did not bring the key - the
 * password lock refused, as on a session from before it existed - so only the
 * hand-over can bring it. The other device is a desktop browser holding it.
 *
 * - Convenient (the default): the phone opens the history with nothing typed
 *   and never shows the "locked" line with its Unlock (BUG-0307). The account
 *   hears of the phone once, on the bell: its sign-in alert is rewritten to say
 *   it reads the encrypted chats, and no computer shows the separate corner
 *   notice on top of it (BUG-0313).
 * - Convenient with no other device open: the phone says the history opens by
 *   itself once one is, and it does the moment the computer opens any page -
 *   not only chat - with nothing pressed on either (BUG-0307).
 * - Strict: nothing reaches the phone on its own; the computer asks, shows the
 *   same code the phone shows in its unlock dialog and on Security, and the
 *   history opens once it is approved. Going back to convenient asks first.
 */

import { join } from "node:path";
import * as server from "./support/server";
import * as session from "./support/session";
import { appendFileSync, mkdirSync } from "node:fs";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";

const WORDS = {
    locked: session.text("chatKeyNotice.missingBody"),
    waiting: session.text("chatKeyNotice.waitingBody"),
    noKey: session.text("messageList.sealedNoKey", "Your chat key is not on this device, so this message cannot open here yet."),
    title: session.securityText("deviceTrust.title"),
    convenient: session.securityText("deviceTrust.convenient"),
    strict: session.securityText("deviceTrust.strict"),
    added: session.securityText("deviceTrust.addedTitle"),
    approveTitle: session.securityText("deviceTrust.approveTitle"),
    approve: session.securityText("deviceTrust.approve"),
    confirmTitle: session.securityText("deviceTrust.confirmTitle"),
    confirmAction: session.securityText("deviceTrust.confirmAction"),
    alertAdded: session.noticeText("security.key_device_added"),
    alertWaiting: session.noticeText("security.key_device_waiting")
};

/** How long a hand-over may take once both devices are on a page. */
const HANDOVER_BUDGET_MS = 45_000;
/** How long a strict account's phone is watched for a key that must not come on its own. */
const QUIET_MS = 8_000;

const ARTIFACTS = process.env.E2E_ARTIFACTS_DIR ?? join(process.cwd(), "e2e-artifacts");
const seed = session.readSeed();

let browser: Browser;
const contexts: BrowserContext[] = [];
const pages = new Map<string, Page>();

function report(line: string): void {
    console.log(line);
    const summary = process.env.GITHUB_STEP_SUMMARY;
    if (summary) appendFileSync(summary, `${line}\n`);
}

async function newContext(phone: boolean): Promise<BrowserContext> {
    const context = phone ? await session.phoneContext(browser) : await session.personContext(browser);
    await context.tracing.start({ screenshots: true, snapshots: true });
    contexts.push(context);
    return context;
}

const count = (page: Page, words: string) => session.rowWith(page, words).count();

/**
 * Remember, on every page of `context`, whether `words` ever showed in a line
 * of the page (`role="status"`) - even for a moment between two looks of the
 * test. Read with `sawWords`. Never the whole body's text: the page carries
 * its translations in the inline scripts of its payload, so every string of
 * the app is in `document.body.textContent` from the first paint.
 */
async function watchWords(context: BrowserContext, words: string): Promise<void> {
    await context.addInitScript((watched: string) => {
        const flag = () => {
            for (const line of document.querySelectorAll('[role="status"]'))
                if (line.textContent?.includes(watched)) (window as unknown as { __polarisSaw?: boolean }).__polarisSaw = true;
        };
        new MutationObserver(flag).observe(document, { childList: true, subtree: true, characterData: true });
    }, words);
}

const sawWords = (page: Page) => page.evaluate(() => (window as unknown as { __polarisSaw?: boolean }).__polarisSaw === true);

/** The corner "New device added" notice about the phone (named by its system, which no computer here shares). */
const addedPhone = (page: Page) => page.getByRole("status", { name: WORDS.added }).filter({ hasText: /Android/ });

/**
 * The phone was announced once, on the bell, and not again in a corner notice
 * of a computer (BUG-0313): the notice is only for a device whose alert never
 * reached the bell. `titles` are the alert's wordings that count.
 */
async function announcedOnce(userId: string, computers: readonly Page[], titles: readonly string[], exactly = true): Promise<void> {
    const rows = () => server.deviceAlertsOf(userId, titles);
    if (exactly) await expect.poll(rows, { timeout: HANDOVER_BUDGET_MS, message: "bell alerts announcing the phone" }).toBe(1);
    else await expect.poll(rows, { timeout: HANDOVER_BUDGET_MS, message: "bell alerts announcing the phone" }).toBeGreaterThanOrEqual(1);
    // Every computer has looked at the pending list by now (they poll it); the notice must not be there.
    await computers[0]!.waitForTimeout(QUIET_MS);
    for (const page of computers) expect(await addedPhone(page).count(), "the corner notice on top of the bell alert").toBe(0);
}

async function chooseMode(page: Page, mode: string): Promise<void> {
    await page.goto("/account/security#device-trust");
    const control = page.getByRole("radiogroup", { name: WORDS.title });
    await control.waitFor({ state: "visible", timeout: 60_000 });
    await control.getByRole("radio", { name: mode, exact: true }).click();
}

/**
 * Wait until the mode chosen on Security is saved, not only shown: the card
 * shows the choice at once and holds both options while it saves, so a page
 * left before then never sends it. Saved is the chosen option selected and
 * the options free again; a refusal puts the previous one back instead.
 */
async function settled(page: Page, mode: string): Promise<void> {
    const option = page.getByRole("radiogroup", { name: WORDS.title }).getByRole("radio", { name: mode, exact: true });
    await expect
        .poll(async () => (await option.getAttribute("aria-checked")) === "true" && (await option.isEnabled()), { timeout: 30_000, message: `"${mode}" saved on Security` })
        .toBe(true);
}

beforeAll(async () => {
    mkdirSync(ARTIFACTS, { recursive: true });
    browser = await chromium.launch({ headless: true, args: ["--mute-audio"] });
}, 120_000);

afterEach(async (context) => {
    if (context.task.result?.state !== "fail") return;
    const name = context.task.name.replace(/[^a-z0-9]+/gi, "-").slice(0, 60);
    for (const [label, page] of pages) {
        if (page.isClosed()) continue;
        await page.screenshot({ path: join(ARTIFACTS, `trust-${name}-${label}.png`), fullPage: true }).catch(() => {});
    }
});

afterAll(async () => {
    for (const [index, context] of contexts.entries()) {
        await context.tracing.stop({ path: join(ARTIFACTS, `trace-trust-${index}.zip`) }).catch(() => {});
        await context.close().catch(() => {});
    }
    await browser?.close();
    await server.closeDatabase().catch(() => {});
}, 120_000);

describe("a new device of an account gets its key from the others", () => {
    it("convenient: the phone opens the history with nothing typed, and the account hears of it once, on the bell", async () => {
        const channel = seed.channels.convenient;
        const tag = session.tag("tc");
        const history = [1, 2].map((n) => `${tag} before the phone ${n}`);

        const desk = await session.signIn(await newContext(false), "gus");
        pages.set("gus-desk", desk);
        await session.openChat(desk, channel);
        for (const body of history) {
            await session.send(desk, body);
            await session.seen(desk, body, 30_000);
        }

        // A second computer of the account, holding the key too, on a page before the phone signs in.
        const laptop = await session.signIn(await newContext(false), "gus");
        pages.set("gus-laptop", laptop);
        await session.openChat(laptop, channel);
        for (const body of history) await session.seen(laptop, body, 30_000);

        const phoneContext = await newContext(true);
        await watchWords(phoneContext, WORDS.locked);
        const phone = await session.signInWithoutChatKey(phoneContext, "gus");
        pages.set("gus-phone", phone);
        const started = Date.now();
        await session.openChat(phone, channel);
        for (const body of history) await session.seen(phone, body, HANDOVER_BUDGET_MS);
        report(`Convenient: the phone opened ${history.length} earlier message(s) ${Date.now() - started} ms after opening the chat.`);
        expect(await count(phone, WORDS.noKey), "rows still missing the key on the phone").toBe(0);
        expect(await sawWords(phone), `"${WORDS.locked}" shown on the phone while another device could hand the key over`).toBe(false);

        // One alert on the bell, however many computers answered, and no corner notice on either.
        await announcedOnce(seed.users.gus, [desk, laptop], [WORDS.alertAdded]);
        // Reloaded, still none: "announced" is the server's, not one page's memory.
        await desk.reload();
        await desk.waitForTimeout(QUIET_MS);
        expect(await addedPhone(desk).count(), "the corner notice after a reload").toBe(0);
    }, 600_000);

    it("convenient, no other device open: the phone says it waits, and opens the history by itself once the computer opens any page", async () => {
        const channel = seed.channels.offline;
        const tag = session.tag("to");
        const history = [1, 2].map((n) => `${tag} before the phone ${n}`);

        // Kim's computer writes, then is closed: the account's only key is on a browser with no page open.
        const deskContext = await newContext(false);
        const desk = await session.signIn(deskContext, "kim");
        pages.set("kim-desk", desk);
        await session.openChat(desk, channel);
        for (const body of history) {
            await session.send(desk, body);
            await session.seen(desk, body, 30_000);
        }
        // Closed only once they reached the server: the rows show at once, while the sends still wait
        // on the group the first one makes, and a closed page never sends them.
        await expect
            .poll(() => server.messagesBy(channel, seed.users.kim), { timeout: 30_000, message: "Kim's messages stored on the server" })
            .toBeGreaterThanOrEqual(history.length);
        await desk.close();

        const phoneContext = await newContext(true);
        await watchWords(phoneContext, WORDS.locked);
        const phone = await session.signInWithoutChatKey(phoneContext, "kim");
        pages.set("kim-phone", phone);
        await session.openChat(phone, channel);
        await phone.getByRole("status").filter({ hasText: WORDS.waiting }).first().waitFor({ state: "visible", timeout: HANDOVER_BUDGET_MS });
        await phone.waitForTimeout(QUIET_MS);
        for (const body of history) expect(await count(phone, body), `"${body}" opened with no device of the account open`).toBe(0);

        // The computer comes back on a page that is not chat: it answers there, and the phone opens with nothing pressed.
        const back = await deskContext.newPage();
        pages.set("kim-desk", back);
        const openedAt = Date.now();
        await back.goto("/account/security");
        for (const body of history) await session.seen(phone, body, HANDOVER_BUDGET_MS);
        report(`Convenient, nobody open: the phone opened ${history.length} earlier message(s) ${Date.now() - openedAt} ms after the computer opened a page.`);
        expect(await count(phone, WORDS.noKey), "rows still missing the key on the phone").toBe(0);
        expect(await phone.getByText(WORDS.waiting).count(), "the waiting line once the key arrived").toBe(0);
        expect(await sawWords(phone), `"${WORDS.locked}" shown on the phone while it waited for a device`).toBe(false);
        await announcedOnce(seed.users.kim, [back], [WORDS.alertAdded]);
    }, 600_000);

    it("strict: nothing reaches the phone until the computer approves it after the same code, and going back asks first", async () => {
        const channel = seed.channels.strict;
        const tag = session.tag("ts");
        const history = [1, 2].map((n) => `${tag} before the phone ${n}`);

        const desk = await session.signIn(await newContext(false), "ivo");
        pages.set("ivo-desk", desk);
        await chooseMode(desk, WORDS.strict);
        await expect.poll(() => desk.getByText(session.securityText("deviceTrust.strictDescription")).count(), { timeout: 30_000 }).toBeGreaterThan(0);
        await settled(desk, WORDS.strict);
        await session.openChat(desk, channel);
        for (const body of history) {
            await session.send(desk, body);
            await session.seen(desk, body, 30_000);
        }

        const phone = await session.signInWithoutChatKey(await newContext(true), "ivo");
        pages.set("ivo-phone", phone);
        await session.openChat(phone, channel);
        await expect.poll(() => count(phone, WORDS.noKey), { timeout: HANDOVER_BUDGET_MS, message: "rows saying the key is missing" }).toBeGreaterThanOrEqual(history.length);

        // The phone shows its code in the unlock dialog.
        await phone.getByRole("status").getByRole("button", { name: session.text("chatKeyNotice.unlock"), exact: true }).first().click();
        const phoneCode = phone.getByTestId("handover-code").first();
        await phoneCode.waitFor({ state: "visible", timeout: HANDOVER_BUDGET_MS });
        const shown = (await phoneCode.innerText()).trim();
        expect(shown, "the phone's code").toMatch(/^\d{4} \d{4} \d{4}$/);

        // The computer asks instead of answering on its own, with the same code.
        const ask = desk.getByRole("dialog", { name: WORDS.approveTitle });
        await ask.waitFor({ state: "visible", timeout: HANDOVER_BUDGET_MS });

        // Security on the phone shows the same code: the request survives the page change.
        await phone.goto("/account/security#device-trust");
        const securityCode = phone.locator("#device-trust").getByTestId("handover-code");
        await securityCode.waitFor({ state: "visible", timeout: HANDOVER_BUDGET_MS });
        expect((await securityCode.innerText()).trim(), "the code on the phone's Security page").toBe(shown);
        await session.openChat(phone, channel);

        await phone.waitForTimeout(QUIET_MS);
        for (const body of history) expect(await count(phone, body), `"${body}" opened before any approval`).toBe(0);
        expect((await ask.getByTestId("handover-code").innerText()).trim(), "the computer's code").toBe(shown);
        const approvedAt = Date.now();
        await ask.getByRole("button", { name: WORDS.approve, exact: true }).click();
        await ask.waitFor({ state: "hidden", timeout: 30_000 });

        for (const body of history) await session.seen(phone, body, HANDOVER_BUDGET_MS);
        report(`Strict: the phone opened ${history.length} earlier message(s) ${Date.now() - approvedAt} ms after the approval.`);

        // Strict alerts on the bell for each request it waits on; the corner notice stays away.
        await announcedOnce(seed.users.ivo, [desk], [WORDS.alertWaiting, WORDS.alertAdded], false);

        // Back to convenient: said first, and only then saved.
        await chooseMode(desk, WORDS.convenient);
        const confirm = desk.getByRole("dialog", { name: WORDS.confirmTitle });
        await confirm.waitFor({ state: "visible", timeout: 30_000 });
        await confirm.getByRole("button", { name: WORDS.confirmAction, exact: true }).click();
        await confirm.waitFor({ state: "hidden", timeout: 30_000 });
        await expect.poll(() => desk.getByText(session.securityText("deviceTrust.convenientDescription")).count(), { timeout: 30_000 }).toBeGreaterThan(0);
        await settled(desk, WORDS.convenient);
    }, 600_000);
});
