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
 * Every computer of the account is told of the phone once, on its
 * notification bell: the phone's sign-in alert, naming its system and opening
 * on Account > Sessions where it is signed out. Being handed the key adds
 * nothing to it in convenient mode - no rewrite, no "New device added" notice
 * (BUG-0313, BUG-0318).
 *
 * - Convenient (the default): the phone opens the history with nothing typed
 *   and never shows the "locked" line with its Unlock (BUG-0307), both of the
 *   account's computers have the one alert - not only the one that answered -
 *   and signing the phone out from where that alert leads cuts it off.
 * - Convenient with no other device open: the phone says the history opens by
 *   itself once one is, and it does the moment the computer opens any page -
 *   not only chat - with nothing pressed on either (BUG-0307); the alert is on
 *   the computer's bell when it comes back.
 * - Strict: the bell says a device waits for approval, and nothing reaches the
 *   phone on its own; the computer asks, shows the same code the phone shows in
 *   its unlock dialog and on Security, and the history opens once it is
 *   approved - the same alert then says the phone reads the encrypted chats.
 *   Going back to convenient asks first.
 */

import { join } from "node:path";
import * as server from "./support/server";
import * as session from "./support/session";
import { appendFileSync, mkdirSync } from "node:fs";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type BrowserContext, type Locator, type Page } from "playwright";

const WORDS = {
    locked: session.text("chatKeyNotice.missingBody"),
    waiting: session.text("chatKeyNotice.waitingBody"),
    noKey: session.text(
        "messageList.sealedNoKey",
        "Your chat key is not on this device, so this message cannot open here yet."
    ),
    title: session.securityText("deviceTrust.title"),
    convenient: session.securityText("deviceTrust.convenient"),
    strict: session.securityText("deviceTrust.strict"),
    /** The retired notice's title (BUG-0318), still watched for so it cannot come back unnoticed. */
    added: "New device added",
    approveTitle: session.securityText("deviceTrust.approveTitle"),
    approve: session.securityText("deviceTrust.approve"),
    confirmTitle: session.securityText("deviceTrust.confirmTitle"),
    confirmAction: session.securityText("deviceTrust.confirmAction"),
    signOutTitle: session.securityText("sessions.revoke.title"),
    signOutConfirm: session.securityText("sessions.revoke.confirm"),
    /** The bell's alert for the phone in convenient mode: its sign-in alert, left as it was (BUG-0318). */
    phoneSignedIn: session.noticeText("session.opened"),
    /** Its sign-in alert rewritten once a strict approval let it in. */
    phoneAdded: session.noticeText("security.key_device_added"),
    /** The same alert in strict mode, until somebody approves the device. */
    phoneWaiting: session.noticeText("security.key_device_waiting")
};

/** What every notice about the phone says, and no computer here shares: its system. */
const PHONE_SYSTEM = "Android";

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
    const context = phone
        ? await session.phoneContext(browser)
        : await session.personContext(browser);
    await context.tracing.start({ screenshots: true, snapshots: true });
    // The first-run tour offer is a toast that stays until answered, over the header and its bell:
    // marked as already offered for every seeded account, as a returning browser has it.
    await context.addInitScript((ids: string[]) => {
        for (const id of ids) window.localStorage.setItem(`polaris.tour.overview.${id}`, "1");
    }, Object.values(seed.users));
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
                if (line.textContent?.includes(watched))
                    (window as unknown as { __polarisSaw?: boolean }).__polarisSaw = true;
        };
        new MutationObserver(flag).observe(document, {
            childList: true,
            subtree: true,
            characterData: true
        });
    }, words);
}

const sawWords = (page: Page) =>
    page.evaluate(() => (window as unknown as { __polarisSaw?: boolean }).__polarisSaw === true);

/**
 * Remember, on every page of `context`, whether the separate "New device
 * added" notice (its own `role="status"` box, labeled with that title) ever
 * showed - even for a moment between two looks of the test. Read with
 * `sawAddedNotice`. With the alert on the bell it must never show (BUG-0313).
 */
async function watchAddedNotice(context: BrowserContext): Promise<void> {
    await context.addInitScript((title: string) => {
        const flag = () => {
            for (const box of document.querySelectorAll('[role="status"]'))
                if (box.getAttribute("aria-label") === title)
                    (window as unknown as { __polarisAddedNotice?: boolean }).__polarisAddedNotice =
                        true;
        };
        new MutationObserver(flag).observe(document, { childList: true, subtree: true });
    }, WORDS.added);
}

const sawAddedNotice = (page: Page) =>
    page.evaluate(
        () =>
            (window as unknown as { __polarisAddedNotice?: boolean }).__polarisAddedNotice === true
    );

/** The separate "New device added" notice about the phone, where it shows. */
const addedPhone = (page: Page) =>
    page.getByRole("status", { name: WORDS.added }).filter({ hasText: PHONE_SYSTEM });

/**
 * The account's one alert about the phone on this computer's bell: the
 * server holds exactly one notice whose message says the phone's system,
 * titled `title`, and the bell lists exactly that row - found by the notice
 * it is, never by opening the rows one by one, since the sign-in title is
 * shared with the computers' own sign-ins (BUG-0318) and opening a row marks
 * it read (BUG-0329). Opened, it says the phone's system and offers the
 * sessions page. Leaves the bell open on it, and answers that link.
 */
async function phoneOnBell(
    page: Page,
    userId: string,
    title = WORDS.phoneSignedIn
): Promise<Locator> {
    let id = "";
    await expect
        .poll(
            async () => {
                const notices = await server.noticeIdsNaming(userId, PHONE_SYSTEM);
                id = notices.length === 1 ? notices[0]!.id : "";
                return notices.map((notice) => notice.title);
            },
            { timeout: HANDOVER_BUDGET_MS, message: "the account's notices about the phone" }
        )
        .toEqual([title]);
    let menu: Locator | undefined;
    const row = () => session.bellRows(menu!, title).and(page.locator(`[data-notice-id="${id}"]`));
    await expect
        .poll(
            async () => {
                menu = await session.openBell(page);
                const rows = await row().count();
                if (rows !== 1) await session.closeBell(page);
                return rows;
            },
            {
                timeout: HANDOVER_BUDGET_MS,
                interval: 2_000,
                message: `the "${title}" row about the phone on the bell`
            }
        )
        .toBe(1);
    await row().click();
    await expect
        .poll(() => row().getAttribute("aria-expanded"), {
            timeout: 10_000,
            message: "the alert opened in place"
        })
        .toBe("true");
    const detail = page.locator(`[id="${await row().getAttribute("aria-controls")}"]`);
    await expect
        .poll(() => detail.innerText(), { timeout: 10_000, message: "the alert's message" })
        .toContain(PHONE_SYSTEM);
    const link = menu!.locator('a[href="/account/sessions"]');
    await link.waitFor({ state: "visible", timeout: 10_000 });
    return link;
}

/**
 * The account was told of the phone once: one notice naming its system, with
 * `title` - no sign-in alert beside it, no second alert for the key - and no
 * computer showed the separate notice on top.
 */
async function toldOnce(userId: string, title: string, computers: readonly Page[]): Promise<void> {
    await expect
        .poll(() => server.noticesNaming(userId, PHONE_SYSTEM), {
            timeout: HANDOVER_BUDGET_MS,
            message: "the account's notices about the phone"
        })
        .toEqual([title]);
    // Long enough for a "New device added" notice to have been fetched and drawn.
    await computers[0]!.waitForTimeout(QUIET_MS);
    for (const page of computers) {
        expect(
            await sawAddedNotice(page),
            `"${WORDS.added}" shown on ${page.url()} beside the alert on the bell`
        ).toBe(false);
        expect(await addedPhone(page).count(), `"${WORDS.added}" on ${page.url()}`).toBe(0);
    }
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
    const option = page
        .getByRole("radiogroup", { name: WORDS.title })
        .getByRole("radio", { name: mode, exact: true });
    await expect
        .poll(
            async () =>
                (await option.getAttribute("aria-checked")) === "true" &&
                (await option.isEnabled()),
            { timeout: 30_000, message: `"${mode}" saved on Security` }
        )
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
        await page
            .screenshot({ path: join(ARTIFACTS, `trust-${name}-${label}.png`), fullPage: true })
            .catch(() => {});
    }
});

afterAll(async () => {
    for (const [index, context] of contexts.entries()) {
        await context.tracing
            .stop({ path: join(ARTIFACTS, `trace-trust-${index}.zip`) })
            .catch(() => {});
        await context.close().catch(() => {});
    }
    await browser?.close();
    await server.closeDatabase().catch(() => {});
}, 120_000);

describe("a new device of an account gets its key from the others", () => {
    it("convenient: the phone opens the history with nothing typed, the computers hear of it once on the bell, and signing it out there cuts it off", async () => {
        const channel = seed.channels.convenient;
        const tag = session.tag("tc");
        const history = [1, 2].map((n) => `${tag} before the phone ${n}`);

        const deskContext = await newContext(false);
        await watchAddedNotice(deskContext);
        const desk = await session.signIn(deskContext, "gus");
        pages.set("gus-desk", desk);
        await session.openChat(desk, channel);
        for (const body of history) {
            await session.send(desk, body);
            await session.seen(desk, body, 30_000);
        }
        // Not waited for on the server: the rows show at once while the sends still wait on the group
        // the first one makes, so the laptop can read the conversation before the last one is stored
        // and its stream reach it after. It still shows it - it reads again once its stream opens.

        // A second computer of the account, holding the key too, on a page before the phone signs in.
        const laptopContext = await newContext(false);
        await watchAddedNotice(laptopContext);
        const laptop = await session.signIn(laptopContext, "gus");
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
        report(
            `Convenient: the phone opened ${history.length} earlier message(s) ${Date.now() - started} ms after opening the chat.`
        );
        expect(await count(phone, WORDS.noKey), "rows still missing the key on the phone").toBe(0);
        expect(
            await sawWords(phone),
            `"${WORDS.locked}" shown on the phone while another device could hand the key over`
        ).toBe(false);

        // Both computers have the one alert, whichever of them handed the key over, and nothing on top of it.
        await phoneOnBell(laptop, seed.users.gus);
        await session.closeBell(laptop);
        await toldOnce(seed.users.gus, WORDS.phoneSignedIn, [desk, laptop]);
        // Reloaded, still none: "told" is the server's, not one page's memory.
        await desk.reload();
        await desk.waitForTimeout(QUIET_MS);
        expect(await sawAddedNotice(desk), `"${WORDS.added}" after a reload`).toBe(false);

        // Where the alert leads, the phone is signed out.
        const sessions = await phoneOnBell(desk, seed.users.gus);
        await sessions.click();
        await desk.waitForURL((url) => url.pathname === "/account/sessions", { timeout: 30_000 });
        const signOut = desk.getByRole("button", {
            name: new RegExp(`^Sign .*${PHONE_SYSTEM}.* out$`)
        });
        await signOut.first().waitFor({ state: "visible", timeout: 30_000 });
        expect(await signOut.count(), "the phone's sessions on Account > Sessions").toBe(1);
        await signOut.click();
        const ask = desk.getByRole("dialog", { name: WORDS.signOutTitle });
        await ask.waitFor({ state: "visible", timeout: 30_000 });
        await ask.getByRole("button", { name: WORDS.signOutConfirm, exact: true }).click();
        // The phone's row by its markup, not its role: the "Confirm it is you" dialog hides the page
        // behind it from the accessibility tree, which reads as the button gone before anything was proved.
        // The innermost row only: each device is a row of its own holding its sessions' table, so the
        // device's row holds the phone's button too.
        const phoneRow = desk
            .locator("tr")
            .filter({
                has: desk.locator(`button[aria-label^="Sign "][aria-label*="${PHONE_SYSTEM}"]`)
            })
            .filter({ hasNot: desk.locator("tr") });
        await session.confirmItIsYou(desk, phoneRow);
        await phoneRow.waitFor({ state: "hidden", timeout: 30_000 });

        // Signed out: the phone's session is over, and the next page it loads is the sign-in.
        await expect
            .poll(
                async () => {
                    await phone.goto(`/chat/c/${channel}`);
                    return new URL(phone.url()).pathname;
                },
                { timeout: 30_000, message: "the removed phone's next page" }
            )
            .toMatch(/^\/oauth\/login/);
    }, 600_000);

    it("convenient, no other device open: the phone says it waits, and opens the history by itself once the computer opens any page", async () => {
        const channel = seed.channels.offline;
        const tag = session.tag("to");
        const history = [1, 2].map((n) => `${tag} before the phone ${n}`);

        // Kim's computer writes, then is closed: the account's only key is on a browser with no page open.
        const deskContext = await newContext(false);
        await watchAddedNotice(deskContext);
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
            .poll(() => server.messagesBy(channel, seed.users.kim), {
                timeout: 30_000,
                message: "Kim's messages stored on the server"
            })
            .toBeGreaterThanOrEqual(history.length);
        await desk.close();

        const phoneContext = await newContext(true);
        await watchWords(phoneContext, WORDS.locked);
        const phone = await session.signInWithoutChatKey(phoneContext, "kim");
        pages.set("kim-phone", phone);
        await session.openChat(phone, channel);
        await phone
            .getByRole("status")
            .filter({ hasText: WORDS.waiting })
            .first()
            .waitFor({ state: "visible", timeout: HANDOVER_BUDGET_MS });
        await phone.waitForTimeout(QUIET_MS);
        for (const body of history)
            expect(
                await count(phone, body),
                `"${body}" opened with no device of the account open`
            ).toBe(0);

        // The computer comes back on a page that is not chat: it answers there, and the phone opens with nothing pressed.
        const back = await deskContext.newPage();
        pages.set("kim-desk", back);
        const openedAt = Date.now();
        await back.goto("/account/security");
        for (const body of history) await session.seen(phone, body, HANDOVER_BUDGET_MS);
        report(
            `Convenient, nobody open: the phone opened ${history.length} earlier message(s) ${Date.now() - openedAt} ms after the computer opened a page.`
        );
        expect(await count(phone, WORDS.noKey), "rows still missing the key on the phone").toBe(0);
        expect(
            await phone.getByText(WORDS.waiting).count(),
            "the waiting line once the key arrived"
        ).toBe(0);
        expect(
            await sawWords(phone),
            `"${WORDS.locked}" shown on the phone while it waited for a device`
        ).toBe(false);
        // Told while nobody was looking, the computer finds the alert on its bell when it comes back.
        await phoneOnBell(back, seed.users.kim);
        await session.closeBell(back);
        await toldOnce(seed.users.kim, WORDS.phoneSignedIn, [back]);
    }, 600_000);

    it("strict: nothing reaches the phone until the computer approves it after the same code, and going back asks first", async () => {
        const channel = seed.channels.strict;
        const tag = session.tag("ts");
        const history = [1, 2].map((n) => `${tag} before the phone ${n}`);

        const deskContext = await newContext(false);
        await watchAddedNotice(deskContext);
        const desk = await session.signIn(deskContext, "ivo");
        pages.set("ivo-desk", desk);
        await chooseMode(desk, WORDS.strict);
        await expect
            .poll(
                () => desk.getByText(session.securityText("deviceTrust.strictDescription")).count(),
                { timeout: 30_000 }
            )
            .toBeGreaterThan(0);
        await settled(desk, WORDS.strict);
        await session.openChat(desk, channel);
        for (const body of history) {
            await session.send(desk, body);
            await session.seen(desk, body, 30_000);
        }

        const phone = await session.signInWithoutChatKey(await newContext(true), "ivo");
        pages.set("ivo-phone", phone);
        await session.openChat(phone, channel);
        await expect
            .poll(() => count(phone, WORDS.noKey), {
                timeout: HANDOVER_BUDGET_MS,
                message: "rows saying the key is missing"
            })
            .toBeGreaterThanOrEqual(history.length);

        // The phone shows its code in the unlock dialog.
        await phone
            .getByRole("status")
            .getByRole("button", { name: session.text("chatKeyNotice.unlock"), exact: true })
            .first()
            .click();
        const phoneCode = phone.getByTestId("handover-code").first();
        await phoneCode.waitFor({ state: "visible", timeout: HANDOVER_BUDGET_MS });
        await session.uxShot(phone, "device-trust-waiting-phone");
        const shown = (await phoneCode.innerText()).trim();
        expect(shown, "the phone's code").toMatch(/^\d{4} \d{4} \d{4}$/);

        // The computer asks instead of answering on its own, with the same code, and the account was told one waits.
        const ask = desk.getByRole("dialog", { name: WORDS.approveTitle });
        await ask.waitFor({ state: "visible", timeout: HANDOVER_BUDGET_MS });
        await session.uxShot(desk, "device-trust-approve-desktop");
        await expect
            .poll(() => server.noticesNaming(seed.users.ivo, PHONE_SYSTEM), {
                timeout: HANDOVER_BUDGET_MS,
                message: "the account's notices about the waiting phone"
            })
            .toEqual([WORDS.phoneWaiting]);

        // Security on the phone shows the same code: the request survives the page change.
        await phone.goto("/account/security#device-trust");
        const securityCode = phone.locator("#device-trust").getByTestId("handover-code");
        await securityCode.waitFor({ state: "visible", timeout: HANDOVER_BUDGET_MS });
        expect(
            (await securityCode.innerText()).trim(),
            "the code on the phone's Security page"
        ).toBe(shown);
        await session.openChat(phone, channel);

        await phone.waitForTimeout(QUIET_MS);
        for (const body of history)
            expect(await count(phone, body), `"${body}" opened before any approval`).toBe(0);
        expect(
            (await ask.getByTestId("handover-code").innerText()).trim(),
            "the computer's code"
        ).toBe(shown);
        const approvedAt = Date.now();
        await ask.getByRole("button", { name: WORDS.approve, exact: true }).click();
        await ask.waitFor({ state: "hidden", timeout: 30_000 });
        await session.uxShot(phone, "device-trust-approved-phone");

        for (const body of history) await session.seen(phone, body, HANDOVER_BUDGET_MS);
        report(
            `Strict: the phone opened ${history.length} earlier message(s) ${Date.now() - approvedAt} ms after the approval.`
        );

        // Approved, the same alert now says the phone reads the encrypted chats - no second one, nothing on top.
        await phoneOnBell(desk, seed.users.ivo, WORDS.phoneAdded);
        await session.closeBell(desk);
        await toldOnce(seed.users.ivo, WORDS.phoneAdded, [desk]);

        // Back to convenient: said first, and only then saved.
        await chooseMode(desk, WORDS.convenient);
        const confirm = desk.getByRole("dialog", { name: WORDS.confirmTitle });
        await confirm.waitFor({ state: "visible", timeout: 30_000 });
        await confirm.getByRole("button", { name: WORDS.confirmAction, exact: true }).click();
        await confirm.waitFor({ state: "hidden", timeout: 30_000 });
        await expect
            .poll(
                () =>
                    desk
                        .getByText(session.securityText("deviceTrust.convenientDescription"))
                        .count(),
                { timeout: 30_000 }
            )
            .toBeGreaterThan(0);
        await settled(desk, WORDS.convenient);
    }, 600_000);
});
