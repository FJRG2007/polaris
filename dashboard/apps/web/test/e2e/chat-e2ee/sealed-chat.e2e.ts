/**
 * End-to-end encrypted chat with two real accounts in two real browsers.
 *
 * Unit tests and fakes passed while the owner found, in five minutes with two
 * accounts, empty bubbles for messages sent before the other side had a key,
 * "seen" on messages nothing could read, sealed messages arriving slower than
 * plain ones, and view once refusing to send. Each scenario below is one of
 * those, driven through the screens against a running dashboard and
 * PostgreSQL (.github/workflows/chat-e2ee-e2e.yml).
 *
 * Scenarios marked [needs fix-e2ee-auto-keys] or [needs fix-sealed-view-once]
 * are expected to fail on main until that branch lands. They are not skipped:
 * a red run is the evidence the fix is still missing.
 */

import { join } from "node:path";
import * as session from "./support/session";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";

const { STRINGS } = session;

/** How much slower a sealed message may reach the other side than a plain one. */
const SEALED_BUDGET_MS = Number(process.env.E2E_SEALED_BUDGET_MS ?? 300);
/** Sends per chat for the timing; the median is compared. */
const SAMPLES = 5;
/** How long a late device has to make every waiting message readable. */
const LATE_BUDGET_MS = 30_000;
/** How long a reloaded conversation has to show every message again. */
const RELOAD_BUDGET_MS = 20_000;

const ARTIFACTS = process.env.E2E_ARTIFACTS_DIR ?? join(process.cwd(), "e2e-artifacts");
const seed = session.readSeed();

let browser: Browser;
const contexts: BrowserContext[] = [];
const pages = new Map<string, Page>();

/** A signed-in page for one account, made once and reused across scenarios. */
async function as(username: keyof typeof seed.users): Promise<Page> {
    const open = pages.get(username);
    if (open && !open.isClosed()) return open;
    const context = await session.personContext(browser);
    await context.tracing.start({ screenshots: true, snapshots: true });
    contexts.push(context);
    const page = await session.signIn(context, username);
    pages.set(username, page);
    return page;
}

function report(line: string): void {
    console.log(line);
    const summary = process.env.GITHUB_STEP_SUMMARY;
    if (summary) appendFileSync(summary, `${line}\n`);
}

beforeAll(async () => {
    mkdirSync(ARTIFACTS, { recursive: true });
    browser = await chromium.launch({ headless: true, args: ["--mute-audio"] });
}, 120_000);

afterEach(async (context) => {
    if (context.task.result?.state !== "fail") return;
    const name = context.task.name.replace(/[^a-z0-9]+/gi, "-").slice(0, 60);
    for (const [username, page] of pages) {
        if (page.isClosed()) continue;
        await page.screenshot({ path: join(ARTIFACTS, `${name}-${username}.png`), fullPage: true }).catch(() => {});
    }
});

afterAll(async () => {
    for (const [index, context] of contexts.entries()) {
        await context.tracing.stop({ path: join(ARTIFACTS, `trace-${index}.zip`) }).catch(() => {});
        await context.close().catch(() => {});
    }
    await browser?.close();
}, 120_000);

describe("sealed chat between two browsers", () => {
    it("1. both have keys: B reads A's message, and sealed is within budget of plain", async () => {
        const javier = await as("javier");
        const demo = await as("demo");
        const timings: Record<"sealed" | "plain", number[]> = { sealed: [], plain: [] };

        for (const chat of ["plain", "sealed"] as const) {
            await session.openChat(javier, seed.channels[chat]);
            await session.openChat(demo, seed.channels[chat]);
            // The first message sets the conversation up (keys, group); it is
            // not what a person waits for on every message after it.
            const warm = session.tag(`warm-${chat}`);
            await session.send(javier, warm);
            await session.seen(demo, warm, 60_000);
            for (let sample = 0; sample < SAMPLES; sample++) {
                const body = session.tag(`t1-${chat}-${sample}`);
                const pressed = await session.send(javier, body);
                const visible = await session.seen(demo, body, 30_000);
                timings[chat].push(visible - pressed);
            }
        }

        const sealed = session.median(timings.sealed);
        const plain = session.median(timings.plain);
        writeFileSync(join(ARTIFACTS, "timings.json"), `${JSON.stringify({ ...timings, sealed_median: sealed, plain_median: plain, budget: SEALED_BUDGET_MS }, null, 4)}\n`);
        report(`### Send to visible (median of ${SAMPLES})`);
        report(`| chat | median ms | samples ms |\n| --- | --- | --- |`);
        report(`| plain | ${plain} | ${timings.plain.join(", ")} |`);
        report(`| sealed | ${sealed} | ${timings.sealed.join(", ")} |`);
        report(`Sealed over plain: ${sealed - plain} ms (budget ${SEALED_BUDGET_MS} ms)`);
        expect(sealed - plain, `sealed ${sealed} ms against plain ${plain} ms`).toBeLessThanOrEqual(SEALED_BUDGET_MS);
    }, 300_000);

    it("2. [needs fix-e2ee-auto-keys] a late device never shows an empty bubble and reads all three", async () => {
        const javier = await as("javier");
        const tag = session.tag("t2");
        const bodies = [1, 2, 3].map((n) => `${tag} message ${n}`);
        await session.openChat(javier, seed.channels.late);
        for (const body of bodies) {
            await session.send(javier, body);
            await session.seen(javier, body, 30_000);
        }
        await expect(javier.getByText(STRINGS.notSent).count()).resolves.toBe(0);

        // Nova signs in for the first time only now, with no key anywhere.
        const nova = await as("nova");
        await session.openChat(nova, seed.channels.late);
        const allowed = [tag, STRINGS.waiting, STRINGS.sealingOn];
        const deadline = Date.now() + LATE_BUDGET_MS;
        let readable = 0;
        while (Date.now() < deadline) {
            const empty = await session.emptyBubbles(nova, allowed);
            expect(empty, "a message row with no words in it").toEqual([]);
            readable = 0;
            for (const body of bodies) if ((await session.rowWith(nova, body).count()) > 0) readable++;
            if (readable === bodies.length) break;
            await nova.waitForTimeout(250);
        }
        expect(readable, `readable within ${LATE_BUDGET_MS} ms, without a reload`).toBe(bodies.length);
    }, 180_000);

    it("3. [needs fix-e2ee-auto-keys] A never sees delivered or read for a message B could not open", async () => {
        const javier = await as("javier");
        const body = session.tag("t3");
        await session.openChat(javier, seed.channels.receipts);
        await session.send(javier, body);
        await session.seen(javier, body, 30_000);

        const iris = await as("iris");
        await session.openChat(iris, seed.channels.receipts);
        const row = session.rowWith(javier, body).first();
        const claims = [STRINGS.receiptDelivered, STRINGS.receiptRead].map((label) => STRINGS.stateInfo(label));
        const deadline = Date.now() + 20_000;
        while (Date.now() < deadline) {
            const claimed = [];
            for (const label of claims) if ((await row.getByRole("button", { name: label, exact: true }).count()) > 0) claimed.push(label);
            if (claimed.length > 0) {
                // A tick may say so only once Iris's screen shows the words.
                const opened = (await session.rowWith(iris, body).count()) > 0;
                expect(opened, `Javier sees "${claimed.join(", ")}" while Iris cannot read the message`).toBe(true);
            }
            await javier.waitForTimeout(250);
        }
    }, 180_000);

    it("4. [needs fix-e2ee-auto-keys] reloading both sides keeps every message readable", async () => {
        const javier = await as("javier");
        const demo = await as("demo");
        const tag = session.tag("t4");
        const bodies = [1, 2, 3].map((n) => `${tag} message ${n}`);
        await session.openChat(javier, seed.channels.sealed);
        await session.openChat(demo, seed.channels.sealed);
        for (const body of bodies) {
            await session.send(javier, body);
            await session.seen(demo, body, 30_000);
        }
        const reply = `${tag} reply`;
        await session.send(demo, reply);
        await session.seen(javier, reply, 30_000);

        for (const page of [javier, demo]) {
            await page.reload();
            await session.composer(page).waitFor({ state: "visible", timeout: 60_000 });
            for (const body of [...bodies, reply]) await session.seen(page, body, RELOAD_BUDGET_MS);
            expect(await session.rowWith(page, STRINGS.waiting).count(), "a message still waiting after the reload").toBe(0);
        }
    }, 240_000);

    it("5. [needs fix-e2ee-auto-keys] the encryption switch posts its notice once", async () => {
        const javier = await as("javier");
        const demo = await as("demo");
        await session.openChat(javier, seed.channels.switched);
        await javier.getByRole("button", { name: STRINGS.moreForConversation }).first().click();
        await javier.getByRole("menuitem", { name: STRINGS.details }).click();
        await javier.getByRole("button", { name: STRINGS.encrypt }).click();
        await javier.getByRole("button", { name: STRINGS.encryptConfirm, exact: true }).click();
        await javier.keyboard.press("Escape");

        const tag = session.tag("t5");
        await session.send(javier, `${tag} first`);
        await session.seen(javier, `${tag} first`, 30_000);
        await session.send(javier, `${tag} second`);
        await session.openChat(demo, seed.channels.switched);
        await session.seen(demo, `${tag} second`, 30_000);

        const notices = (page: Page) => session.rowWith(page, STRINGS.sealingOn).count();
        await session.rowWith(javier, STRINGS.sealingOn).first().waitFor({ state: "visible", timeout: 15_000 });
        expect(await notices(javier), "notices on Javier's screen").toBe(1);
        expect(await notices(demo), "notices on Demo's screen").toBe(1);
        await javier.reload();
        await session.seen(javier, `${tag} second`, RELOAD_BUDGET_MS);
        expect(await notices(javier), "notices after a reload").toBe(1);
    }, 180_000);

    it("6. [needs fix-sealed-view-once] view once in a sealed chat sends, or says why it cannot", async () => {
        const javier = await as("javier");
        await session.openChat(javier, seed.channels.sealed);
        const body = session.tag("t6");
        await session.write(javier, body);
        await javier.getByRole("button", { name: STRINGS.moreWaysToSend, exact: true }).first().click();
        const option = javier.getByRole("menuitem", { name: STRINGS.sendOnce });

        if ((await option.count()) === 0) {
            // Not offered: the menu has to say why rather than leave it out unexplained.
            const menu = await javier.getByRole("menu").innerText();
            expect(menu, "view once is not offered and nothing says why").toMatch(/seen once|view once/i);
            return;
        }
        if ((await option.getAttribute("aria-disabled")) === "true" || (await option.getAttribute("data-disabled")) !== null) {
            const reason = (await option.getAttribute("title")) ?? (await option.innerText());
            expect(reason.trim().length, "view once is disabled with no reason").toBeGreaterThan(STRINGS.sendOnce.length);
            return;
        }

        await option.click();
        const refused = javier.getByText(STRINGS.notSent, { exact: false });
        const deadline = Date.now() + 15_000;
        while (Date.now() < deadline) {
            expect(await refused.count(), `"${STRINGS.notSent}" after sending once`).toBe(0);
            await javier.waitForTimeout(250);
        }
        // Sent: the composer let go of the words.
        expect((await session.composer(javier).innerText()).trim(), "the text is still in the composer").not.toContain(body);
    }, 120_000);
});
