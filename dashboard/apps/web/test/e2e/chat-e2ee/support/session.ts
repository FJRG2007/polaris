/**
 * The pieces every sealed chat scenario shares: the seeded ids, the screen's
 * own English strings, signing a browser in through the real form, and the
 * few things a person does in a conversation - open it, write, send.
 *
 * Every locator is the label a person reads (the en-US message files), never
 * a class name, so a restyle does not break the test and a renamed label does.
 */

import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { mkdirSync, readFileSync } from "node:fs";
import { devices, type Browser, type BrowserContext, type Locator, type Page } from "playwright";

export const BASE_URL = process.env.E2E_BASE_URL ?? "http://127.0.0.1:3000";
const PASSWORD = process.env.E2E_PASSWORD ?? "";

export interface Seed {
    readonly users: Record<
        | "javier"
        | "demo"
        | "nova"
        | "iris"
        | "ada"
        | "ben"
        | "cleo"
        | "dax"
        | "eli"
        | "fay"
        | "gus"
        | "hana"
        | "ivo"
        | "june"
        | "kim"
        | "leo"
        | "kai"
        | "lea"
        | "mia"
        | "noa"
        | "oli"
        | "pia"
        | "rex"
        | "una"
        | "vic"
        | "wes"
        | "xia"
        | "yan"
        | "zoe"
        | "ari"
        | "cal"
        | "dan"
        | "eva"
        | "hal"
        | "tom"
        | "uma"
        | "ted"
        | "abe"
        | "bea",
        string
    >;
    readonly channels: Record<
        | "sealed"
        | "late"
        | "receipts"
        | "plain"
        | "switched"
        | "sealedGroup"
        | "keyLater"
        | "oldSession"
        | "together"
        | "convenient"
        | "strict"
        | "offline"
        | "receiptsSealed"
        | "receiptsPlain"
        | "lifecycle"
        | "trio"
        | "cut"
        | "lost"
        | "edgeGroup"
        | "call"
        | "edits"
        | "desktop"
        | "native",
        string
    >;
}

export function readSeed(): Seed {
    const file = process.env.E2E_SEED_FILE;
    if (!file) throw new Error("E2E_SEED_FILE is not set: run seed.mjs first");
    return JSON.parse(readFileSync(file, "utf8")) as Seed;
}

type Messages = Record<string, unknown>;
const messageFile = (namespace: string) =>
    JSON.parse(
        readFileSync(
            fileURLToPath(new URL(`../../../../messages/en-US/${namespace}.json`, import.meta.url)),
            "utf8"
        )
    ) as Messages;
const chatMessages = messageFile("chat");
const securityMessages = messageFile("accountSecurity");
const noticeMessages = messageFile("notices");
const componentMessages = messageFile("components");

function lookUp(messages: Messages, key: string): unknown {
    let node: unknown = messages;
    for (const part of key.split(".")) node = (node as Messages | undefined)?.[part];
    return node;
}

/**
 * One en-US chat string by its dotted key. `fallback` is for strings that only
 * exist once a fix lands (fix-e2ee-auto-keys adds the waiting line and the
 * encryption notice); it is the text that branch ships, so the assertion is
 * the same before and after the merge.
 */
export function text(key: string, fallback?: string): string {
    const node = lookUp(chatMessages, key);
    if (typeof node === "string") return node;
    if (fallback !== undefined) return fallback;
    throw new Error(`chat.${key} is not in messages/en-US/chat.json`);
}

/** One en-US Account > Security string by its dotted key. */
export function securityText(key: string): string {
    const node = lookUp(securityMessages, key);
    if (typeof node === "string") return node;
    throw new Error(`accountSecurity.${key} is not in messages/en-US/accountSecurity.json`);
}

/** One en-US bell alert string (notices.json) by its dotted key. */
export function noticeText(key: string): string {
    const node = lookUp(noticeMessages, key);
    if (typeof node === "string") return node;
    throw new Error(`notices.${key} is not in messages/en-US/notices.json`);
}

/** One en-US shared-component string (the bell, the sessions table, the proof dialog) by its dotted key. */
export function componentText(key: string): string {
    const node = lookUp(componentMessages, key);
    if (typeof node === "string") return node;
    throw new Error(`components.${key} is not in messages/en-US/components.json`);
}

/** A template's text up to its first placeholder, for a label that names something. */
export function prefix(key: string): string {
    return text(key).split("{")[0]!;
}

export const STRINGS = {
    send: text("sendButton.send"),
    moreWaysToSend: text("sendButton.moreWaysToSend"),
    sendOnce: text("sendButton.sendOnce"),
    notSent: text("errors.notSent"),
    waiting: text("messageList.sealedWaiting", "Waiting for this message. This may take a while."),
    sealingOn: text("messageList.sealingOn", "Messages in this chat are now end-to-end encrypted"),
    receiptRead: text("messageList.receipt.read"),
    receiptDelivered: text("messageList.receipt.delivered"),
    stateInfo: (label: string) => text("messageList.stateInfo").replace("{label}", label),
    moreForConversation: text("channelHeader.moreForThisConversation"),
    details: text("info.title"),
    encrypt: text("sealedPilot.encrypt"),
    encryptConfirm: text("sealedPilot.confirm")
};

/** A browser context of its own: its own cookies, storage and keys, as a second device would have. */
export async function personContext(browser: Browser): Promise<BrowserContext> {
    return browser.newContext({
        baseURL: BASE_URL,
        locale: "en-US",
        viewport: { width: 1440, height: 900 }
    });
}

/**
 * A phone: the Android app is a webview of this same page, so a phone-sized
 * Chromium with an Android user agent and touch is the device that app is.
 */
export async function phoneContext(browser: Browser): Promise<BrowserContext> {
    return browser.newContext({ ...devices["Pixel 7"], baseURL: BASE_URL, locale: "en-US" });
}

/**
 * Sign in through the form, but on a browser whose session predates the
 * account's chat key (BUG-0232): the end-to-end encryption steps a sign-in
 * runs - the password lock, and making or opening the account key - fail as
 * they did on a browser signed in before any of it existed, so the session is
 * made and the key never reaches this browser. The form falls back to the
 * plain password sign-in by itself. Back to normal before it answers, with the
 * page left on about:blank: the session is kept, and the next `openChat` is
 * the first time this browser runs the dashboard with its key routes open.
 */
export async function signInWithoutChatKey(
    context: BrowserContext,
    username: string
): Promise<Page> {
    const refuse = (route: import("playwright").Route) => route.abort("failed");
    await context.route("**/api/e2ee/sign-in", refuse);
    await context.route("**/api/e2ee/keys", refuse);
    try {
        const page = await signIn(context, username);
        // What the sign-in queued in the background (the adoption, the key) runs against the refusals too.
        await page.waitForTimeout(3_000);
        // Then off the dashboard until the scenario opens chat, so nothing on this
        // browser makes or fetches a key before the moment the scenario chooses.
        await page.goto("about:blank");
        return page;
    } finally {
        await context.unroute("**/api/e2ee/sign-in", refuse);
        await context.unroute("**/api/e2ee/keys", refuse);
    }
}

/**
 * Keep the account's other devices from handing this browser the account key
 * (docs/chat-e2ee-mls.md, "New devices of an account"): its requests for it
 * fail, as on a device whose others are all switched off. The scenarios that
 * cover a key missing on a device use it; device-trust.e2e.ts covers the
 * hand-over itself.
 */
export async function refuseHandover(context: BrowserContext): Promise<void> {
    await context.route("**/api/e2ee/keys", async (route) => {
        const op = (route.request().postDataJSON() as { op?: string } | null)?.op ?? "";
        if (op.startsWith("handover-")) await route.abort("failed");
        else await route.fallback();
    });
}

/**
 * Have this browser fail to make the account's first chat key, as a build from
 * before keys were made on opening chat did (BUG-0232: the sender's browser
 * sealed its first messages with no account key). Answers the undo.
 */
export async function refuseAccountKeyCreation(
    context: BrowserContext
): Promise<() => Promise<void>> {
    const handler = async (route: import("playwright").Route) => {
        let op: unknown;
        try {
            op = (route.request().postDataJSON() as { op?: unknown } | null)?.op;
        } catch {
            op = undefined;
        }
        if (op === "create-account-key")
            return route.fulfill({
                status: 503,
                contentType: "application/json",
                body: '{"error":"unavailable"}'
            });
        return route.continue();
    };
    await context.route("**/api/e2ee/keys", handler);
    return () => context.unroute("**/api/e2ee/keys", handler);
}

/** How many times a sign-in refused for too many attempts is tried before the scenario fails. */
const SIGN_IN_ATTEMPTS = 4;

/**
 * Sign in through the sign-in form, the way the owner did: a password sign-in
 * is also when the browser makes or opens the account's chat key, which a
 * sign-in through the API alone would skip.
 */
export async function signIn(context: BrowserContext, username: string): Promise<Page> {
    return signInOn(await context.newPage(), username);
}

/**
 * The same sign-in on a page that already exists and has no base address of
 * its own: the desktop app's window, the Android app's WebView.
 */
export async function signInOn(page: Page, username: string): Promise<Page> {
    if (!PASSWORD) throw new Error("E2E_PASSWORD is not set");
    for (let attempt = 1; ; attempt++) {
        await page.goto(`${BASE_URL}/oauth/login`);
        // The form is server-rendered, so it is on screen before React owns it. Filled and submitted
        // while the page is still hydrating (a busy runner), the words land in the inputs but never in
        // the form's state, the replayed submit sends nothing, and the page sits on the sign-in screen
        // until the wait below times out. Wait until React has attached its props to the submit button,
        // as it does to every element it hydrates.
        await page.waitForFunction(
            () => {
                const button = document.querySelector('form button[type="submit"]');
                return (
                    button !== null &&
                    Object.keys(button).some((key) => key.startsWith("__reactProps$"))
                );
            },
            undefined,
            { timeout: 60_000 }
        );
        await page.locator('input[autocomplete="username"]').fill(username);
        await page.locator('input[autocomplete="current-password"]').fill(PASSWORD);
        // Every browser here signs in from 127.0.0.1, and the sign-in limit counts by address: three
        // per ten seconds, the ten seconds running from the last one let through (better-auth's
        // `/sign-in/*` rule). Four devices signed in a few seconds apart - a phone and a computer for
        // each of two people - is the fourth refused, which no real person sharing an address with
        // nine browsers would meet. Refused, it waits as long as the answer says and signs in again.
        const limited = page
            .waitForResponse(
                (answer) =>
                    answer.status() === 429 &&
                    new URL(answer.url()).pathname.startsWith("/api/auth/sign-in/"),
                { timeout: 60_000 }
            )
            .catch(() => new Promise<never>(() => undefined));
        await page.locator('form button[type="submit"]').first().click();
        const refused = await Promise.race([
            limited,
            page
                .waitForURL((url) => !url.pathname.startsWith("/oauth/login"), { timeout: 60_000 })
                .then(() => null)
        ]);
        if (!refused) break;
        if (attempt >= SIGN_IN_ATTEMPTS)
            throw new Error(
                `${username} was refused sign-in ${attempt} times in a row for too many attempts`
            );
        const seconds = Number(refused.headers()["x-retry-after"] ?? "10");
        await page.waitForTimeout((Number.isFinite(seconds) ? seconds + 1 : 11) * 1_000);
    }
    if (new URL(page.url()).pathname.startsWith("/oauth/")) {
        throw new Error(
            `${username} signed in but was sent to ${page.url()} instead of the dashboard`
        );
    }
    return page;
}

/** Open a conversation and wait until its composer can be written in. */
export async function openChat(page: Page, channelId: string): Promise<void> {
    await page.goto(`${BASE_URL}/chat/c/${channelId}`);
    await composer(page).waitFor({ state: "visible", timeout: 60_000 });
}

/**
 * Move to a conversation from the list beside it, as a person does, without
 * loading the page again: what the open page already holds (keys, the group,
 * whether the conversation is sealed) stays warm. `shown` is a message known to
 * be in it, so the conversation on screen is the one asked for.
 */
export async function switchChat(page: Page, channelId: string, shown: string): Promise<void> {
    const path = `/chat/c/${channelId}`;
    if (new URL(page.url()).pathname !== path) {
        // A phone shows the list or a conversation, never both: back to the list first, as a person does.
        const link = page.locator(`a[href="${path}"]`).first();
        if (!(await link.isVisible()))
            await page.locator('a[data-swipe-back][href="/chat"]').first().click();
        await link.click();
        await page.waitForURL((url) => url.pathname === path, { timeout: 30_000 });
    }
    await rowWith(page, shown).first().waitFor({ state: "visible", timeout: 30_000 });
    await composer(page).waitFor({ state: "visible", timeout: 30_000 });
}

export function composer(page: Page): Locator {
    return page.locator('[contenteditable="true"]').first();
}

/** Write a message without sending it. */
export async function write(page: Page, body: string): Promise<void> {
    const editor = composer(page);
    await editor.click();
    await page.keyboard.type(body);
}

/** Write and send a message; answers the moment Send was pressed. */
export async function send(page: Page, body: string): Promise<number> {
    await write(page, body);
    const button = page.getByRole("button", { name: STRINGS.send, exact: true }).first();
    const pressed = Date.now();
    await button.click();
    return pressed;
}

/** The message rows of the open conversation (`id="message-<id>"` in message-list.tsx). */
export function rows(page: Page): Locator {
    return page.locator('li[id^="message-"]');
}

/** The rows that say `body` themselves: a reply that only quotes it is not one of them. */
export function rowWith(page: Page, body: string): Locator {
    return rows(page)
        .filter({ hasText: body })
        .filter({ hasNot: page.locator("[data-message-quote]", { hasText: body }) });
}

/**
 * Note the moment `body` first appears in a message row, from inside the page.
 *
 * `seen` answers when Playwright noticed, and Playwright looks again only every
 * 500 ms once a wait passes about 0.7 s, so every delivery it times falls into
 * a 1.0 s or a 1.5 s bucket. A MutationObserver runs on the change itself, and
 * is not slowed when the page is not the one in front. Call before sending;
 * `watched` answers the time it saw.
 */
export async function watchFor(page: Page, body: string): Promise<void> {
    await page.evaluate((text) => {
        const seen = ((window as unknown as { __seenAt?: Record<string, number> }).__seenAt ??= {});
        const look = () => {
            if (seen[text]) return true;
            for (const row of document.querySelectorAll('li[id^="message-"]')) {
                if (row.textContent?.includes(text)) {
                    seen[text] = Date.now();
                    return true;
                }
            }
            return false;
        };
        if (look()) return;
        const observer = new MutationObserver(() => {
            if (look()) observer.disconnect();
        });
        observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    }, body);
}

/** When `watchFor` saw `body` appear in this page. */
export async function watched(page: Page, body: string, timeout: number): Promise<number> {
    const handle = await page.waitForFunction(
        (text) =>
            (window as unknown as { __seenAt?: Record<string, number> }).__seenAt?.[text] ?? 0,
        body,
        { timeout, polling: 100 }
    );
    return Number(await handle.jsonValue());
}

/** Wait until a message's words are on screen; answers when they were seen. */
export async function seen(page: Page, body: string, timeout: number): Promise<number> {
    await rowWith(page, body).first().waitFor({ state: "visible", timeout });
    return Date.now();
}

/**
 * Every message row's text. A row that shows none of the words that may be in
 * it - its message, the waiting line, a notice - is an empty bubble.
 */
export async function emptyBubbles(page: Page, allowed: readonly string[]): Promise<string[]> {
    const texts = await rows(page).allInnerTexts();
    return texts.filter((row) => !allowed.some((words) => row.includes(words)));
}

/** A unique tag for one test's messages, so a row can only be the one it names. */
export function tag(scenario: string): string {
    return `${scenario}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function median(values: readonly number[]): number {
    const sorted = [...values].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

/** One request a page made: what it was and when it went out and came back (`Date.now()`). */
interface Traced {
    readonly what: string;
    readonly start: number;
    end: number | null;
}

/**
 * Note every request `page` makes, so a timed send can say where its time
 * went: which side was waiting, and on what (BUG-0224). An MLS request is
 * named by its `op`, a server action as `action`, anything else by its path;
 * the page's own scripts and pictures are left out.
 */
export function traceRequests(page: Page): (from: number, to: number) => string[] {
    const traced: Traced[] = [];
    const open = new Map<object, Traced>();
    page.on("request", (request) => {
        const url = new URL(request.url());
        if (
            url.pathname.startsWith("/_next/static") ||
            request.resourceType() === "image" ||
            request.resourceType() === "font"
        )
            return;
        let what = `${request.method()} ${url.pathname}`;
        if (url.pathname === "/api/e2ee/mls") {
            const op = (request.postDataJSON() as { op?: unknown } | null)?.op;
            what = `mls:${typeof op === "string" ? op : "?"}`;
        } else if (request.headers()["next-action"]) what = "action";
        const entry: Traced = { what, start: Date.now(), end: null };
        traced.push(entry);
        open.set(request, entry);
        if (traced.length > 2_000) traced.splice(0, 1_000);
    });
    const finish = (request: object) => {
        const entry = open.get(request);
        if (entry) entry.end = Date.now();
        open.delete(request);
    };
    page.on("requestfinished", finish);
    page.on("requestfailed", finish);
    return (from, to) =>
        traced
            .filter((entry) => entry.start >= from && entry.start <= to)
            .map(
                (entry) =>
                    `${entry.what} ${entry.start - from}-${entry.end === null ? "?" : entry.end - from}`
            );
}

/**
 * The top bar's notification bell, opened as a person does: one press, and
 * its menu of the latest notices. Answers the menu.
 */
export async function openBell(page: Page): Promise<Locator> {
    const menu = page.getByRole("menu", { name: componentText("bell.heading") });
    if (await menu.isVisible()) return menu;
    // "Notifications", or "Notifications (2 unread)": the label carries the count.
    const bell = page.getByRole("button", { name: /^Notifications( \(\d+ unread\))?$/ }).first();
    // Pressed again while it does not open: a page just loaded draws the bell before its handler
    // is attached, and that first press goes nowhere.
    const until = Date.now() + 30_000;
    for (;;) {
        await bell.click();
        const opened = await menu.waitFor({ state: "visible", timeout: 5_000 }).then(
            () => true,
            () => false
        );
        if (opened) return menu;
        if (Date.now() > until) throw new Error("the bell's menu did not open");
    }
}

/** The bell's menu closed again, the way it was opened. */
export async function closeBell(page: Page): Promise<void> {
    const menu = page.getByRole("menu", { name: componentText("bell.heading") });
    if (!(await menu.isVisible())) return;
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "hidden", timeout: 10_000 });
}

/** The rows of the open bell titled `title` - the row itself, not its "Mark as read" beside it. */
export function bellRows(menu: Locator, title: string): Locator {
    return menu.locator('[role="menuitem"][aria-expanded]').filter({ hasText: title });
}

/**
 * Answer "Confirm it is you" with the account's password if the screen asks
 * for it (Account > Sessions asks before signing a device out, unless a proof
 * from the last two minutes stands). `asked` is what leaves the screen once
 * the action ran with no proof asked. Answers whether it asked.
 */
export async function confirmItIsYou(page: Page, asked: Locator): Promise<boolean> {
    if (!PASSWORD) throw new Error("E2E_PASSWORD is not set");
    // Its own dialog, or asked in place inside the dialog that needed it (the key
    // rotation): either way a dialog that says the proof's title.
    const proof = page
        .getByRole("dialog")
        .filter({
            has: page.getByText(componentText("stepUp.gate.deviceSecurity.title"), { exact: true })
        })
        .last();
    // Whichever comes first; the other one's wait is settled too, so it never rejects unheard.
    const shown: boolean = await Promise.race([
        proof.waitFor({ state: "visible", timeout: 30_000 }).then(
            () => true,
            () => false
        ),
        asked.waitFor({ state: "hidden", timeout: 30_000 }).then(
            () => false,
            () => false
        )
    ]);
    // Asked in place, the button that asked goes as the proof comes: look once more.
    if (
        !shown &&
        !(await proof.waitFor({ state: "visible", timeout: 2_000 }).then(
            () => true,
            () => false
        ))
    )
        return false;
    await proof.locator('input[autocomplete="current-password"]').fill(PASSWORD);
    await proof
        .getByRole("button", { name: componentText("actions.confirm"), exact: true })
        .click();
    await proof
        .getByText(componentText("stepUp.gate.deviceSecurity.title"), { exact: true })
        .waitFor({ state: "hidden", timeout: 30_000 });
    return true;
}

/**
 * A frame of a screen as rendered, for the walk of the encrypted screens
 * (docs/e2ee-readiness.md, row 6). Kept with every run, passed or not, in the
 * `ux` folder of the run's artifacts.
 */
export async function uxShot(page: Page, name: string): Promise<void> {
    const folder = join(
        process.env.E2E_ARTIFACTS_DIR ?? join(process.cwd(), "e2e-artifacts"),
        "ux"
    );
    mkdirSync(folder, { recursive: true });
    await page.screenshot({ path: join(folder, `${name}.png`) }).catch(() => {});
}
