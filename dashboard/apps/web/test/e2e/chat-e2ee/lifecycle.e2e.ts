/**
 * A sealed conversation over its life, in real browsers: a disappearing timer,
 * clearing the chat for one side, deleting it for both, and a group of three
 * accounts. Each step is checked on the screens of both people and in the
 * database the dashboard runs on, which must hold ciphertext and never the
 * words.
 *
 * Accounts of its own (seed.mjs): Mia and Noa in a sealed one-to-one, and
 * Oli, Pia and Rex in a sealed group.
 */

import { join } from "node:path";
import { mkdirSync } from "node:fs";
import * as server from "./support/server";
import * as session from "./support/session";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";

const { STRINGS } = session;

const WORDS = {
    privacy: session.text("info.privacy"),
    timer: session.text("chatPrivacy.timer"),
    day: session.text("vanish.duration.day"),
    mark: session.text("vanish.mark"),
    deleteChat: session.text("vanish.deleteChat"),
    deleteForMe: session.text("vanish.deleteForMe"),
    deleteForAll: session.text("vanish.deleteForAll"),
    alsoFor: (name: string) => session.text("vanish.alsoFor").replace("{name}", name)
};

/** How long a message has to reach the other side. */
const DELIVERY_MS = 30_000;
/** How long a reloaded conversation has to show its messages again. */
const RELOAD_MS = 30_000;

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

/** Open the conversation's details, as a person does from the header's menu. */
async function openDetails(page: Page): Promise<void> {
    await page.getByRole("button", { name: STRINGS.moreForConversation }).first().click();
    await page.getByRole("menuitem", { name: STRINGS.details }).click();
}

/** Send `body` from `from` and wait until every page in `to` shows it. */
async function exchange(from: Page, to: readonly Page[], body: string): Promise<void> {
    await session.send(from, body);
    await session.seen(from, body, DELIVERY_MS);
    for (const page of to) await session.seen(page, body, DELIVERY_MS);
}

/** Every message `userId` stored since `since` is ciphertext, with no words on the row. */
async function storedSealed(channelId: string, userId: string, since: Date, count: number): Promise<server.StoredMessage[]> {
    let stored: server.StoredMessage[] = [];
    await expect
        .poll(
            async () => {
                stored = await server.storedBy(channelId, userId, since);
                return stored.length;
            },
            { timeout: DELIVERY_MS, message: "the messages stored on the server" }
        )
        .toBeGreaterThanOrEqual(count);
    for (const row of stored) {
        expect(row.sealed, "a stored message holds ciphertext").toBe(true);
        expect(row.plainBody, "a stored message holds no words").toBe("");
    }
    return stored;
}

/** Reload `page` and wait until the conversation can be written in again. */
async function reload(page: Page, channelId: string): Promise<void> {
    await session.openChat(page, channelId);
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
        await page.screenshot({ path: join(ARTIFACTS, `life-${name}-${username}.png`), fullPage: true }).catch(() => {});
    }
});

afterAll(async () => {
    for (const [index, context] of contexts.entries()) {
        await context.tracing.stop({ path: join(ARTIFACTS, `trace-life-${index}.zip`) }).catch(() => {});
        await context.close().catch(() => {});
    }
    await browser?.close();
    await server.closeDatabase().catch(() => {});
}, 120_000);

describe("a sealed conversation over its life", () => {
    it("a. disappearing timer: a sealed message sent under it opens on both sides, carries the mark, and the server keeps only ciphertext with its expiry", async () => {
        const channel = seed.channels.lifecycle;
        const mia = await as("mia");
        const noa = await as("noa");
        await session.openChat(mia, channel);
        await session.openChat(noa, channel);
        // Sealed before the timer: the group exists, and the first message is not under a timer.
        const tag = session.tag("la");
        await exchange(mia, [noa], `${tag} before the timer`);

        await openDetails(mia);
        await mia.getByRole("button", { name: WORDS.privacy, exact: true }).first().click();
        await mia.getByRole("combobox", { name: WORDS.timer }).click();
        await mia.getByRole("option", { name: WORDS.day, exact: true }).click();
        await expect
            .poll(() => mia.getByRole("combobox", { name: WORDS.timer }).innerText(), { timeout: 15_000, message: "the timer shown as set" })
            .toContain(WORDS.day);
        await reload(mia, channel);

        const since = new Date(Date.now() - 1_000);
        const body = `${tag} under the timer`;
        await exchange(mia, [noa], body);
        for (const page of [mia, noa]) {
            await expect
                .poll(() => session.rowWith(page, body).first().locator(`[title="${WORDS.mark}"]`).count(), {
                    timeout: 15_000,
                    message: `"${WORDS.mark}" on ${page === mia ? "Mia's" : "Noa's"} row`
                })
                .toBe(1);
        }
        const [stored] = await storedSealed(channel, seed.users.mia, since, 1);
        expect(stored!.expiresAt, "the sealed row's expiry").not.toBeNull();
        const hours = (stored!.expiresAt!.getTime() - Date.now()) / 3_600_000;
        expect(hours, "hours until it disappears").toBeGreaterThan(23);
        expect(hours, "hours until it disappears").toBeLessThanOrEqual(24);

        // Still readable after a reload on both sides: the expiry did not cost the key.
        for (const page of [mia, noa]) {
            await reload(page, channel);
            await session.seen(page, body, RELOAD_MS);
        }
    }, 240_000);

    it("b. clear for me: the chat empties on that side only, and sealed messages after it open on both", async () => {
        const channel = seed.channels.lifecycle;
        const mia = await as("mia");
        const noa = await as("noa");
        await session.openChat(mia, channel);
        await session.openChat(noa, channel);
        const tag = session.tag("lb");
        const before = `${tag} before clearing`;
        await exchange(mia, [noa], before);

        await openDetails(mia);
        await mia.getByRole("button", { name: WORDS.deleteChat, exact: true }).first().click();
        const forMe = mia.getByRole("button", { name: WORDS.deleteForMe, exact: true });
        await forMe.click();
        // The screen empties before the server is asked; the dialog closes only once it answered,
        // and a reload before that cancels the clear it was waiting on.
        await forMe.waitFor({ state: "hidden", timeout: 15_000 });
        await expect.poll(() => session.rowWith(mia, before).count(), { timeout: 15_000, message: "the message on Mia's screen" }).toBe(0);

        await reload(mia, channel);
        await reload(noa, channel);
        await session.seen(noa, before, RELOAD_MS);
        // Long enough for a history that was going to come back to have done so.
        await mia.waitForTimeout(3_000);
        expect(await session.rowWith(mia, before).count(), "a cleared message back on Mia's screen after a reload").toBe(0);

        const since = new Date(Date.now() - 1_000);
        await exchange(mia, [noa], `${tag} from Mia after clearing`);
        await exchange(noa, [mia], `${tag} from Noa after clearing`);
        await storedSealed(channel, seed.users.mia, since, 1);
        await storedSealed(channel, seed.users.noa, since, 1);
    }, 240_000);

    it("c. delete for everyone: gone from both sides, and the conversation carries on sealed", async () => {
        const channel = seed.channels.lifecycle;
        const mia = await as("mia");
        const noa = await as("noa");
        await session.openChat(mia, channel);
        await session.openChat(noa, channel);
        const tag = session.tag("lc");
        const gone = [`${tag} from Mia before deleting`, `${tag} from Noa before deleting`];
        await exchange(mia, [noa], gone[0]!);
        await exchange(noa, [mia], gone[1]!);

        await openDetails(noa);
        await noa.getByRole("button", { name: WORDS.deleteChat, exact: true }).first().click();
        await noa.getByText(WORDS.alsoFor("Mia"), { exact: true }).click();
        const forAll = noa.getByRole("button", { name: WORDS.deleteForAll, exact: true });
        await forAll.click();
        // Closed only once the server answered: a reload before that cancels the delete.
        await forAll.waitFor({ state: "hidden", timeout: 15_000 });

        for (const page of [noa, mia]) {
            const who = page === mia ? "Mia" : "Noa";
            for (const body of gone)
                await expect.poll(() => session.rowWith(page, body).count(), { timeout: DELIVERY_MS, message: `"${body}" on ${who}'s screen` }).toBe(0);
            await reload(page, channel);
            await page.waitForTimeout(3_000);
            for (const body of gone) expect(await session.rowWith(page, body).count(), `"${body}" back on ${who}'s screen after a reload`).toBe(0);
        }

        const since = new Date(Date.now() - 1_000);
        await exchange(mia, [noa], `${tag} from Mia after deleting`);
        await exchange(noa, [mia], `${tag} from Noa after deleting`);
        await storedSealed(channel, seed.users.mia, since, 1);
        await storedSealed(channel, seed.users.noa, since, 1);
    }, 240_000);

    it("d. three accounts in one sealed group: what each one sends opens for the other two, and survives a reload", async () => {
        const channel = seed.channels.trio;
        const people = [
            { key: "oli", page: await as("oli") },
            { key: "pia", page: await as("pia") },
            { key: "rex", page: await as("rex") }
        ] as const;
        for (const { page } of people) await session.openChat(page, channel);
        const tag = session.tag("ld");
        const since = new Date(Date.now() - 1_000);
        const sent: string[] = [];
        for (const { key, page } of people) {
            const body = `${tag} from ${key}`;
            await exchange(
                page,
                people.filter((other) => other.page !== page).map((other) => other.page),
                body
            );
            sent.push(body);
        }
        for (const { key } of people) await storedSealed(channel, seed.users[key], since, 1);
        for (const { page } of people) {
            await reload(page, channel);
            for (const body of sent) await session.seen(page, body, RELOAD_MS);
            expect(await session.rowWith(page, STRINGS.waiting).count(), "a message still waiting after the reload").toBe(0);
        }
    }, 300_000);

    it("e. a device whose live stream reaches it after it read the conversation still shows what was sent in between", async () => {
        const channel = seed.channels.lifecycle;
        const noa = await as("noa");
        await session.openChat(noa, channel);
        const tag = session.tag("le");
        const before = `${tag} before the laptop`;
        const between = `${tag} while the laptop's stream was on its way`;
        await session.send(noa, before);
        await session.seen(noa, before, DELIVERY_MS);
        const since = new Date(Date.now() - 1_000);
        await storedSealed(channel, seed.users.noa, since, 1);

        // Another computer of Mia's, whose chat stream is held back: it reads the conversation, and
        // the stream reaches it only after Noa's next message was stored and published to nobody here.
        const context = await session.personContext(browser);
        await context.tracing.start({ screenshots: true, snapshots: true });
        contexts.push(context);
        let letThrough = () => undefined as void;
        const held = new Promise<void>((resolve) => {
            letThrough = resolve;
        });
        // It travels with the other live feeds over one connection (`lib/live`), held as a whole.
        const carriesChat = (url: URL) => url.pathname === "/api/live" && url.searchParams.getAll("feed").includes("/api/chat/stream");
        await context.route(carriesChat, async (route) => {
            await held;
            await route.continue().catch(() => undefined);
        });
        const laptop = await session.signIn(context, "mia");
        pages.set("mia-laptop", laptop);
        await session.openChat(laptop, channel);
        // The conversation is read: its rows are drawn (whether the earlier message opens yet depends
        // on keys that may travel over the held stream, so only that a row is there is waited for).
        await expect
            .poll(() => session.rowWith(laptop, before).count(), { timeout: DELIVERY_MS, message: "the earlier message's row on the laptop" })
            .toBeGreaterThan(0)
            .catch(async () => {
                await expect.poll(() => session.rows(laptop).count(), { timeout: DELIVERY_MS, message: "any row on the laptop" }).toBeGreaterThan(0);
            });

        await session.send(noa, between);
        await session.seen(noa, between, DELIVERY_MS);
        await storedSealed(channel, seed.users.noa, since, 2);
        letThrough();
        await session.seen(laptop, between, 45_000);
        await session.seen(laptop, before, 45_000);
    }, 240_000);
});
