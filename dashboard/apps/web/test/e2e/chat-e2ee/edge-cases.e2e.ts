/**
 * The edges of sealed chat a person meets once in a while, in real browsers:
 *
 * a. the network drops while a message is sent, and while a file uploads: each
 *    arrives once, whole, after the connection is back;
 * b. the only device is lost: a new browser opens the history with the
 *    recovery code alone, and the lost one is signed out from it, after which
 *    the server keeps neither its device record nor its key packages;
 * c. the account key is rotated: new messages open on both sides, the history
 *    still opens, and the account's published key changed;
 * d. a member who left a sealed group sees nothing sent after, on screen
 *    or as a key: no history key of a later epoch is sealed to them;
 * e. a device away while the group moved on (a member left, messages sent)
 *    comes back and opens everything it missed.
 *
 * Across all of it, every request any of these browsers sent, the database and
 * the dashboard's log are searched for the words and file bytes that were
 * sent: none of them may ever be there (f).
 *
 * Accounts of its own (seed.mjs): Una and Vic, Wes and Xia, Yan, Zoe and Ari.
 */

import { join } from "node:path";
import { mkdirSync } from "node:fs";
import { prisma } from "@polaris/db";
import * as keys from "./support/keys";
import * as server from "./support/server";
import * as session from "./support/session";
import * as content from "./support/content";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";

const { STRINGS } = session;
const DELIVERY_MS = 30_000;
const KEY_MS = 60_000;
const ARTIFACTS = process.env.E2E_ARTIFACTS_DIR ?? join(process.cwd(), "e2e-artifacts");
const seed = session.readSeed();

let browser: Browser;
const contexts: BrowserContext[] = [];
const pages = new Map<string, Page>();
/** Every request body any browser here sent, to search for what was sealed. */
const sentBodies: Buffer[] = [];
/** Every word and file prefix sealed in this file: none may reach the server in the clear. */
const secrets: string[] = [];
const secretBytes: Buffer[] = [];
/** What Wes's lost computer sent, read again after the restore and the rotation. */
let lostHistory: string[] = [];

/** A sealed body, remembered so the server side can be searched for it. */
function secret(words: string): string {
    secrets.push(words);
    return words;
}

/** A device of its own: its own storage and keys, with every request body kept. */
async function device(label: string, phone = false): Promise<BrowserContext> {
    const context = phone
        ? await session.phoneContext(browser)
        : await session.personContext(browser);
    await context.tracing.start({ screenshots: true, snapshots: true });
    context.on("request", (request) => {
        const body = request.postDataBuffer();
        if (body?.length) sentBodies.push(body);
    });
    contexts.push(context);
    void label;
    return context;
}

async function as(label: string, username: keyof typeof seed.users, phone = false): Promise<Page> {
    const open = pages.get(label);
    if (open && !open.isClosed()) return open;
    const page = await session.signIn(await device(label, phone), username);
    pages.set(label, page);
    return page;
}

/** Send `body` from `from` and wait until every page in `to` shows it. */
async function exchange(from: Page, to: readonly Page[], body: string): Promise<void> {
    await session.send(from, secret(body));
    await session.seen(from, body, DELIVERY_MS);
    for (const page of to) await session.seen(page, body, DELIVERY_MS);
}

/** How many rows on `page` say `body`. */
const shown = (page: Page, body: string) => session.rowWith(page, body).count();

/** Press "Try again" on a row that says it was not sent, as a person would; answers whether there was one. */
async function retryIfAsked(page: Page, body: string): Promise<boolean> {
    const row = session.rowWith(page, body).last();
    const retry = row.getByRole("button", { name: /^Try (again|sending)/ });
    if ((await retry.count()) === 0) return false;
    await retry.first().click();
    return true;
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
            .screenshot({ path: join(ARTIFACTS, `edge-${name}-${label}.png`), fullPage: true })
            .catch(() => {});
    }
});

afterAll(async () => {
    for (const [index, context] of contexts.entries()) {
        await context.tracing
            .stop({ path: join(ARTIFACTS, `trace-edge-${index}.zip`) })
            .catch(() => {});
        await context.close().catch(() => {});
    }
    await browser?.close();
    await server.closeDatabase().catch(() => {});
}, 120_000);

describe("sealed chat at its edges", () => {
    it("a. the network drops mid-send and mid-upload: the message and the file arrive once, whole", async () => {
        const channel = seed.channels.cut;
        const una = await as("una", "una");
        const vic = await as("vic", "vic");
        await session.openChat(una, channel);
        await session.openChat(vic, channel);
        const tag = session.tag("ea");
        await exchange(una, [vic], `${tag} before the cut`);

        // The connection drops just before Send.
        const before = await server.messagesBy(channel, seed.users.una);
        const offline = secret(`${tag} written offline`);
        await una.context().setOffline(true);
        await session.send(una, offline);
        await una.waitForTimeout(3_000);
        expect(
            await server.messagesBy(channel, seed.users.una),
            "a message stored while the browser was offline"
        ).toBe(before);
        await una.context().setOffline(false);
        await expect
            .poll(
                async () => {
                    await retryIfAsked(una, offline);
                    return server.messagesBy(channel, seed.users.una);
                },
                {
                    timeout: 60_000,
                    message: "the offline message stored once the connection is back"
                }
            )
            .toBeGreaterThan(before);
        await session.seen(vic, offline, DELIVERY_MS);
        await vic.waitForTimeout(3_000);
        expect(
            await server.messagesBy(channel, seed.users.una),
            "the offline message stored once, not twice"
        ).toBe(before + 1);
        expect(await shown(vic, offline), "the offline message shown once on the other side").toBe(
            1
        );
        await session.openChat(vic, channel);
        await session.seen(vic, offline, DELIVERY_MS);
        expect(await shown(vic, offline), "the offline message once after a reload").toBe(1);

        // The connection drops in the middle of a file's upload: the first large request is cut.
        const file = content.binary(`${tag}-cut.bin`);
        secretBytes.push(Buffer.from(file.base64, "base64").subarray(0, 64));
        let cut = false;
        await una.context().route("**/api/**", async (route) => {
            const body = route.request().postDataBuffer();
            if (!cut && body && body.length > 8_000) {
                cut = true;
                return route.abort("internetdisconnected");
            }
            return route.fallback();
        });
        const filed = secret(`${tag} file through a cut`);
        await session.write(una, filed);
        await content.drop(una, [file]);
        await una.waitForTimeout(1_000);
        await una.getByRole("button", { name: STRINGS.send, exact: true }).first().click();
        await expect
            .poll(
                async () => {
                    await retryIfAsked(una, filed);
                    return shown(vic, filed);
                },
                { timeout: 90_000, message: "the file's message on the other side after the cut" }
            )
            .toBeGreaterThan(0);
        expect(cut, "the upload was cut once").toBe(true);
        await content.expectFiles(vic, filed, [file], 60_000);
        expect(await shown(vic, filed), "the file's message shown once").toBe(1);
        await una.context().unrouteAll({ behavior: "ignoreErrors" });
    }, 600_000);

    it("b. the only device is lost: the recovery code opens the history on a new browser, which signs the lost one out", async () => {
        const channel = seed.channels.lost;
        const tag = session.tag("eb");
        const deskContext = await device("wes-desk");
        const desk = await session.signIn(deskContext, "wes");
        pages.set("wes-desk", desk);
        const xia = await as("xia", "xia");
        await session.openChat(desk, channel);
        await session.openChat(xia, channel);
        const history = [`${tag} before the loss 1`, `${tag} before the loss 2`];
        for (const body of history) await exchange(desk, [xia], body);
        lostHistory = history;
        await expect
            .poll(() => server.messagesBy(channel, seed.users.wes), {
                timeout: DELIVERY_MS,
                message: "the history stored"
            })
            .toBeGreaterThanOrEqual(history.length);
        const code = await keys.createRecoveryKit(desk);
        const lostDevices = await prisma.mlsDevice.findMany({
            where: { userId: seed.users.wes },
            select: { device: true }
        });
        expect(lostDevices.length, "the lost computer's device record").toBeGreaterThan(0);

        // Lost: the browser is gone with everything in it, and nothing of it stays open.
        await desk.close();
        await deskContext.close();
        pages.delete("wes-desk");

        const phone = await session.signInWithoutChatKey(await device("wes-phone", true), "wes");
        pages.set("wes-phone", phone);
        await keys.restoreWithCode(phone, channel, code);
        for (const body of history) await session.seen(phone, body, KEY_MS);
        await exchange(xia, [phone], `${tag} after the restore`);
        await exchange(phone, [xia], `${tag} from the restored phone`);

        // From the new browser, the lost one is signed out.
        await phone.goto("/account/sessions");
        // Every row has the control, but this browser's own signs out here at once
        // with no question: only the rows not marked "This device" are pressed.
        const others = phone
            .locator("tr")
            .filter({
                hasNot: phone.getByText(session.componentText("sessionsTable.thisDevice"), {
                    exact: true
                })
            })
            .getByRole("button", { name: /^Sign .* out$/ });
        await others.first().waitFor({ state: "visible", timeout: 30_000 });
        const before = await others.count();
        await others.first().click();
        const ask = phone.getByRole("dialog", {
            name: session.securityText("sessions.revoke.title")
        });
        await ask.waitFor({ state: "visible", timeout: 30_000 });
        await ask
            .getByRole("button", {
                name: session.securityText("sessions.revoke.confirm"),
                exact: true
            })
            .click();
        await session.confirmItIsYou(phone, ask);
        await expect
            .poll(() => others.count(), {
                timeout: 30_000,
                message: "the lost browser's session listed"
            })
            .toBeLessThan(before);

        // Retired at once: its device record and key packages are gone, so no group adds it again,
        // and the next send drops its leaf.
        const lost = lostDevices.map((row) => row.device);
        // What the server held when it signed the lost one out, printed so a failure says which side kept it.
        const held = await prisma.mlsDevice.findMany({
            where: { userId: seed.users.wes },
            select: { device: true, sessionId: true }
        });
        const live = await prisma.session.findMany({
            where: { userId: seed.users.wes },
            select: { id: true }
        });
        console.log(
            `wes after the sign-out: devices ${JSON.stringify(held)}; sessions ${JSON.stringify(live.map((row) => row.id))}`
        );
        await expect
            .poll(
                () =>
                    prisma.mlsDevice.count({
                        where: { userId: seed.users.wes, device: { in: lost } }
                    }),
                {
                    timeout: 30_000,
                    message: "the lost browser's device record"
                }
            )
            .toBe(0);
        expect(
            await prisma.mlsKeyPackage.count({
                where: { userId: seed.users.wes, device: { in: lost } }
            }),
            "the lost browser's key packages"
        ).toBe(0);
        const cutAt = new Date();
        await session.openChat(phone, channel);
        await exchange(xia, [phone], `${tag} after the lost one was signed out`);
        const welcomed = await prisma.mlsGroupEvent.count({
            where: {
                channelId: channel,
                createdAt: { gte: cutAt },
                recipient: { in: lost.map((name) => `${seed.users.wes}/${name}`) }
            }
        });
        expect(welcomed, "anything addressed to the lost browser after it was signed out").toBe(0);
    }, 600_000);

    it("c. the account key is rotated: new messages open on both sides, the history still opens, the published key changed", async () => {
        const channel = seed.channels.lost;
        const tag = session.tag("ec");
        const phone = pages.get("wes-phone") ?? (await as("wes-phone", "wes", true));
        const xia = await as("xia", "xia");
        const before = await prisma.chatAccountKey.findUnique({
            where: { userId: seed.users.wes },
            select: { akVersion: true, hpkePublicKey: true }
        });
        expect(before, "Wes's account key").toBeTruthy();

        await phone.goto("/account/security#rotate-keys");
        await phone
            .getByRole("button", { name: session.securityText("keyRotation.rotate"), exact: true })
            .first()
            .click();
        const dialog = phone.getByRole("dialog", {
            name: session.securityText("keyRotation.dialogTitle")
        });
        await dialog.waitFor({ state: "visible", timeout: 30_000 });
        const password = dialog.locator('input[type="password"]');
        if (await password.count()) await password.fill(process.env.E2E_PASSWORD ?? "");
        await dialog
            .getByRole("button", { name: session.securityText("keyRotation.confirm"), exact: true })
            .click();
        await session.confirmItIsYou(
            phone,
            dialog.getByRole("button", {
                name: session.securityText("keyRotation.confirm"),
                exact: true
            })
        );
        await dialog
            .getByText(session.securityText("keyRotation.done"))
            .waitFor({ state: "visible", timeout: KEY_MS });
        await phone.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden", timeout: 30_000 });

        const after = await prisma.chatAccountKey.findUnique({
            where: { userId: seed.users.wes },
            select: { akVersion: true, hpkePublicKey: true }
        });
        expect(after?.akVersion, "the account key's version").toBe((before?.akVersion ?? 0) + 1);
        expect(
            Buffer.from(after!.hpkePublicKey).equals(Buffer.from(before!.hpkePublicKey)),
            "the published key changed"
        ).toBe(false);

        await session.openChat(phone, channel);
        for (const body of lostHistory) await session.seen(phone, body, KEY_MS);
        await session.openChat(xia, channel);
        await exchange(phone, [xia], `${tag} after the rotation`);
        await exchange(xia, [phone], `${tag} answered after the rotation`);
        await session.openChat(phone, channel);
        await session.seen(phone, `${tag} answered after the rotation`, KEY_MS);
    }, 600_000);

    it("d+e. a member who left sees nothing sent after, and a device away meanwhile opens everything it missed", async () => {
        const channel = seed.channels.edgeGroup;
        const tag = session.tag("ed");
        const yan = await as("yan", "yan");
        const zoe = await as("zoe", "zoe");
        const ari = await as("ari", "ari");
        const laptop = await as("zoe-laptop", "zoe");
        for (const page of [yan, zoe, ari, laptop]) await session.openChat(page, channel);
        await exchange(yan, [zoe, ari, laptop], `${tag} all four`);

        // Zoe's laptop goes away: closed, its storage kept, as a lid shut for a long time.
        await laptop.close();
        pages.delete("zoe-laptop");

        // Ari leaves the group. A group has no removals (`removeChannelMember`): whoever
        // goes, goes themselves, so this is the one way a member stops being one.
        const removedAt = new Date();
        await ari
            .getByRole("button", {
                name: session.text("channelHeader.moreForThisConversation"),
                exact: true
            })
            .first()
            .click();
        await ari
            .getByRole("menuitem", {
                name: session.text("channelHeader.leaveThisGroup"),
                exact: true
            })
            .click();
        const leave = ari.getByRole("dialog", { name: session.text("leave.group.title") });
        await leave
            .getByRole("button", { name: session.text("leave.group.confirm"), exact: true })
            .click();
        await expect
            .poll(
                () =>
                    prisma.chatChannelMember.count({
                        where: { channelId: channel, userId: seed.users.ari }
                    }),
                {
                    timeout: 30_000,
                    message: "Ari's membership"
                }
            )
            .toBe(0);

        const after = [`${tag} after Ari left 1`, `${tag} after Ari left 2`];
        for (const body of after) await exchange(yan, [zoe], body);
        await exchange(zoe, [yan], `${tag} Zoe answers`);
        after.push(`${tag} Zoe answers`);

        // Ari: nothing on screen, not after a reload either.
        await ari.waitForTimeout(3_000);
        for (const body of after)
            expect(await shown(ari, body), `"${body}" on the screen of the member who left`).toBe(
                0
            );
        await ari.goto(`/chat/c/${channel}`);
        await ari.waitForTimeout(5_000);
        for (const body of after)
            expect(
                await shown(ari, body),
                `"${body}" on the screen of the member who left after a reload`
            ).toBe(0);

        // Nor as a key: every message after is under an epoch no history key of Ari's opens.
        // The group's own notices (who left) are the server's and never sealed;
        // they carry none of the words sent after.
        const sentAfter = await prisma.chatMessage.findMany({
            where: { channelId: channel, createdAt: { gte: removedAt } },
            select: { kind: true, e2eeEpoch: true, body: true, e2eeCiphertext: true }
        });
        const notices = sentAfter.filter((row) => row.kind === "system");
        for (const row of notices)
            for (const body of after) expect(row.body, "a notice of the group").not.toContain(body);
        const sealedAfter = sentAfter.filter((row) => row.kind !== "system");
        expect(sealedAfter.length, "the messages sent after the removal").toBeGreaterThanOrEqual(
            after.length
        );
        for (const row of sealedAfter) {
            expect(
                row.e2eeCiphertext?.length,
                "a message after the removal is sealed"
            ).toBeGreaterThan(0);
            expect(row.body, "a message after the removal holds no words").toBe("");
        }
        const epochs = [
            ...new Set(
                sealedAfter
                    .map((row) => row.e2eeEpoch)
                    .filter((epoch): epoch is bigint => epoch !== null)
            )
        ];
        expect(
            await prisma.chatHistoryKey.count({
                where: { channelId: channel, epoch: { in: epochs }, recipient: seed.users.ari }
            }),
            "history keys of the epochs after the leave sealed to the member who left"
        ).toBe(0);
        const ariDevices = (
            await prisma.mlsDevice.findMany({
                where: { userId: seed.users.ari },
                select: { device: true }
            })
        ).map((row) => `${seed.users.ari}/${row.device}`);
        expect(
            await prisma.mlsGroupEvent.count({
                where: {
                    channelId: channel,
                    createdAt: { gte: removedAt },
                    kind: "welcome",
                    recipient: { in: ariDevices }
                }
            }),
            "a welcome back into the group for the member who left"
        ).toBe(0);

        // Zoe's laptop comes back and opens everything it missed.
        const back = await laptop.context().newPage();
        pages.set("zoe-laptop", back);
        await session.openChat(back, channel);
        for (const body of [`${tag} all four`, ...after]) await session.seen(back, body, KEY_MS);
        expect(
            await back.getByText(STRINGS.waiting).count(),
            "rows still waiting on the returning laptop"
        ).toBe(0);
        await exchange(back, [yan, zoe], `${tag} the laptop is back`);
    }, 600_000);

    it("g. one sealed message edited from two devices at once: every device and a reload settle on the same words", async () => {
        const channel = seed.channels.edits;
        const tag = session.tag("ce");
        const desk = await as("eva-desk", "eva");
        const phone = await as("eva-phone", "eva", true);
        const hal = await as("hal", "hal");
        for (const page of [desk, phone, hal]) await session.openChat(page, channel);
        const original = `${tag} as first written`;
        await exchange(desk, [phone, hal], original);

        // Both of Eva's devices open the same message for editing and change it, then send together.
        const fromDesk = secret(`${tag} changed on the desk`);
        const fromPhone = secret(`${tag} changed on the phone`);
        for (const [page, words] of [
            [desk, fromDesk],
            [phone, fromPhone]
        ] as const) {
            const row = session.rowWith(page, original).last();
            // The message's own menu, which a phone opens too (a touch screen has no hover toolbar).
            await row.click({ button: "right" });
            // A menu on a computer, a sheet of buttons on a phone.
            const edit = new RegExp(`^${session.text("messageMenu.edit")}`);
            await page
                .getByRole("menuitem", { name: edit })
                .or(page.getByRole("dialog").getByRole("button", { name: edit }))
                .first()
                .click();
            const editor = session.composer(page);
            await expect.poll(() => editor.innerText(), { timeout: 10_000 }).toContain(original);
            await editor.click();
            await page.keyboard.press("ControlOrMeta+A");
            await page.keyboard.type(words);
        }
        await Promise.all([desk.keyboard.press("Enter"), phone.keyboard.press("Enter")]);

        // One version wins and every device shows that one, and only that one.
        const shownOn = async (page: Page) => {
            const desk = await shown(page, fromDesk);
            const phone = await shown(page, fromPhone);
            const first = await shown(page, original);
            return desk + phone === 1 && first === 0
                ? desk
                    ? "desk"
                    : "phone"
                : `desk ${desk}, phone ${phone}, original ${first}`;
        };
        let winner = "";
        await expect
            .poll(
                async () => {
                    const seen = await Promise.all([desk, phone, hal].map(shownOn));
                    winner = seen[0]!;
                    return seen.every(
                        (entry) => entry === seen[0] && (entry === "desk" || entry === "phone")
                    );
                },
                { timeout: 60_000, interval: 1_000 }
            )
            .toBe(true);
        console.log(`concurrent edit: the ${winner}'s words stood`);
        for (const page of [desk, phone, hal]) {
            await page.reload();
            await session.openChat(page, channel);
            await expect.poll(() => shownOn(page), { timeout: 60_000 }).toBe(winner);
        }
    }, 600_000);

    it("f. no word or file byte sealed here ever reached the server in the clear: requests, database, log", async () => {
        expect(secrets.length, "words sealed in this file").toBeGreaterThan(10);
        expect(sentBodies.length, "request bodies recorded").toBeGreaterThan(50);
        for (const body of sentBodies) {
            for (const words of secrets)
                expect(body.includes(Buffer.from(words)), `"${words}" in a request body`).toBe(
                    false
                );
            for (const bytes of secretBytes)
                expect(body.includes(bytes), "a sealed file's bytes in a request body").toBe(false);
        }

        // Every text and byte column of every table, searched in the database itself.
        const columns = await prisma.$queryRaw<
            { table_name: string; column_name: string; data_type: string }[]
        >`
            SELECT table_name, column_name, data_type FROM information_schema.columns
            WHERE table_schema = 'public' AND data_type IN ('text', 'character varying', 'bytea', 'jsonb', 'json')`;
        expect(columns.length, "columns searched").toBeGreaterThan(100);
        const quote = (name: string) => `"${name.replace(/"/g, '""')}"`;
        const needles = [...secrets.map((words) => Buffer.from(words)), ...secretBytes];
        const found: string[] = [];
        for (const column of columns) {
            const target = `${quote(column.table_name)}.${quote(column.column_name)}`;
            const asBytes =
                column.data_type === "bytea"
                    ? quote(column.column_name)
                    : `convert_to(${quote(column.column_name)}::text, 'UTF8')`;
            for (const needle of needles) {
                // Identifiers come from information_schema and are quoted; the needle is a bound parameter.
                const rows = await prisma.$queryRawUnsafe<{ hit: number }[]>(
                    `SELECT 1 AS hit FROM ${quote(column.table_name)} WHERE position($1::bytea in ${asBytes}) > 0 LIMIT 1`,
                    needle
                );
                if (rows.length)
                    found.push(`${target} holds ${needle.toString("utf8").slice(0, 40)}`);
            }
        }
        expect(found, "sealed words or file bytes stored in the clear").toEqual([]);

        const log = server.serverLog();
        if (log !== null)
            for (const words of secrets)
                expect(log.includes(words), `"${words}" in the dashboard's log`).toBe(false);
    }, 900_000);
});
