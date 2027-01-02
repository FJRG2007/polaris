/**
 * The Polar screen tour: a production build, a real database, real Code
 * sessions and a scripted model (../polar-code/stub/model-stub.mjs, the TOUR-
 * scripts). First what Polar does, then a picture of every screen, dark and
 * light at desktop width, on a phone, and in Spanish, each held to the checks
 * in support/checks.ts. The pictures and their index are the run's artifact.
 */

import { join } from "node:path";
import { prisma } from "@polaris/db";
import { fileURLToPath } from "node:url";
import * as checks from "./support/checks";
import { pastNewYear } from "../new-year-seen";
import { STOPS, type Stop } from "./support/stops";
import { hydrationProbe } from "./support/hydration-probe";
import * as code from "../polar-code/support/session";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";

const OUT = process.env.E2E_ARTIFACTS_DIR ?? "tour-artifacts";
const SHOTS = join(OUT, "screens");
const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const WAIT = 60_000;

type Locale = "en-US" | "es-ES";

/** One catalog string of the `polar` namespace in the language asked for. */
function word(key: string, locale: Locale = "en-US"): string {
    const file = fileURLToPath(new URL(`../../../messages/${locale}/polar.json`, import.meta.url));
    let node: unknown = JSON.parse(readFileSync(file, "utf8"));
    for (const part of key.split(".")) node = (node as Record<string, unknown> | undefined)?.[part];
    if (typeof node !== "string") throw new Error(`polar.${key} is not in messages/${locale}/polar.json`);
    return node;
}

let browser: Browser;
let context: BrowserContext;
let page: Page;
/** The page a failure is photographed on: the one the running test drives. */
let onScreen: () => Page = () => page;
let userId = "";
let thread = "";
let session = "";
let agent = "";
const errors: string[] = [];
const shots: { stop: string; variant: string; file: string }[] = [];

/**
 * Not the page's fault: a request the next page canceled, the network changing
 * because a session's container joined it, and the chat keys' route, which
 * answers 404 until that feature is switched on (`lib/chat/e2ee/handlers.ts`).
 * Nor an editor extension this build was made without, or a layout another page
 * stored first: it is merged and sent again (`workbench/layout-keeper.ts`).
 */
const EXPECTED_ERRORS =
    /favicon|ERR_ABORTED|ERR_NETWORK_CHANGED|404 \(Not Found\) \S*\/api\/(e2ee\/keys|vscode\/extension\/version)|409 \(Conflict\) \S*\/api\/polar\/workbench/;

function watch(target: Page): void {
    target.on("pageerror", (error) => errors.push(`${new URL(target.url()).pathname}: ${error.message}`));
    target.on("console", (message) => {
        if (message.type() !== "error") return;
        const text = `${new URL(target.url()).pathname}: ${message.text()} ${message.location().url}`;
        if (!EXPECTED_ERRORS.test(text)) errors.push(text.slice(0, 400));
    });
    // Why a file never came, which a failed script's own message leaves out.
    target.on("requestfailed", (request) => {
        const why = request.failure()?.errorText ?? "";
        if (!why.includes("ERR_ABORTED")) console.error(`FAILED REQUEST ${request.url()} ${why}`);
    });
}

async function open(locale: Locale, username: string, viewport: { width: number; height: number }) {
    const phone = viewport.width < 500;
    // No permission is granted, so the voice screen is toured as it looks when
    // the microphone is refused.
    const made = await browser.newContext({
        baseURL: code.BASE_URL,
        locale,
        viewport,
        isMobile: phone,
        hasTouch: phone
    });
    await pastNewYear(made);
    const signed = await code.signIn(made, username);
    await made.addInitScript(hydrationProbe);
    watch(signed);
    return { context: made, page: signed };
}

const composer = () => page.getByRole("textbox", { name: word("composer.label") }).last();

async function say(text: string): Promise<void> {
    await composer().waitFor({ timeout: WAIT });
    await composer().fill(text);
    await page.getByRole("button", { name: word("actions.send"), exact: true }).last().click();
}

/** Text a person can read in the conversation. */
async function reads(text: string, timeout = WAIT): Promise<void> {
    await page.getByText(text).last().waitFor({ state: "visible", timeout });
}

/** Choose a model in the composer's picker by what its row says. */
async function chooseModel(search: string): Promise<void> {
    // A title moves to `data-polaris-title` once the pointer has been over it.
    const title = word("picker.title");
    const trigger = `button[title="${title}"]:visible, button[data-polaris-title="${title}"]:visible, button[aria-label^="${word("code.model")}:"]:visible`;
    await page.locator(trigger).last().click();
    await page.getByPlaceholder(word("picker.search")).fill(search);
    await page.getByRole("menu").last().getByText(new RegExp(search, "i")).first().click();
    await page.keyboard.press("Escape");
}

/** Wait for a page to stop loading: the network quiet and no busy region. */
async function settled(target: Page): Promise<void> {
    await target.waitForLoadState("networkidle", { timeout: 8_000 }).catch(() => undefined);
    await target
        .waitForFunction(() => !document.querySelector('[aria-busy="true"]'), undefined, { timeout: 15_000 })
        .catch(() => undefined);
}

async function shoot(target: Page, stop: string, variant = "dark-1440"): Promise<void> {
    const file = `${stop}--${variant}.png`;
    await target.screenshot({ path: join(SHOTS, file), animations: "disabled" });
    shots.push({ stop, variant, file });
}

/** A session's own buttons sit behind one in its tab's strip. */
async function unfold(target: Page, locale: Locale = "en-US"): Promise<void> {
    const fold = target.locator(`button[aria-label="${word("bench.tools", locale)}"]:visible`).first();
    if (await fold.isVisible()) await fold.click();
}

/** The account's own theme, read by the server on the next page. */
async function theme(id: "dark" | "light"): Promise<void> {
    await prisma.user.update({ where: { id: userId }, data: { displayPrefs: JSON.stringify({ theme: id }) } });
}

/** The agent whose page the tour opens: made once, or the one already there. */
async function makeAgent(target: Page): Promise<string> {
    const url = `${code.BASE_URL}/api/polar/always-on`;
    const made = await target.request.post(url, {
        headers: { origin: code.BASE_URL },
        data: { name: "Tour agent", instructions: "Summarize what changed today." }
    });
    if (made.ok()) return ((await made.json()) as { id: string }).id;
    const listed = (await (await target.request.get(url)).json()) as { agents?: { id: string }[] };
    const first = listed.agents?.[0]?.id;
    if (!first) throw new Error(`making an agent answered ${made.status()}`);
    return first;
}

/** Start a Code session. Queued or not, it opens as a tab. */
async function startSession(prompt: string, token = code.readSeed().cliToken): Promise<string> {
    const response = await fetch(`${code.BASE_URL}/api/v1/sessions`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ prompt, agent: code.AGENT })
    });
    const body = (await response.json().catch(() => null)) as { session?: { id?: string } } | null;
    if (!body?.session?.id)
        throw new Error(`starting a session answered ${response.status}: ${JSON.stringify(body)}`);
    return body.session.id;
}

beforeAll(async () => {
    mkdirSync(SHOTS, { recursive: true });
    userId = code.readSeed().userId;
    browser = await chromium.launch({ headless: true, args: code.browserArgs() });
    ({ context, page } = await open("en-US", "tour", DESKTOP));
    await context.tracing.start({ screenshots: true, snapshots: true });
    agent = await makeAgent(page);
});

afterEach(async (test) => {
    if (test.task.result?.state !== "fail") return;
    const name = test.task.name.replace(/[^a-z0-9]+/gi, "-").toLowerCase();
    const target = onScreen();
    const why = (test.task.result.errors ?? []).map((error) => error.message).join("\n\n");
    // Printed as it happens: the reporter says it only when the whole file ends.
    console.error(`FAILED ${test.task.name}\n${why.slice(0, 2_000)}`);
    await target.screenshot({ path: join(OUT, `failed-${name}.png`) }).catch(() => undefined);
    writeFileSync(join(OUT, `failed-${name}.txt`), `${target.url()}\n\n${why}\n`);
});

afterAll(async () => {
    const rows = [...new Set(shots.map((shot) => shot.stop))].map((stop) => {
        const cells = shots
            .filter((shot) => shot.stop === stop)
            .map(
                (shot) =>
                    `<figure><a href="screens/${shot.file}"><img loading="lazy" width="320" src="screens/${shot.file}" alt="${stop} ${shot.variant}"></a><figcaption>${shot.variant}</figcaption></figure>`
            )
            .join("");
        return `<h2 id="${stop}">${stop}</h2><div style="display:flex;gap:12px;align-items:flex-start">${cells}</div>`;
    });
    writeFileSync(
        join(OUT, "index.html"),
        `<!doctype html>\n<meta charset="utf-8"><title>Polar tour</title>\n<body style="font:14px sans-serif">\n${rows.join("\n")}\n`
    );
    await context?.tracing.stop({ path: join(OUT, "trace.zip") }).catch(() => undefined);
    await browser?.close();
    await prisma.$disconnect();
});

describe("what Polar does", () => {
    it("shows a newcomer around without getting in the way", async () => {
        await page.goto("/polar?new=1");
        const around = page.getByRole("region", { name: word("bench.tour.title") });
        await around.waitFor({ timeout: WAIT });
        // Beside the work: what is being written goes on.
        await composer().click();
        await page.keyboard.type("still typing");
        expect(await composer().inputValue()).toContain("still typing");
        await shoot(page, "welcome");
        await composer().fill("");
        await around.getByRole("button", { name: word("bench.tour.skip") }).click();
        await around.waitFor({ state: "hidden", timeout: WAIT });
        await page.reload();
        await composer().waitFor({ timeout: WAIT });
        await settled(page);
        expect(await around.count()).toBe(0);
    });

    it("answers, with its thinking", async () => {
        await page.goto("/polar?new=1");
        await composer().waitFor({ timeout: WAIT });
        await chooseModel("e2e-model");
        await say("TOUR-THINK what can you do?");
        await reads("The tour answer is ready.");
        const row = await prisma.polarThread.findFirstOrThrow({
            where: { userId },
            orderBy: { createdAt: "desc" },
            select: { id: true }
        });
        thread = row.id;
        await shoot(page, "chat-thinking");
    });

    it("draws a visual answer", async () => {
        await say("TOUR-CHART show a bar chart of runs per day");
        await reads("Chart drawn.");
        await reads("Runs per day");
        await shoot(page, "chat-visual");
    });

    it("C9: shows a connector's own view, which works and asks before it changes anything", async () => {
        const made = await page.request.post(`${code.BASE_URL}/api/polar/connectors`, {
            headers: { origin: code.BASE_URL },
            data: { name: "Tour board", url: `${code.STUB_URL}/mcp` }
        });
        expect(made.status()).toBe(201);
        // A new chat: what its first step drew is drawn as any other's.
        await page.goto("/polar?new=1");
        await composer().waitFor({ timeout: WAIT });
        await chooseModel("e2e-model");
        await say("TOUR-BOARD show me the board");
        await reads("Board shown.");
        const label = word("connectorApp.label").replace("{name}", "Tour board");
        const view = page.frameLocator(`iframe[title="${label}"]`);
        await view.getByText("Board of Tour").waitFor({ timeout: WAIT });
        await view.getByText("Second card").waitFor({ timeout: WAIT });
        await shoot(page, "chat-connector-view");
        await view.getByRole("button", { name: "Add a card" }).click();
        const run = page.getByRole("button", { name: word("approval.run"), exact: true }).last();
        await run.waitFor({ timeout: WAIT });
        expect(await view.getByText("Third card").count()).toBe(0);
        await shoot(page, "chat-connector-view-asks");
        await run.click();
        await view.getByText("Third card").waitFor({ timeout: WAIT });
        // What the view shows now goes to the model with the next message.
        await say("TOUR-AFTER how many cards are there?");
        await reads("Tour reply for TOUR-AFTER.");
        const sent = await (await fetch(`${code.STUB_URL}/_e2e/requests`)).text();
        expect(sent).toContain("BOARD-NOTE three cards");
        // And it is still there after a reload.
        await page.reload();
        await view.getByText("Board of Tour").waitFor({ timeout: WAIT });
    });

    it("shows a refused request as a failure the person can act on", async () => {
        await say("TOUR-ERROR please fail");
        await page.getByRole("button", { name: word("actions.tryAgain") }).last().waitFor({ timeout: WAIT });
        await shoot(page, "chat-error");
    });

    it("moves to the next key on a 429 and still answers", async () => {
        await say("TOUR-429 are you there?");
        await reads("Tour reply for TOUR-429.");
        const asked = (await code.stubRequests()).filter(
            (request) =>
                request.path.endsWith("/chat/completions") &&
                code.userTexts([request]).at(-1)?.includes("TOUR-429")
        );
        const keys = asked.map((request) => (request as unknown as { key: string }).key);
        expect(new Set(keys).size).toBe(2);
    });

    it("changes the model mid-conversation and carries the context", async () => {
        await chooseModel("Claude");
        await say("TOUR-SWITCH and now?");
        await reads("Tour reply for TOUR-SWITCH.");
        const asked = (await code.stubRequests()).filter(
            (request) =>
                request.path.endsWith("/messages") &&
                // Not the next-message suggestion, which reads only the end.
                !JSON.stringify(request.body).includes("You predict the next message") &&
                JSON.stringify(request.body).includes("TOUR-SWITCH")
        );
        expect(asked.length).toBeGreaterThan(0);
        expect(JSON.stringify(asked.at(-1)!.body)).toContain("TOUR-429");
        await chooseModel("e2e-model");
    });

    it("loses nothing to a reload in the middle of an answer", async () => {
        await say("TOUR-SLOW count slowly");
        await reads("tour-3");
        await page.reload();
        await reads("TOUR-SLOW count slowly");
        await reads("tour-slow-end", 90_000);
        await reads("Tour reply for TOUR-SWITCH.");
    });

    it("C2: finishes an answer whose tab was closed", async () => {
        await say("TOUR-SLOW answer while I am away");
        // Closed as soon as it is on screen, before any of its answer.
        await reads("TOUR-SLOW answer while I am away");
        const left = page.url();
        await page.close();
        page = await context.newPage();
        watch(page);
        // Long enough for the answer to end with nobody reading it.
        await page.waitForTimeout(12_000);
        await page.goto(left);
        const mine = page.getByText("TOUR-SLOW answer while I am away").last();
        await mine.waitFor({ timeout: WAIT });
        // The answer under that message, not the one to the message before it.
        await expect.poll(() => page.getByText("tour-slow-end").count(), { timeout: WAIT }).toBe(2);
    });

    it("C3: stops, edits the message, and keeps both versions", async () => {
        await page.goto("/polar?new=1");
        await say("TOUR-SLOW the first wording");
        await reads("tour-2");
        const stop = page.getByRole("button", { name: word("actions.stop"), exact: true }).last();
        await stop.click();
        await stop.waitFor({ state: "hidden", timeout: 10_000 });
        await page.getByText("TOUR-SLOW the first wording").last().hover();
        await page.getByRole("button", { name: word("actions.edit") }).last().click();
        await reads(word("edit.editing"));
        await say("TOUR-SECOND the other wording");
        await reads("Tour reply for TOUR-SECOND.");
        await shoot(page, "chat-edited");
        await page.getByText("TOUR-SECOND the other wording").last().hover();
        await page.getByRole("button", { name: word("elements.previousVersion") }).first().click();
        await reads("tour-2");
        // The buttons come with the pointer, and the other version is elsewhere.
        await page.getByText("TOUR-SLOW the first wording").last().hover();
        await page.getByRole("button", { name: word("elements.nextVersion") }).first().click();
        await reads("Tour reply for TOUR-SECOND.");
    });

    it("C4: hands the model the text of an attached file", async () => {
        await page.goto("/polar?new=1");
        await composer().waitFor({ timeout: WAIT });
        await composer().evaluate((box) => {
            const clipboardData = new DataTransfer();
            clipboardData.items.add(
                new File(["item,price\ntour-lamp,41\n"], "prices.csv", { type: "text/csv" })
            );
            box.dispatchEvent(
                new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true })
            );
        });
        await page.getByText("prices.csv").last().waitFor({ timeout: WAIT });
        await settled(page);
        await shoot(page, "chat-attachment");
        await say("TOUR-FILE what does the lamp cost?");
        await reads("Tour reply for TOUR-FILE.");
        const asked = (await code.stubRequests()).filter((request) => {
            const body = JSON.stringify(request.body);
            return body.includes("TOUR-FILE") && body.includes("tour-lamp,41");
        });
        expect(asked.length).toBeGreaterThan(0);
    });

    it("C8: opens at once with five hundred chats and finds an old one", async () => {
        const old = Date.now() - 400 * 86_400_000;
        const title = "Quarterly lighthouse budget";
        await prisma.polarThread.createMany({
            data: Array.from({ length: 499 }, (_, index) => ({
                userId,
                title: `Earlier chat ${index}`,
                createdAt: new Date(old),
                updatedAt: new Date(old + index * 60_000)
            }))
        });
        await prisma.polarThread.create({
            data: {
                userId,
                title,
                createdAt: new Date(old),
                updatedAt: new Date(old),
                messages: {
                    create: {
                        id: "tour-lighthouse",
                        role: "user",
                        parts: [{ type: "text", text: "How much is left for the lighthouse?" }]
                    }
                }
            }
        });
        await page.goto("/polar?new=1");
        await composer().waitFor({ timeout: 10_000 });
        await page
            .getByRole("navigation", { name: word("history.title") })
            .getByRole("button", { name: word("bench.search"), exact: true })
            .click();
        await page.getByRole("searchbox", { name: word("history.searchLabel") }).fill("lighthouse");
        await page.getByRole("button", { name: title }).last().click({ timeout: 10_000 });
        await reads("How much is left for the lighthouse?");
    });

    it("opens the / and @ menus", async () => {
        await page.goto("/polar?new=1");
        await composer().waitFor({ timeout: WAIT });
        for (const [mark, name] of [["/", "slash"], ["@", "mention"]] as const) {
            await composer().fill("");
            await composer().pressSequentially(mark);
            await page.getByRole("listbox").last().waitFor({ timeout: WAIT });
            await settled(page);
            await shoot(page, `chat-${name}-menu`);
            await page.keyboard.press("Escape");
        }
        await composer().fill("");
    });

    it("holds a goal and shows where it stands", async () => {
        await say("/goal finish the tour TOUR-GOAL");
        const clear = page.getByRole("button", { name: word("goal.clear") });
        await clear.waitFor({ timeout: WAIT });
        await shoot(page, "chat-goal");
        await clear.click();
    });

    it("asks several models at once", async () => {
        await page.goto("/polar?new=1");
        await composer().waitFor({ timeout: WAIT });
        await composer().fill("TOUR-COMPARE which is better?");
        await page.getByRole("button", { name: word("compare.open") }).last().click();
        const send = page.getByRole("button", { name: word("compare.send") });
        await send.waitFor({ timeout: WAIT });
        if (await send.isDisabled()) await page.getByRole("button", { name: word("compare.add") }).click();
        await send.click();
        await code.eventually("both models were asked", WAIT, async () => {
            const asked = (await code.stubRequests()).filter((request) =>
                JSON.stringify(request.body).includes("TOUR-COMPARE")
            );
            const models = asked.map((request) => (request.body as { model?: string }).model);
            return new Set(models).size >= 2 ? asked : null;
        });
        await settled(page);
        await shoot(page, "chat-comparison");
    });

    it("runs two Code sessions as tabs", async () => {
        session = await startSession("E2E-TOOLS tour session one");
        const second = await startSession("E2E-TOUR tour session two");
        await page.goto(`/polar?session=${session}`);
        await code.replyBox(page).waitFor({ timeout: 240_000 });
        await page.goto(`/polar?session=${second}`);
        const tabs = page.getByRole("tablist", { name: word("bench.tabs") }).first().getByRole("tab");
        await expect.poll(() => tabs.count(), { timeout: WAIT }).toBeGreaterThanOrEqual(2);
        await code.replyBox(page).first().waitFor({ timeout: 240_000 });
        await settled(page);
        await shoot(page, "code-tabs");
    });

    it("splits the workbench in two", async () => {
        const menus = page.getByRole("button", { name: word("bench.paneMenu") });
        await menus.first().click();
        await page.getByRole("menuitem", { name: word("bench.splitRight") }).click();
        await expect.poll(() => menus.count(), { timeout: WAIT }).toBeGreaterThanOrEqual(2);
        await code.replyBox(page).first().waitFor({ timeout: 240_000 });
        await settled(page);
        await shoot(page, "code-split");
        // D7: the split and its tabs are there after a reload.
        const tabs = page.getByRole("tablist", { name: word("bench.tabs") }).getByRole("tab");
        const before = await tabs.count();
        await page.waitForTimeout(3_000);
        await page.reload();
        await code.replyBox(page).waitFor({ timeout: 240_000 });
        await expect.poll(() => menus.count(), { timeout: WAIT }).toBeGreaterThanOrEqual(2);
        await expect.poll(() => tabs.count(), { timeout: WAIT }).toBe(before);
    });

    it("shows files, an editor, source control and changes", async () => {
        await page.goto(`/polar?session=${session}`);
        await code.replyBox(page).waitFor({ timeout: 240_000 });
        const show = page.getByRole("button", { name: word("bench.dock.show") });
        if (await show.isVisible()) await show.click();
        const dock = page.getByRole("tablist", { name: word("bench.dock.title") });
        await dock.getByRole("tab", { name: word("code.pane.files"), exact: true }).click();
        await page.getByRole("button", { name: word("bench.files.newFile") }).click();
        const field = page.getByRole("textbox", { name: word("bench.files.newFile") });
        await field.fill("tour.txt");
        await field.press("Enter");
        await page.getByText("tour.txt").first().waitFor({ timeout: WAIT });
        // D5: what is typed is saved, and the lines selected reach the agent.
        await page.getByRole("textbox", { name: "tour.txt" }).last().click();
        await page.keyboard.type("first tour line");
        await page.keyboard.press("Control+s");
        await page.getByText(word("bench.editor.unsaved")).waitFor({ state: "hidden", timeout: WAIT });
        await page.keyboard.press("Control+a");
        await page.getByText(word("bench.editor.saving")).waitFor({ state: "hidden", timeout: WAIT });
        // The save must leave the selection, and with it the buttons, where they were.
        await shoot(page, "code-editor");
        await page.getByRole("button", { name: word("bench.editor.addToChat") }).last().click();
        await code.reply(page, "E2E-LINES what do these lines say?");
        await code.eventually("the agent got the lines", 120_000, async () => {
            const asked = code
                .userTexts(code.agentTurns(await code.stubRequests()))
                .filter((text) => text.includes("E2E-LINES") && text.includes("tour.txt"));
            return asked.length > 0 ? asked : null;
        });
        for (const view of ["git", "changes"]) {
            await dock.getByRole("tab", { name: word(`code.pane.${view}`), exact: true }).click();
            await settled(page);
            await shoot(page, `code-${view}`);
        }
    });

    it("pauses the session's machine and says so", async () => {
        await page.goto(`/polar?session=${session}`);
        await code.replyBox(page).waitFor({ timeout: 240_000 });
        await unfold(page);
        await page.getByRole("button", { name: word("sessionLifecycle.details.open") }).first().click();
        await page.getByRole("button", { name: word("machine.pause"), exact: true }).click({ timeout: WAIT });
        await page.getByRole("button", { name: word("machine.resume") }).first().waitFor({ timeout: WAIT });
        await page.keyboard.press("Escape");
        await reads(word("machine.banner"));
        await shoot(page, "code-paused");
        await page.getByRole("button", { name: word("machine.resume") }).first().click();
    });
});

const VARIANTS = [
    { name: "dark-1440", locale: "en-US", user: "tour", viewport: DESKTOP, theme: "dark" },
    { name: "light-1440", locale: "en-US", user: "tour", viewport: DESKTOP, theme: "light" },
    { name: "phone-390", locale: "en-US", user: "tour", viewport: PHONE, theme: "dark" },
    { name: "es-ES-1440", locale: "es-ES", user: "gira", viewport: DESKTOP, theme: "dark" }
] as const;

/** The Spanish reader's own chat, session and agent, so no Spanish stop
 *  shoots an empty screen. */
async function makeSpanish(target: Page): Promise<{ thread: string; session: string; agent: string }> {
    const { userIdEs, cliTokenEs } = code.readSeed();
    if (!userIdEs || !cliTokenEs) throw new Error("the seed has no Spanish reader: run seed.setup.ts again");
    await target.goto("/polar?new=1");
    const box = target.getByRole("textbox", { name: word("composer.label", "es-ES") }).last();
    await box.waitFor({ timeout: WAIT });
    await box.fill("TOUR-THINK ¿qué puedes hacer?");
    await target.getByRole("button", { name: word("actions.send", "es-ES"), exact: true }).last().click();
    await target.getByText("The tour answer is ready.").last().waitFor({ state: "visible", timeout: WAIT });
    const row = await prisma.polarThread.findFirstOrThrow({
        where: { userId: userIdEs },
        orderBy: { createdAt: "desc" },
        select: { id: true }
    });
    const mine = await startSession("E2E-TOOLS sesión de la gira", cliTokenEs);
    await target.goto(`/polar?session=${mine}`);
    await target
        .getByRole("textbox", { name: word("code.reply", "es-ES") })
        .first()
        .waitFor({ timeout: 240_000 });
    return { thread: row.id, session: mine, agent: await makeAgent(target) };
}

/** Go to a stop, open what it opens, take its picture and hold it to the checks. */
async function visit(
    target: Page,
    stop: Stop,
    variant: (typeof VARIANTS)[number],
    mine: { thread: string; session: string; agent: string }
): Promise<void> {
    const path = stop.path
        .replace("{thread}", mine.thread)
        .replace("{session}", mine.session)
        .replace("{agent}", mine.agent);
    errors.length = 0;
    await target.goto(path);
    await settled(target);
    const label = `${stop.name} (${variant.name})`;
    if (stop.phoneTab && variant.viewport.width < 500) {
        await target
            .getByRole("navigation", { name: word("phone.bar", variant.locale) })
            .getByRole("button", { name: word(stop.phoneTab, variant.locale) })
            .click({ timeout: 10_000 });
        await settled(target);
    }
    const phone = variant.viewport.width < 500;
    const presses = (phone ? stop.phonePress : undefined) ?? [stop.press ?? []].flat();
    if (stop.folded) await unfold(target, variant.locale);
    for (const [at, key] of presses.entries()) {
        const name = word(key, variant.locale);
        const control = target
            .getByRole("button", { name })
            .or(target.locator(`button[title="${name}"]`))
            .or(target.getByRole("menuitem", { name }))
            .filter({ visible: true })
            .last();
        const last = at === presses.length - 1;
        if (!last && (await control.count()) === 0) continue;
        // A control the phone layout keeps elsewhere is reported, not a crash.
        const pressed = await control.click({ timeout: 10_000 }).then(
            () => true,
            () => false
        );
        expect.soft(pressed, `${label}: "${name}" can be pressed`).toBe(true);
        await settled(target);
    }
    if (stop.reveal) {
        const words = word(stop.reveal, variant.locale);
        const shown = await target
            .getByText(words, { exact: true })
            .filter({ visible: true })
            .first()
            .scrollIntoViewIfNeeded({ timeout: 10_000 })
            .then(
                () => true,
                () => false
            );
        expect.soft(shown, `${label}: "${words}" is on the screen`).toBe(true);
    }
    await shoot(target, stop.name, variant.name);
    const found = await checks.controls(target, phone);
    expect.soft(await checks.rawKeys(target), `${label}: raw translation keys`).toEqual([]);
    expect.soft(await checks.overflow(target), `${label}: wider than the window`).toEqual([]);
    expect.soft(found.unnamed, `${label}: controls with no name`).toEqual([]);
    expect.soft(found.small, `${label}: too small to tap`).toEqual([]);
    // A hydration mismatch (React 418) says nothing about where in a production
    // build: keep what the server sent and what the browser drew to compare.
    if (errors.some((error) => error.includes("#418"))) {
        const sent = await target.request.get(path);
        writeFileSync(join(OUT, `hydration-${stop.name}--${variant.name}.server.html`), await sent.text());
        writeFileSync(join(OUT, `hydration-${stop.name}--${variant.name}.browser.html`), await target.content());
        const where = await target.evaluate(
            () => (window as unknown as { __hydration?: string[] }).__hydration
        );
        writeFileSync(
            join(OUT, `hydration-${stop.name}--${variant.name}.txt`),
            (where ?? ["not seen"]).join("\n\n")
        );
    }
    expect.soft(errors, `${label}: console errors`).toEqual([]);
}

describe.each(VARIANTS)("every screen, $name", (variant) => {
    let own: { context: BrowserContext; page: Page };
    let mine: { thread: string; session: string; agent: string };

    beforeAll(async () => {
        if (variant.user === "tour") await theme(variant.theme);
        own = await open(variant.locale, variant.user, variant.viewport);
        onScreen = () => own.page;
        mine = variant.user === "gira" ? await makeSpanish(own.page) : { thread, session, agent };
    }, 360_000);

    afterAll(async () => {
        await own?.context.close();
    });

    it.each(STOPS)("$name", { timeout: 90_000 }, async (stop) => {
        await visit(own.page, stop, variant, mine);
    });
});
