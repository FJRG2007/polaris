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
 * - Convenient (the default): the phone opens the history with nothing typed,
 *   the computer says "New device added", and Remove there signs the phone out.
 * - Strict: nothing reaches the phone on its own; the computer asks, shows the
 *   same code the phone shows, and the history opens once it is approved.
 *   Going back to convenient asks for confirmation first.
 */

import { join } from "node:path";
import * as server from "./support/server";
import * as session from "./support/session";
import { appendFileSync, mkdirSync } from "node:fs";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";

const WORDS = {
    noKey: session.text("messageList.sealedNoKey", "Your chat key is not on this device, so this message cannot open here yet."),
    title: session.securityText("deviceTrust.title"),
    convenient: session.securityText("deviceTrust.convenient"),
    strict: session.securityText("deviceTrust.strict"),
    added: session.securityText("deviceTrust.addedTitle"),
    remove: session.securityText("deviceTrust.addedRemove"),
    approveTitle: session.securityText("deviceTrust.approveTitle"),
    approve: session.securityText("deviceTrust.approve"),
    confirmTitle: session.securityText("deviceTrust.confirmTitle"),
    confirmAction: session.securityText("deviceTrust.confirmAction")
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

async function chooseMode(page: Page, mode: string): Promise<void> {
    await page.goto("/account/security#device-trust");
    const control = page.getByRole("radiogroup", { name: WORDS.title });
    await control.waitFor({ state: "visible", timeout: 60_000 });
    await control.getByRole("radio", { name: mode, exact: true }).click();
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
    it("convenient: the phone opens the history with nothing typed, and Remove on the computer signs it out", async () => {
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

        const phone = await session.signInWithoutChatKey(await newContext(true), "gus");
        pages.set("gus-phone", phone);
        const started = Date.now();
        await session.openChat(phone, channel);
        for (const body of history) await session.seen(phone, body, HANDOVER_BUDGET_MS);
        report(`Convenient: the phone opened ${history.length} earlier message(s) ${Date.now() - started} ms after opening the chat.`);
        expect(await count(phone, WORDS.noKey), "rows still missing the key on the phone").toBe(0);

        // The computer that handed it over says so, with Remove.
        const notice = desk.getByRole("status", { name: WORDS.added });
        await notice.waitFor({ state: "visible", timeout: HANDOVER_BUDGET_MS });
        await notice.getByRole("button", { name: WORDS.remove, exact: true }).click();
        await notice.waitFor({ state: "hidden", timeout: 30_000 });

        // Removed: the phone's session is over, and the next page it loads is the sign-in.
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

    it("strict: nothing reaches the phone until the computer approves it after the same code, and going back asks first", async () => {
        const channel = seed.channels.strict;
        const tag = session.tag("ts");
        const history = [1, 2].map((n) => `${tag} before the phone ${n}`);

        const desk = await session.signIn(await newContext(false), "ivo");
        pages.set("ivo-desk", desk);
        await chooseMode(desk, WORDS.strict);
        await expect.poll(() => desk.getByText(session.securityText("deviceTrust.strictDescription")).count(), { timeout: 30_000 }).toBeGreaterThan(0);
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
        await phone.waitForTimeout(QUIET_MS);
        for (const body of history) expect(await count(phone, body), `"${body}" opened before any approval`).toBe(0);
        expect((await ask.getByTestId("handover-code").innerText()).trim(), "the computer's code").toBe(shown);
        const approvedAt = Date.now();
        await ask.getByRole("button", { name: WORDS.approve, exact: true }).click();
        await ask.waitFor({ state: "hidden", timeout: 30_000 });

        for (const body of history) await session.seen(phone, body, HANDOVER_BUDGET_MS);
        report(`Strict: the phone opened ${history.length} earlier message(s) ${Date.now() - approvedAt} ms after the approval.`);

        // Back to convenient: said first, and only then saved.
        await chooseMode(desk, WORDS.convenient);
        const confirm = desk.getByRole("dialog", { name: WORDS.confirmTitle });
        await confirm.waitFor({ state: "visible", timeout: 30_000 });
        await confirm.getByRole("button", { name: WORDS.confirmAction, exact: true }).click();
        await confirm.waitFor({ state: "hidden", timeout: 30_000 });
        await expect.poll(() => desk.getByText(session.securityText("deviceTrust.convenientDescription")).count(), { timeout: 30_000 }).toBeGreaterThan(0);
    }, 600_000);
});
