/**
 * Devices that come late to a sealed chat (BUG-0232).
 *
 * On the owner's Android phone every message of a sealed direct chat read
 * "Waiting for this message. This may take a while." for good. The sender had
 * sealed before their account had a chat key, the phone's session predated
 * the reader's key, and a new device of an account already in the group was
 * never let in until it sent something. No test covered that order of events,
 * and the screen hid it behind a wait that could not end. Each scenario below
 * is one part of that order, driven through the screens against a running
 * dashboard and PostgreSQL (.github/workflows/chat-e2ee-e2e.yml). The late
 * device is a phone: the Android app is a webview of this same page.
 *
 * Every scenario fails before the BUG-0232 fix (PR #1267): a device does not
 * join on opening, the key a sender held only on its browser is never passed
 * on, and a row without a key promises it is on its way.
 */

import { join } from "node:path";
import * as server from "./support/server";
import * as session from "./support/session";
import { appendFileSync, mkdirSync } from "node:fs";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";

const { STRINGS } = session;
const WORDS = {
    noKey: session.text("messageList.sealedNoKey", "Your chat key is not on this device, so this message cannot open here yet."),
    stuck: session.text("messageList.sealedStuck", "This message has not opened here"),
    keyMissing: session.text("chatKeyNotice.missingBody", "Earlier messages are locked on this device.")
};

/** How long a device has to open what reached it. */
const LATE_BUDGET_MS = 60_000;
/**
 * How long a message may take to open on every device once whatever unblocks
 * it has happened: a send, a key arriving (BUG-0259). A row that waits for a
 * timer instead - the stuck bound, a throttled ask for keys - takes 20 s to a
 * minute and fails this, where `LATE_BUDGET_MS` alone let it through.
 */
const LIVE_BUDGET_MS = 15_000;
/**
 * How long a waiting row has to turn stuck and be reported: the bound in
 * sealed-chat.ts (`STUCK_AFTER_MS`, one minute) and as long again for the
 * report to reach the server's log.
 */
const STUCK_BUDGET_MS = 120_000;
/** How long after the joins a stray extra commit is looked for. */
const SETTLE_MS = 10_000;

const ARTIFACTS = process.env.E2E_ARTIFACTS_DIR ?? join(process.cwd(), "e2e-artifacts");
const seed = session.readSeed();

let browser: Browser;
const contexts: BrowserContext[] = [];
const pages = new Map<string, Page>();

interface DeviceKind {
    /** A phone-sized Android browser rather than a desktop one. */
    readonly phone?: boolean;
    /** Signed in by a session that predates the account's chat key (`signInWithoutChatKey`). */
    readonly keyless?: boolean;
}

async function newContext(phone = false): Promise<BrowserContext> {
    const context = phone ? await session.phoneContext(browser) : await session.personContext(browser);
    await context.tracing.start({ screenshots: true, snapshots: true });
    contexts.push(context);
    return context;
}

/** A signed-in browser of one account: each is a device of its own, with its own storage and keys. */
async function device(name: string, username: keyof typeof seed.users, kind: DeviceKind = {}): Promise<Page> {
    const context = await newContext(kind.phone);
    // A device late to its key stays without it here: the account's other devices would hand it over
    // (device-trust.e2e.ts), and what these scenarios cover is a device none of them answers.
    if (kind.keyless) await session.refuseHandover(context);
    const page = kind.keyless ? await session.signInWithoutChatKey(context, username) : await session.signIn(context, username);
    pages.set(name, page);
    return page;
}

function report(line: string): void {
    console.log(line);
    const summary = process.env.GITHUB_STEP_SUMMARY;
    if (summary) appendFileSync(summary, `${line}\n`);
}

const count = (page: Page, words: string) => session.rowWith(page, words).count();

/** Each of `bodies` opens on `page` within `LIVE_BUDGET_MS` of `since`; reported either way. */
async function seenLive(page: Page, label: string, bodies: readonly string[], since: number): Promise<void> {
    for (const body of bodies) await session.seen(page, body, LATE_BUDGET_MS);
    const took = Date.now() - since;
    report(`${label}: ${bodies.length} message(s) open ${took} ms after what unblocks them.`);
    expect(took, `${label}: how long the messages took to open (BUG-0259)`).toBeLessThan(LIVE_BUDGET_MS);
}

/**
 * The device lacks the account's chat key: none of `bodies` opens, each row
 * says the key is missing rather than that it is on its way, and the
 * conversation says what is missing and how to get it.
 */
async function expectKeyMissing(page: Page, bodies: readonly string[]): Promise<void> {
    await expect.poll(() => count(page, WORDS.noKey), { timeout: LATE_BUDGET_MS, message: "rows saying the chat key is missing" }).toBeGreaterThanOrEqual(bodies.length);
    expect(await count(page, STRINGS.waiting), `"${STRINGS.waiting}" on a device that can never get the key by waiting`).toBe(0);
    for (const body of bodies) expect(await count(page, body), `"${body}" opened without the key`).toBe(0);
    await page.getByText(WORDS.keyMissing, { exact: false }).first().waitFor({ state: "visible", timeout: 15_000 });
}

/** The server's log names the account and conversation whose rows are stuck on a device, with no message in it. */
async function expectStuckLogged(userId: string, channelId: string, holdsAccountKey: boolean, bodies: readonly string[]): Promise<void> {
    if (server.serverLog() === null) {
        report(`Stuck report for ${channelId}: the server log is not kept in this run, not checked.`);
        return;
    }
    const line = () =>
        (server.serverLog() ?? "").split("\n").find((entry) => entry.includes("stuck on a device") && entry.includes(`account=${userId} conversation=${channelId}`)) ?? "";
    await expect.poll(line, { timeout: STUCK_BUDGET_MS, message: "the server's line about stuck messages" }).toContain(`holdsAccountKey=${holdsAccountKey}`);
    for (const body of bodies) expect(line(), "a message's words in the server log").not.toContain(body);
}

/** A recovery kit made on a browser that holds the key; answers the code it shows once. */
async function createRecoveryKit(page: Page): Promise<string> {
    await page.goto("/account/security");
    await page.getByRole("button", { name: session.securityText("recoveryKit.create"), exact: true }).first().click();
    const dialog = page.getByRole("dialog", { name: session.securityText("recoveryKit.shownTitle") });
    await dialog.waitFor({ state: "visible", timeout: 30_000 });
    const lines = (await dialog.innerText()).split("\n").map((entry) => entry.trim());
    const code = lines.find((entry) => /^[0-9A-Z]+(-[0-9A-Z]+)+$/.test(entry) && entry.replace(/-/g, "").length === 32);
    expect(code, "the recovery code in the kit").toBeTruthy();
    await dialog.getByRole("button", { name: session.securityText("recoveryKit.done"), exact: true }).click();
    return code!;
}

/**
 * Bring the account's key to a browser with the recovery code, from the
 * conversation itself (BUG-0295): the missing-key line's Unlock opens the
 * dialog in place, and nothing navigates away from the chat.
 */
async function restoreWithCode(page: Page, channel: string, code: string): Promise<void> {
    await session.openChat(page, channel);
    await page.getByRole("status").getByRole("button", { name: session.text("chatKeyNotice.unlock"), exact: true }).first().click();
    const dialog = page.getByRole("dialog", { name: session.text("chatKeyNotice.unlockTitle") });
    const toCode = dialog.getByRole("button", { name: session.text("chatKeyNotice.useCode"), exact: true });
    const field = dialog.getByLabel(session.text("chatKeyNotice.codeLabel"));
    // The account may have a password lock too, which is offered first.
    await field.or(toCode).first().waitFor({ state: "visible", timeout: LATE_BUDGET_MS });
    if (await toCode.count()) await toCode.click();
    await field.fill(code);
    await dialog.getByRole("button", { name: session.text("chatKeyNotice.unlock"), exact: true }).click();
    await dialog.waitFor({ state: "hidden", timeout: LATE_BUDGET_MS });
    expect(new URL(page.url()).pathname, "the unlock stays in the conversation").toContain("/chat");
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
        await page.screenshot({ path: join(ARTIFACTS, `late-${name}-${label}.png`), fullPage: true }).catch(() => {});
    }
});

afterAll(async () => {
    for (const [index, context] of contexts.entries()) {
        await context.tracing.stop({ path: join(ARTIFACTS, `trace-late-${index}.zip`) }).catch(() => {});
        await context.close().catch(() => {});
    }
    await browser?.close();
    await server.closeDatabase().catch(() => {});
}, 120_000);

describe("devices late to a sealed chat (BUG-0232)", () => {
    it("a. sealed before the sender had a chat key: later devices open what follows, and the history once the key reaches them", async () => {
        const channel = seed.channels.keyLater;
        const tag = session.tag("la");
        const history = [1, 2].map((n) => `${tag} before the key ${n}`);

        // Both phones were signed in before either account had a chat key, and left alone since.
        const adaPhone = await device("ada-phone", "ada", { phone: true, keyless: true });
        const benPhone = await device("ben-phone", "ben", { phone: true, keyless: true });

        // Ada's computer seals her first messages before her account has a key: a build
        // that did not make one yet, and a session that never typed the password into it.
        const adaContext = await newContext();
        const allowKeys = await session.refuseAccountKeyCreation(adaContext);
        let adaDesk = await session.signInWithoutChatKey(adaContext, "ada");
        pages.set("ada-desk", adaDesk);
        await session.openChat(adaDesk, channel);
        for (const body of history) {
            await session.send(adaDesk, body);
            await session.seen(adaDesk, body, 30_000);
        }
        expect(await adaDesk.getByText(STRINGS.notSent).count(), `"${STRINGS.notSent}" on Ada's computer`).toBe(0);
        // Closed only once they reached the server: her rows show at once, while the sends
        // still wait on the group her first one makes, and a closed page never sends them.
        await expect
            .poll(() => server.messagesBy(channel, seed.users.ada), { timeout: 30_000, message: "Ada's messages stored on the server" })
            .toBeGreaterThanOrEqual(history.length);
        await adaDesk.close();
        await allowKeys();

        // Ben's computer opens the chat while Ada's is closed: the key to her messages is
        // only on her browser. The rows wait, and past the bound they say why instead.
        const benDesk = await device("ben-desk", "ben");
        await session.openChat(benDesk, channel);
        await expect.poll(() => count(benDesk, WORDS.stuck), { timeout: STUCK_BUDGET_MS, message: "rows saying why they have not opened" }).toBe(history.length);
        expect(await count(benDesk, STRINGS.waiting), "rows still promising a wait past the bound").toBe(0);
        await expectStuckLogged(seed.users.ben, channel, true, history);

        // Ada's computer comes back with a build that makes keys and writes again: her key is
        // made there, and what she sealed before reaches Ben.
        adaDesk = await adaContext.newPage();
        pages.set("ada-desk", adaDesk);
        await session.openChat(adaDesk, channel);
        const back = `${tag} back with a key`;
        await seenLive(benDesk, "Ben's computer, once Ada's has the key", [...history, back], await session.send(adaDesk, back));
        expect(await count(benDesk, WORDS.stuck), "rows still stuck once the key arrived").toBe(0);

        // The phones open the chat now: they join it, and say the key is missing for what came before.
        for (const phone of [adaPhone, benPhone]) {
            await session.openChat(phone, channel);
            await expectKeyMissing(phone, [...history, back]);
        }
        const fresh = `${tag} after the phones opened it`;
        const sentAt = await session.send(adaDesk, fresh);
        for (const [label, page] of [
            ["Ada's phone", adaPhone],
            ["Ben's phone", benPhone],
            ["Ben's computer", benDesk]
        ] as const)
            await seenLive(page, `${label}, a message sent after the phones joined`, [fresh], sentAt);
        for (const phone of [adaPhone, benPhone]) await expectKeyMissing(phone, [...history, back]);

        // The key reaches each phone by its account's recovery code, made on the computer
        // that holds it: the whole history opens, and the notice is gone.
        for (const [desk, phone] of [
            [adaDesk, adaPhone],
            [benDesk, benPhone]
        ] as const) {
            const code = await createRecoveryKit(desk);
            await session.openChat(desk, channel);
            await restoreWithCode(phone, channel, code);
            const restoredAt = Date.now();
            await seenLive(phone, "A phone, once its recovery code brought the key", [...history, back, fresh], restoredAt);
            expect(await count(phone, WORDS.noKey), "rows still missing the key once it arrived").toBe(0);
            expect(await phone.getByText(WORDS.keyMissing, { exact: false }).count(), "the missing-key notice once the key arrived").toBe(0);
        }
    }, 900_000);

    it("b. a phone whose session predates the account key joins on opening, opens what follows, and says the key is missing for the history", async () => {
        const channel = seed.channels.oldSession;
        const tag = session.tag("lb");
        const history = [1, 2].map((n) => `${tag} before the phone ${n}`);

        // Dax's phone was signed in before his account had a chat key. His computer made the key
        // later by opening chat, with no password, passkey or recovery lock behind it.
        const daxPhone = await device("dax-phone", "dax", { phone: true, keyless: true });
        const daxDesk = await device("dax-desk", "dax", { keyless: true });
        await session.openChat(daxDesk, channel);
        const cleo = await device("cleo", "cleo");
        await session.openChat(cleo, channel);
        for (const body of history) {
            await session.send(cleo, body);
            await session.seen(daxDesk, body, LATE_BUDGET_MS);
        }

        await session.openChat(daxPhone, channel);
        await expectKeyMissing(daxPhone, history);
        const fresh = `${tag} after the phone opened it`;
        await session.send(cleo, fresh);
        await session.seen(daxPhone, fresh, LATE_BUDGET_MS);

        // Past the bound the server hears about the rows that never opened there, and the rows
        // keep saying what is missing rather than turning into a wait.
        await expectStuckLogged(seed.users.dax, channel, false, [...history, fresh]);
        await expectKeyMissing(daxPhone, history);
    }, 600_000);

    it("c. two devices of one account open the chat at once: both join, one epoch each", async () => {
        const channel = seed.channels.together;
        const tag = session.tag("lc");
        const eli = await device("eli", "eli");
        await session.openChat(eli, channel);
        // Fay's account is in the group by a computer she already had: Eli's first message
        // adds it. A device joins on opening only for an account already there; one that is
        // not is added by whoever sends next (`MlsDevice.joinOnOpen`).
        const fayFirst = await device("fay-first", "fay");
        await session.openChat(fayFirst, channel);
        await expect.poll(() => server.keyPackagesOf(seed.users.fay), { timeout: 30_000, message: "key packages of Fay's computer" }).toBeGreaterThan(0);
        const first = `${tag} first`;
        await session.send(eli, first);
        await session.seen(eli, first, 30_000);
        await session.seen(fayFirst, first, LATE_BUDGET_MS);

        const fayDesk = await device("fay-desk", "fay");
        const fayPhone = await device("fay-phone", "fay", { phone: true });
        await Promise.all([session.openChat(fayDesk, channel), session.openChat(fayPhone, channel)]);
        await expect.poll(async () => (await server.commitsBy(channel, seed.users.fay)).length, { timeout: LATE_BUDGET_MS, message: "joins by Fay's devices" }).toBe(2);
        await fayDesk.waitForTimeout(SETTLE_MS);
        const commits = await server.commitsBy(channel, seed.users.fay);
        report(`Fay's joins: ${commits.map((commit) => `${commit.sender.split("/")[1]} from epoch ${commit.epoch}`).join(", ")}`);
        expect(commits, "commits by Fay's devices").toHaveLength(2);
        expect(new Set(commits.map((commit) => commit.sender)).size, "devices that joined").toBe(2);
        expect(new Set(commits.map((commit) => commit.epoch.toString())).size, "epochs the joins made").toBe(2);

        const after = `${tag} after both joined`;
        await session.send(eli, after);
        for (const page of [fayDesk, fayPhone]) await session.seen(page, after, LATE_BUDGET_MS);

        // Opening it again makes no new epoch.
        for (const page of [fayDesk, fayPhone]) await session.openChat(page, channel);
        await fayDesk.waitForTimeout(SETTLE_MS);
        expect(await server.commitsBy(channel, seed.users.fay), "commits after opening it again").toHaveLength(2);
    }, 600_000);
});
