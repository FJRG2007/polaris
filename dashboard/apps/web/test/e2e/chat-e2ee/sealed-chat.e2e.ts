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
import * as content from "./support/content";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type BrowserContext, type Locator, type Page } from "playwright";

const { STRINGS } = session;

/**
 * How much slower a sealed message may reach the other side than a plain one:
 * this many milliseconds, or `SEALED_RELATIVE` of the plain time, whichever is
 * more (BUG-0224).
 *
 * Not finer than half a second, because the delivery path itself is not: on
 * the CI runner a plain message reaches the other side in about 1.0 s or about
 * 1.5 s and rarely anything between, so the median of a handful of sends moves
 * by a whole step when one more of them lands on the slow one. A 300 ms budget
 * sat under that step, and whether the run went red came down to which step a
 * median landed on ("sealed 1467 ms against plain 1153 ms"). Relative as well,
 * because a slower runner stretches both sides. The exact cost of a sealed send
 * - how many round trips in a row it waits on - is held to in
 * `test/chat/e2ee/mls-delivery.test.ts`; this is the guard on what a person
 * feels, against a send that waits on seconds of extra work again.
 */
const SEALED_BUDGET_MS = Number(process.env.E2E_SEALED_BUDGET_MS ?? 500);
const SEALED_RELATIVE = 0.5;
/** Turns per chat for the timing, and sends timed in each; the medians of all of them are compared. */
const TURNS = 3;
const PER_TURN = 3;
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
async function as(username: keyof typeof seed.users, device: string = username): Promise<Page> {
    const open = pages.get(device);
    if (open && !open.isClosed()) return open;
    const context = await session.personContext(browser);
    // A voice note records from Chromium's fake microphone (the launch flags below).
    await context.grantPermissions(["microphone", "camera"]);
    await context.tracing.start({ screenshots: true, snapshots: true });
    contexts.push(context);
    const page = await session.signIn(context, username);
    pages.set(device, page);
    return page;
}

function report(line: string): void {
    console.log(line);
    const summary = process.env.GITHUB_STEP_SUMMARY;
    if (summary) appendFileSync(summary, `${line}\n`);
}

beforeAll(async () => {
    mkdirSync(ARTIFACTS, { recursive: true });
    browser = await chromium.launch({
        headless: true,
        args: [
            "--mute-audio",
            "--use-fake-ui-for-media-stream",
            "--use-fake-device-for-media-stream"
        ]
    });
}, 120_000);

afterEach(async (context) => {
    if (context.task.result?.state !== "fail") return;
    const name = context.task.name.replace(/[^a-z0-9]+/gi, "-").slice(0, 60);
    for (const [username, page] of pages) {
        if (page.isClosed()) continue;
        await page
            .screenshot({ path: join(ARTIFACTS, `${name}-${username}.png`), fullPage: true })
            .catch(() => {});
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
        // The newest message in each conversation, which tells that it is the one on screen.
        const last = { plain: session.tag("warm-plain"), sealed: session.tag("warm-sealed") };

        for (const chat of ["plain", "sealed"] as const) {
            await session.openChat(javier, seed.channels[chat]);
            await session.openChat(demo, seed.channels[chat]);
            // The first message sets the conversation up (keys, group); it is
            // not what a person waits for on every message after it.
            await session.send(javier, last[chat]);
            await session.seen(demo, last[chat], 60_000);
        }
        // Where each timed send's time went, on both sides (BUG-0224): reported, not compared.
        const traced = { javier: session.traceRequests(javier), demo: session.traceRequests(demo) };
        const traces: string[] = [];
        const timed = async (chat: "plain" | "sealed", name: string): Promise<number> => {
            const body = session.tag(name);
            await session.watchFor(demo, body);
            const pressed = await session.send(javier, body);
            const visible = await session.watched(demo, body, 30_000);
            last[chat] = body;
            const sides = Object.entries(traced).map(
                ([who, of]) => `${who}: ${of(pressed, visible).join(", ") || "-"}`
            );
            traces.push(`${name} ${visible - pressed} ms | ${sides.join(" | ")}`);
            return visible - pressed;
        };
        // In turns: a stretch where the runner is slower falls on both sides,
        // instead of on whichever was being measured at the time, as it did
        // when every plain send came first. The first send after moving to a
        // conversation is reported but not compared: a sealed one takes about
        // a second longer than the ones after it (BUG-0224), and this compares
        // a message in a conversation somebody is already in.
        const afterSwitch: Record<"sealed" | "plain", number[]> = { sealed: [], plain: [] };
        for (let turn = 0; turn < TURNS; turn++) {
            for (const chat of ["plain", "sealed"] as const) {
                for (const page of [javier, demo])
                    await session.switchChat(page, seed.channels[chat], last[chat]);
                afterSwitch[chat].push(await timed(chat, `t1-${chat}-${turn}-first`));
                for (let sample = 0; sample < PER_TURN; sample++)
                    timings[chat].push(await timed(chat, `t1-${chat}-${turn}-${sample}`));
            }
        }

        const sealed = session.median(timings.sealed);
        const plain = session.median(timings.plain);
        const budget = Math.round(Math.max(SEALED_BUDGET_MS, SEALED_RELATIVE * plain));
        writeFileSync(
            join(ARTIFACTS, "timings.json"),
            `${JSON.stringify({ ...timings, sealed_median: sealed, plain_median: plain, budget, after_switch: afterSwitch, traces }, null, 4)}\n`
        );
        report(`### Send to visible (median of ${TURNS * PER_TURN}, taken in ${TURNS} turns each)`);
        report(
            `| chat | median ms | samples ms | first after moving to it, ms (not compared) |\n| --- | --- | --- | --- |`
        );
        report(
            `| plain | ${plain} | ${timings.plain.join(", ")} | ${afterSwitch.plain.join(", ")} |`
        );
        report(
            `| sealed | ${sealed} | ${timings.sealed.join(", ")} | ${afterSwitch.sealed.join(", ")} |`
        );
        report(
            `Sealed over plain: ${sealed - plain} ms (budget ${budget} ms: ${SEALED_BUDGET_MS} ms or ${SEALED_RELATIVE * 100}% of plain, whichever is more)`
        );
        report(
            [
                "<details><summary>Requests during each timed send (ms after Send)</summary>",
                "",
                "```",
                ...traces,
                "```",
                "</details>"
            ].join("\n")
        );
        expect(sealed - plain, `sealed ${sealed} ms against plain ${plain} ms`).toBeLessThanOrEqual(
            budget
        );
    }, 300_000);

    it("1b. a phone that signs in holds the account key the moment it lands (BUG-0257)", async () => {
        // The account already has its key and password lock from its first sign-in.
        await as("javier");
        const context = await session.personContext(browser);
        await context.tracing.start({ screenshots: true, snapshots: true });
        contexts.push(context);
        // What the phone app adds to the page: with it, the move after a sign-in
        // is a whole page load (post-login-target.ts), which aborts anything
        // still in flight.
        await context.addInitScript(() => {
            Object.defineProperty(window, "polarisMobile", { value: {}, configurable: true });
        });
        const phone = await session.signIn(context, "javier");
        // Read at once, before any chat screen could fetch the key on its own.
        const held = await phone.evaluate(async () => {
            const response = await fetch("/api/e2ee/keys", {
                method: "POST",
                headers: { "content-type": "application/json" },
                credentials: "same-origin",
                body: JSON.stringify({ op: "state" })
            });
            const state = (await response.json()) as { userId: string };
            const db = await new Promise<IDBDatabase>((resolve, reject) => {
                const request = indexedDB.open(`polaris-chat-keys:${state.userId}`, 1);
                request.onupgradeneeded = () => request.result.createObjectStore("keys");
                request.onsuccess = () => resolve(request.result);
                request.onerror = () => reject(request.error);
            });
            try {
                return await new Promise<boolean>((resolve, reject) => {
                    const read = db
                        .transaction("keys", "readonly")
                        .objectStore("keys")
                        .get("device-lock");
                    read.onsuccess = () => resolve(read.result !== undefined);
                    read.onerror = () => reject(read.error);
                });
            } finally {
                db.close();
            }
        });
        expect(held, "the account key on the phone right after its sign-in").toBe(true);
    }, 180_000);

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
            for (const body of bodies)
                if ((await session.rowWith(nova, body).count()) > 0) readable++;
            if (readable === bodies.length) break;
            await nova.waitForTimeout(250);
        }
        expect(readable, `readable within ${LATE_BUDGET_MS} ms, without a reload`).toBe(
            bodies.length
        );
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
        const claims = [STRINGS.receiptDelivered, STRINGS.receiptRead].map((label) =>
            STRINGS.stateInfo(label)
        );
        const deadline = Date.now() + 20_000;
        while (Date.now() < deadline) {
            const claimed = [];
            for (const label of claims)
                if ((await row.getByRole("button", { name: label, exact: true }).count()) > 0)
                    claimed.push(label);
            if (claimed.length > 0) {
                // A tick may say so only once Iris's screen shows the words.
                const opened = (await session.rowWith(iris, body).count()) > 0;
                expect(
                    opened,
                    `Javier sees "${claimed.join(", ")}" while Iris cannot read the message`
                ).toBe(true);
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
            expect(
                await session.rowWith(page, STRINGS.waiting).count(),
                "a message still waiting after the reload"
            ).toBe(0);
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
        await session
            .rowWith(javier, STRINGS.sealingOn)
            .first()
            .waitFor({ state: "visible", timeout: 15_000 });
        await session.uxShot(javier, "key-notice-sealing-on-desktop");
        await session.uxShot(demo, "key-notice-sealing-on-other");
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
        await javier
            .getByRole("button", { name: STRINGS.moreWaysToSend, exact: true })
            .first()
            .click();
        const option = javier.getByRole("menuitem", { name: STRINGS.sendOnce });

        if ((await option.count()) === 0) {
            // Not offered: the menu has to say why rather than leave it out unexplained.
            const menu = await javier.getByRole("menu").innerText();
            expect(menu, "view once is not offered and nothing says why").toMatch(
                /seen once|view once/i
            );
            return;
        }
        if (
            (await option.getAttribute("aria-disabled")) === "true" ||
            (await option.getAttribute("data-disabled")) !== null
        ) {
            const reason = (await option.getAttribute("title")) ?? (await option.innerText());
            expect(reason.trim().length, "view once is disabled with no reason").toBeGreaterThan(
                STRINGS.sendOnce.length
            );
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
        expect(
            (await session.composer(javier).innerText()).trim(),
            "the text is still in the composer"
        ).not.toContain(body);
    }, 120_000);

    // Everything a sealed chat carries, between two browsers: the other side
    // opens it (files hash to the bytes sent), the sender still has it after a
    // reload, and a device that signs in later reads it all. Each case is
    // recorded on its own, so one red run lists every case that failed.
    for (const where of ["sealed", "sealedGroup"] as const) {
        it(`7${where === "sealed" ? "a" : "b"}. a sealed ${where === "sealed" ? "direct message" : "group"} carries text, files, voice and every message action`, async () => {
            const javier = await as("javier");
            const demo = await as("demo");
            const channel = seed.channels[where];
            const kind = where === "sealed" ? "dm" : "group";
            const cases = new content.Cases(async (name) => {
                const file = name.replace(/[^a-z0-9]+/gi, "-").slice(0, 50);
                for (const [who, page] of [
                    ["javier", javier],
                    ["demo", demo]
                ] as const) {
                    await page
                        .screenshot({ path: join(ARTIFACTS, `case-${kind}-${file}-${who}.png`) })
                        .catch(() => {});
                    // Close what the failed case left open, one layer per press (a field inside a dialog
                    // can take the first one), and stop there: Escape with nothing open leaves the conversation.
                    const overlay = page.locator(
                        "[role='dialog'][data-state='open'], [role='alertdialog'][data-state='open'], [role='menu'][data-state='open']"
                    );
                    for (
                        let press = 0;
                        press < 4 && (await overlay.count().catch(() => 0)) > 0;
                        press++
                    ) {
                        await page.keyboard.press("Escape").catch(() => {});
                        await page.waitForTimeout(300);
                    }
                    // Still in the way, or already out of the conversation: every later case needs it open again.
                    const stuck =
                        (await overlay.count().catch(() => 0)) > 0 ||
                        !(await session
                            .composer(page)
                            .isVisible()
                            .catch(() => false));
                    if (stuck) await session.openChat(page, channel).catch(() => {});
                    // An edit a failed case left open holds the box: nothing else can be sent from it.
                    const stopEditing = page.getByRole("button", {
                        name: session.text("composer.stopEditing"),
                        exact: true
                    });
                    if ((await stopEditing.count().catch(() => 0)) > 0)
                        await stopEditing
                            .first()
                            .click()
                            .catch(() => {});
                    // Files a failed case left staged change what the next one is offered (no view once for words with a file).
                    const [before = "", after = ""] = session
                        .text("composer.removeNamed")
                        .split("{name}");
                    const literal = (words: string) => words.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
                    const staged = page.getByRole("button", {
                        name: new RegExp(`^${literal(before)}.+${literal(after)}$`)
                    });
                    for (
                        let left = 0;
                        left < 10 && (await staged.count().catch(() => 0)) > 0;
                        left++
                    )
                        await staged
                            .first()
                            .click()
                            .catch(() => {});
                    // Words a failed case left in the box would ride along with the next send.
                    if (
                        await session
                            .composer(page)
                            .isVisible()
                            .catch(() => false)
                    )
                        await session
                            .composer(page)
                            .fill("")
                            .catch(() => {});
                }
            });
            const t = (name: string) => session.tag(`t7-${kind}-${name}`);
            /** Text a later look has to find again. */
            const texts: { name: string; tag: string }[] = [];
            /** Messages whose files a later look has to open again. */
            const filed: { name: string; tag: string; files: content.Fixture[] }[] = [];
            let voiceHash: string | null = null;

            await session.openChat(javier, channel);
            await session.openChat(demo, channel);

            const words = async (name: string, body: string) =>
                cases.run(`${name}: received`, async () => {
                    await session.send(javier, body);
                    await session.seen(demo, body, 30_000);
                    texts.push({ name, tag: body });
                });
            await words("text", t("text"));
            await words("emoji", `${t("emoji")} 🎉🔒👍🏽 ✨`);
            await words(
                "long text",
                `${t("long")} ${"Sealed words travel whole. ".repeat(120)}`.trim()
            );

            const attach = async (name: string, files: content.Fixture[]) =>
                cases.run(`${name}: received and opened`, async () => {
                    const tag = t(name.replace(/\W+/g, "-"));
                    await session.write(javier, tag);
                    await content.drop(javier, files);
                    await javier.waitForTimeout(1_000);
                    await javier
                        .getByRole("button", { name: STRINGS.send, exact: true })
                        .first()
                        .click();
                    await session.seen(javier, tag, 60_000);
                    filed.push({ name, tag, files });
                    await content.expectFiles(demo, tag, files, 60_000);
                    expect(
                        await javier.getByText(STRINGS.notSent).count(),
                        `"${STRINGS.notSent}" on the sender`
                    ).toBe(0);
                });
            await attach("image", [content.png(`image-${kind}.png`)]);
            await attach("video", [await content.webm(javier, `video-${kind}.webm`)]);
            await attach("audio file", [content.wav(`audio-${kind}.wav`)]);
            await attach("generic file", [content.binary(`data-${kind}.bin`)]);
            await attach("several attachments", [
                content.png(`many-${kind}.png`),
                content.wav(`many-${kind}.wav`),
                content.binary(`many-${kind}.bin`)
            ]);

            await cases.run("several messages sent quickly: all received, in order", async () => {
                const burst = [1, 2, 3, 4, 5].map((n) => `${t("burst")}-${n}`);
                for (const body of burst) {
                    await session.write(javier, body);
                    await javier.keyboard.press("Enter");
                }
                for (const body of burst) await session.seen(demo, body, 30_000);
                const order = await session.rows(demo).allInnerTexts();
                const at = burst.map((body) => order.findIndex((row) => row.includes(body)));
                expect(at, "the order they were sent in").toEqual([...at].sort((a, b) => a - b));
                for (const body of burst) texts.push({ name: "burst", tag: body });
            });

            await cases.run("voice note: recorded, received and played back", async () => {
                const before = await javier
                    .getByRole("button", { name: session.text("voiceNote.playThisMessage") })
                    .count();
                await javier
                    .getByRole("button", {
                        name: session.text("composer.recordAVoiceMessage"),
                        exact: true
                    })
                    .first()
                    .click();
                await javier.waitForTimeout(2_500);
                await javier
                    .getByRole("button", {
                        name: session.text("composer.sendThisRecording"),
                        exact: true
                    })
                    .first()
                    .click();
                const players = javier.getByRole("button", {
                    name: session.text("voiceNote.playThisMessage")
                });
                await expect
                    .poll(() => players.count(), { timeout: 30_000 })
                    .toBeGreaterThan(before);
                const sent = javier.locator('li[id^="message-"]').filter({ has: players }).last();
                await expect
                    .poll(async () => (await content.blobHashes(sent)).length, { timeout: 30_000 })
                    .toBeGreaterThan(0);
                const [hash] = await content.blobHashes(sent);
                voiceHash = hash!;
                const theirs = demo
                    .locator('li[id^="message-"]')
                    .filter({
                        has: demo.getByRole("button", {
                            name: session.text("voiceNote.playThisMessage")
                        })
                    })
                    .last();
                await expect
                    .poll(() => content.blobHashes(theirs), { timeout: 60_000 })
                    .toContain(voiceHash);
            });

            const quoted = t("quoted");
            await words("message to act on", quoted);

            await cases.run("reply: received with what it answers", async () => {
                const reply = t("reply");
                await (
                    await content.hoverButton(demo, quoted, session.text("messageList.reply"))
                ).click();
                await session.write(demo, reply);
                await demo.keyboard.press("Enter");
                await session.seen(javier, reply, 30_000);
                const row = session.rowWith(javier, reply).last();
                expect(await row.innerText(), "the reply quotes the message it answers").toContain(
                    quoted.slice(0, 20)
                );
                texts.push({ name: "reply", tag: reply });
            });

            await cases.run("reaction: the other side sees it", async () => {
                await (
                    await content.hoverButton(
                        demo,
                        quoted,
                        session.text("messageList.reactWith").replace("{emoji}", "👍")
                    )
                ).click();
                await expect
                    .poll(async () => session.rowWith(javier, quoted).last().innerText(), {
                        timeout: 30_000
                    })
                    .toContain("👍");
            });

            await cases.run("mention: received, naming the person", async () => {
                const body = t("mention");
                await session.composer(javier).click();
                await javier.keyboard.type("@Demo");
                await javier.waitForTimeout(800);
                await javier.keyboard.press("Enter");
                await javier.keyboard.type(` ${body}`);
                await javier.keyboard.press("Enter");
                await session.seen(demo, body, 30_000);
                expect(await session.rowWith(demo, body).last().innerText()).toContain("Demo");
                texts.push({ name: "mention", tag: body });
            });

            // Threads are off in direct messages and groups unless an administrator turns them on
            // (`chat.directThreads`, lib/chat/dm-threads.ts; the server refuses with errors.directThreadsOff),
            // and this install never did: the hover bar offers no thread to start, on either side.
            await cases.run(
                "thread reply: not offered in a direct message or group (off by default)",
                async () => {
                    for (const page of [javier, demo]) {
                        const reply = await content.hoverButton(
                            page,
                            quoted,
                            session.text("messageList.reply")
                        );
                        await reply.waitFor({ state: "visible", timeout: 10_000 });
                        const thread = session
                            .rowWith(page, quoted)
                            .last()
                            .getByRole("button", {
                                name: session.text("messageList.replyInAThread"),
                                exact: true
                            });
                        expect(
                            await thread.count(),
                            "Reply in a thread offered where threads are off"
                        ).toBe(0);
                        // The full menu (a right click), which every reader has; the hover bar's "More" is only
                        // on one's own messages or for a moderator, and here one of the two did not write it.
                        await session.rowWith(page, quoted).last().click({ button: "right" });
                        const menu = page.getByRole("menu").last();
                        await menu.waitFor({ state: "visible", timeout: 10_000 });
                        expect(
                            await menu
                                .getByRole("menuitem", {
                                    name: session.text("messageMenu.replyInAThread"),
                                    exact: true
                                })
                                .count(),
                            "the message menu offers a thread"
                        ).toBe(0);
                        await page.keyboard.press("Escape");
                        await menu.waitFor({ state: "hidden", timeout: 10_000 });
                        await page.mouse.move(0, 0);
                    }
                }
            );

            await cases.run("link: received as a link", async () => {
                const tag = t("link");
                const url = `https://example.com/${tag}`;
                await session.send(javier, url);
                await session.seen(demo, tag, 30_000);
                await session
                    .rowWith(demo, tag)
                    .last()
                    .locator(`a[href="${url}"]`)
                    .first()
                    .waitFor({ state: "visible", timeout: 10_000 });
                texts.push({ name: "link", tag });
            });

            // Somebody starting to write moves nothing on the other side: not the messages a
            // reader may be aiming at, and not the conversations in the rail (BUG-0171).
            await cases.run("typing: the other side's screen holds still", async () => {
                const places = () =>
                    demo.evaluate(() =>
                        [
                            ...[...document.querySelectorAll('li[id^="message-"]')].slice(-3),
                            ...document.querySelectorAll('a[href*="/chat/"]')
                        ].map((node) => Math.round(node.getBoundingClientRect().top))
                    );
                // Measured once the screen has settled from the cases before (a link's preview, a receipt).
                let before = await places();
                for (let tries = 0; tries < 20; tries++) {
                    await demo.waitForTimeout(1_000);
                    const now = await places();
                    if (JSON.stringify(now) === JSON.stringify(before)) break;
                    before = now;
                }
                const saying = session.text("typing.typingOne").replace("{name}", "Javier");
                const line = demo.getByText(saying, { exact: false }).first();
                // Typing is fire and forget, at most one signal per 2.5 s (TYPING_EVERY_MS in the
                // composer), and a lost one is covered by the next. A single burst of keys sends only
                // one, so a person who keeps writing is what this has to be: a few more words, past
                // that interval, until the other side shows the line.
                await session.write(javier, "a draft nobody sends");
                for (let tries = 0; tries < 6; tries++) {
                    if (
                        await line.waitFor({ state: "visible", timeout: 3_000 }).then(
                            () => true,
                            () => false
                        )
                    )
                        break;
                    await javier.keyboard.type(" and more");
                }
                await line.waitFor({ state: "visible", timeout: 3_000 });
                expect(await places(), "rows moved when the other side started typing").toEqual(
                    before
                );
                await javier.keyboard.press("ControlOrMeta+A");
                await javier.keyboard.press("Backspace");
            });

            await cases.run("edit: the other side sees the new words only", async () => {
                const before = t("before-edit");
                const after = t("after-edit");
                await session.send(javier, before);
                await session.seen(demo, before, 30_000);
                // The hover bar's own menu (More for this message): Edit puts the words back in the composer.
                await content.messageMenu(javier, before, session.text("messageList.edit"));
                const editing = javier
                    .getByText(session.text("composer.editingAMessage"), { exact: false })
                    .first();
                await editing.waitFor({ state: "visible", timeout: 10_000 });
                // Typed straight away, with the menu still fading out under the pointer, as a person
                // does: a menu on its way out used to take the caret back, and the letters with it
                // (BUG-0223).
                // The composer takes the cursor once the menu has let go of it; a person types after that.
                // A person reads the box before correcting it: the message's own words are in it first.
                const editor = session.composer(javier);
                await expect.poll(() => editor.innerText(), { timeout: 10_000 }).toContain(before);
                // Where the focus went instead, when it is not in the box: that is the bug to chase.
                const focusedOn = () =>
                    editor.evaluate((node) => {
                        const on = document.activeElement;
                        if (on && node.contains(on)) return "the composer";
                        return on ? on.outerHTML.slice(0, 200) : "nothing";
                    });
                await expect.poll(focusedOn, { timeout: 10_000 }).toBe("the composer");
                await javier.keyboard.press("ControlOrMeta+A");
                await javier.keyboard.type(after);
                await expect.poll(() => editor.innerText(), { timeout: 10_000 }).toContain(after);
                await javier.keyboard.press("Enter");
                await editing.waitFor({ state: "hidden", timeout: 15_000 });
                await session.seen(demo, after, 30_000);
                await expect
                    .poll(() => session.rowWith(demo, before).count(), { timeout: 15_000 })
                    .toBe(0);
                texts.push({ name: "edit", tag: after });
            });

            await cases.run("delete: gone from the other side", async () => {
                const body = t("delete");
                await session.send(javier, body);
                await session.seen(demo, body, 30_000);
                await content.messageMenu(javier, body, session.text("messageList.delete"));
                await javier
                    .getByRole("dialog")
                    .getByRole("button", {
                        name: session.text("deleteMessage.delete"),
                        exact: true
                    })
                    .click();
                await expect
                    .poll(() => session.rowWith(demo, body).count(), { timeout: 30_000 })
                    .toBe(0);
                await expect
                    .poll(() => session.rowWith(javier, body).count(), { timeout: 15_000 })
                    .toBe(0);
            });

            // Forward is on the message's full menu (right click), not the hover bar's short one.
            // Into the sealed group, the one target whose name is its own (a group of two is drawn
            // with the other person's name, so "Demo" names three conversations here).
            // A sealed destination gets a new sealed message the forwarder's page made (Signal's way):
            // the words, marked Forwarded and naming nobody, then the note as a message of its own.
            await cases.run("forward: arrives in the other conversation, readable", async () => {
                const target = seed.channels.sealedGroup;
                const name = "Sealed group";
                const note = t("forward-note");
                if (target !== channel) await session.openChat(demo, target);
                const before = await session.rowWith(demo, quoted).count();
                await content.contextMenu(javier, quoted, session.text("messageMenu.forward"));
                const dialog = javier.getByRole("dialog");
                await dialog.getByPlaceholder(session.text("forward.findAPersonAGroup")).fill(name);
                const row = dialog.getByRole("button", { name, exact: false }).first();
                // Offered: this page seals, so the sealed group is not shown disabled.
                expect(await row.isDisabled(), "the sealed group is offered disabled").toBe(false);
                await row.click();
                await expect
                    .poll(
                        () => dialog.getByText(session.text("forward.sealedArrivesAsCopy")).count(),
                        { timeout: 15_000 }
                    )
                    .toBe(1);
                await dialog.getByLabel(session.text("forward.saySomethingAboutIt")).fill(note);
                await dialog
                    .getByRole("button", { name: /^Forward/ })
                    .last()
                    .click();
                await dialog.waitFor({ state: "hidden", timeout: 30_000 });
                await expect
                    .poll(() => session.rowWith(demo, quoted).count(), { timeout: 30_000 })
                    .toBeGreaterThan(before);
                // The copy is marked, on the reader and on the sender.
                const copy = session.rowWith(demo, quoted).last();
                await expect
                    .poll(
                        () =>
                            copy
                                .getByText(session.text("messageList.forwarded"), { exact: true })
                                .count(),
                        { timeout: 15_000 }
                    )
                    .toBe(1);
                await session.seen(demo, note, 30_000);
                if (target !== channel) {
                    await session.openChat(javier, target);
                    await session.seen(javier, note, 30_000);
                    await expect
                        .poll(
                            () =>
                                session
                                    .rowWith(javier, quoted)
                                    .last()
                                    .getByText(session.text("messageList.forwarded"), {
                                        exact: true
                                    })
                                    .count(),
                            { timeout: 15_000 }
                        )
                        .toBe(1);
                    await session.openChat(javier, channel);
                    await session.openChat(demo, channel);
                }
            });

            // View once, the whole round trip: sent, received closed, opened once on the
            // web, gone for the reader afterwards, and "Opened" on the sender.
            const openOnce = session.text("viewOnce.open");
            const openers = (scope: Page | Locator) =>
                scope.getByRole("button", { name: openOnce });
            const openedOnSender = () =>
                javier.locator('li[id^="message-"]').filter({
                    hasText: kind === "dm" ? session.text("viewOnce.opened") : /Opened by 1 person/
                });
            // The rows still waiting to be opened, by id: an earlier case can leave one unopened
            // (test 6 sends one here), and the list only renders what is near the bottom, so that
            // older row can come into view after the send and look new. The one just sent is the
            // newest message: the last row of the conversation, and still to be opened.
            const waitingRows = (page: Page) =>
                page
                    .locator('li[id^="message-"]')
                    .filter({ has: openers(page) })
                    .evaluateAll((rows) => rows.map((row) => row.id));
            const newestWaiting = async (page: Page) => {
                const last = page.locator('li[id^="message-"]').last();
                return (await openers(last).count()) > 0
                    ? ((await last.getAttribute("id")) ?? "")
                    : "";
            };
            const roundTrip = async (
                send: () => Promise<void>,
                expectInside: (viewer: Locator) => Promise<void>
            ) => {
                const waiting = await openers(demo).count();
                const before = new Set(await waitingRows(demo));
                const seenOpened = await openedOnSender().count();
                await send();
                await expect
                    .poll(() => openers(demo).count(), { timeout: 30_000 })
                    .toBeGreaterThan(waiting);
                let fresh = "";
                await expect
                    .poll(
                        async () => {
                            const newest = await newestWaiting(demo);
                            fresh = newest && !before.has(newest) ? newest : "";
                            return fresh;
                        },
                        { timeout: 30_000 }
                    )
                    .not.toBe("");
                expect(
                    await javier.getByText(STRINGS.notSent).count(),
                    `"${STRINGS.notSent}" on the sender`
                ).toBe(0);
                // The sender cannot open their own.
                expect(
                    await openers(javier).count(),
                    "the sender is offered to open their own"
                ).toBe(0);
                await demo.bringToFront();
                await openers(demo.locator(`li[id="${fresh}"]`))
                    .first()
                    .click();
                const viewer = demo.locator("[data-view-once-viewer]");
                await viewer.waitFor({ state: "visible", timeout: 30_000 });
                await expectInside(viewer);
                // No way to keep it: no download link and no forward in the viewer.
                expect(
                    await viewer.locator("a[download]").count(),
                    "a download link in the viewer"
                ).toBe(0);
                // The footer's button; the dialog's own corner X has the same name.
                await viewer
                    .getByRole("button", { name: session.text("viewOnce.close"), exact: true })
                    .first()
                    .click();
                await viewer.waitFor({ state: "hidden", timeout: 15_000 });
                // Gone for the reader: it no longer opens, here or after a reload. Counted on its own
                // row: an older one left unopened can come into view meanwhile and is not this one.
                const row = demo.locator(`li[id="${fresh}"]`);
                expect(
                    await openers(row).count(),
                    "still offered to open after it was opened"
                ).toBe(0);
                await expect
                    .poll(() => openedOnSender().count(), { timeout: 30_000 })
                    .toBeGreaterThan(seenOpened);
                await demo.reload();
                await session.composer(demo).waitFor({ state: "visible", timeout: 60_000 });
                await row.waitFor({ state: "attached", timeout: RELOAD_BUDGET_MS });
                await expect
                    .poll(() => openers(row).count(), { timeout: RELOAD_BUDGET_MS })
                    .toBe(0);
            };

            await cases.run(
                "view once with an image: received, opened once, gone, and the sender sees it opened",
                () =>
                    roundTrip(
                        async () => {
                            const image = content.png(`once-${kind}.png`);
                            await content.drop(javier, [image]);
                            await javier.waitForTimeout(1_000);
                            // The file's timer opens a menu of how long it stays open; "until closed" is the plain view once.
                            await javier
                                .getByRole("button", {
                                    name: session
                                        .text("viewOnce.chooseNamed")
                                        .replace("{name}", image.name),
                                    exact: true
                                })
                                .first()
                                .click();
                            await javier
                                .getByRole("menuitem", {
                                    name: session.text("viewOnce.untilClosed"),
                                    exact: true
                                })
                                .click();
                            await javier
                                .getByRole("button", { name: STRINGS.send, exact: true })
                                .first()
                                .click();
                        },
                        async (viewer) => {
                            await viewer
                                .locator("img")
                                .first()
                                .waitFor({ state: "attached", timeout: 15_000 });
                            expect(
                                await viewer.locator("img").first().getAttribute("draggable"),
                                "the picture can be dragged out"
                            ).toBe("false");
                        }
                    )
            );

            await cases.run(
                "view once with a text: received, opened once, gone, and the sender sees it opened",
                async () => {
                    const words = t("once-text");
                    await roundTrip(
                        async () => {
                            await session.write(javier, words);
                            await javier
                                .getByRole("button", { name: STRINGS.moreWaysToSend, exact: true })
                                .first()
                                .click();
                            await javier.getByRole("menuitem", { name: STRINGS.sendOnce }).click();
                        },
                        async (viewer) => {
                            await expect
                                .poll(() => viewer.innerText(), { timeout: 15_000 })
                                .toContain(words);
                        }
                    );
                    // The words never sat in the conversation itself.
                    expect(
                        await session.rowWith(demo, words).count(),
                        "the view-once words are in the conversation"
                    ).toBe(0);
                }
            );

            // The sender, after a reload: everything it sent is still readable and opens.
            // A case of its own, so a sender that does not come back still leaves the table below.
            await cases.run("sender: the conversation opens again after a reload", async () => {
                await javier.reload();
                await session.composer(javier).waitFor({ state: "visible", timeout: 60_000 });
            });
            for (const item of texts)
                await cases.run(`${item.name}: sender after reload`, () =>
                    session.seen(javier, item.tag, RELOAD_BUDGET_MS).then(() => undefined)
                );
            for (const item of filed)
                await cases.run(`${item.name}: sender after reload`, () =>
                    content.expectFiles(javier, item.tag, item.files)
                );
            if (voiceHash)
                await cases.run("voice note: sender after reload", async () => {
                    const mine = javier
                        .locator('li[id^="message-"]')
                        .filter({
                            has: javier.getByRole("button", {
                                name: session.text("voiceNote.playThisMessage")
                            })
                        })
                        .last();
                    await expect
                        .poll(() => content.blobHashes(mine), { timeout: RELOAD_BUDGET_MS })
                        .toContain(voiceHash);
                });

            // A device that signs in only now: the same account, a browser that never saw any of it.
            const late = await as("demo", `demo-late-${kind}`);
            await session.openChat(late, channel);
            for (const item of texts)
                await cases.run(`${item.name}: late device`, () =>
                    session.seen(late, item.tag, LATE_BUDGET_MS).then(() => undefined)
                );
            for (const item of filed)
                await cases.run(`${item.name}: late device`, () =>
                    content.expectFiles(late, item.tag, item.files, LATE_BUDGET_MS)
                );
            if (voiceHash)
                await cases.run("voice note: late device", async () => {
                    const theirs = late
                        .locator('li[id^="message-"]')
                        .filter({
                            has: late.getByRole("button", {
                                name: session.text("voiceNote.playThisMessage")
                            })
                        })
                        .last();
                    await expect
                        .poll(() => content.blobHashes(theirs), { timeout: LATE_BUDGET_MS })
                        .toContain(voiceHash);
                });
            expect(
                await session
                    .emptyBubbles(late, [
                        ...texts.map((item) => item.tag),
                        ...filed.map((item) => item.tag),
                        STRINGS.waiting,
                        STRINGS.sealingOn,
                        session.text("viewOnce.label")
                    ])
                    .then((rows) => rows.filter((row) => row.trim() === "")),
                "empty bubbles on the late device"
            ).toEqual([]);

            report(
                `### Sealed ${kind}: ${cases.results.length - cases.failed.length} of ${cases.results.length} cases passed`
            );
            report(`| case | result |\n| --- | --- |`);
            for (const result of cases.results)
                report(`| ${result.name} | ${result.ok ? "pass" : `FAIL: ${result.why}`} |`);
            writeFileSync(
                join(ARTIFACTS, `cases-${kind}.json`),
                `${JSON.stringify(cases.results, null, 4)}\n`
            );
            expect(cases.failed, "failed cases").toEqual([]);
        }, 1_200_000);
    }
});
