/**
 * Notes in a real browser, against a production build and a real database:
 * make a note, rename it, delete it and get it back from the trash, move one
 * under another, link two, and jump between them with the switcher.
 *
 * What the unit tests could not see: the screen froze when the open note was
 * deleted, and every action waited on a full page fetch. So each step here
 * also asserts it is drawn before the server could have answered (a short
 * deadline) and that it is still true after a reload (the server has it).
 *
 * The scenarios run in order on one signed-in page; each starts from what the
 * one before left.
 */

import { pastNewYear } from "../new-year-seen";
import { join } from "node:path";
import * as session from "./support/session";
import { mkdirSync, writeFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type BrowserContext, type Locator, type Page } from "playwright";

const seed = session.readSeed();
const ARTIFACTS = process.env.E2E_ARTIFACTS_DIR ?? "";

/** The backlinks heading for one note: the plural's `one` form. */
const LINKED_FROM: string = (() => {
    const one = session.text("view.backlinksTitle").match(/one \{([^}]*)\}/)?.[1];
    if (!one) throw new Error("notes.view.backlinksTitle has no `one` form to look for");
    return one.replace("#", "1");
})();

/** Drawn at once: well under any round trip through a server action and a page fetch. */
const AT_ONCE = 1_500;
/** Long enough for a busy runner to write and answer. */
const SETTLED = 30_000;

let browser: Browser;
let context: BrowserContext;
let page: Page;

const tree = () => page.getByRole("complementary", { name: session.text("tree.label") });
const row = (title: string): Locator => tree().getByRole("button", { name: title, exact: false }).first();
const titleField = () => page.getByLabel(session.text("view.titleLabel"));
const editor = () => page.getByLabel(session.text("view.bodyLabel"));
const savedLine = () => page.getByText(session.prefix("view.saved")).first();

async function openNotes(query = ""): Promise<void> {
    await page.goto(`/notes${query}`);
    await tree().waitFor({ timeout: SETTLED });
}

/**
 * Wait until what was typed is on the server. The save line says "Unsaved
 * changes" the moment anything is typed and "Saving" while the write is out,
 * so neither on screen, and "Saved" in their place, is the server's answer.
 */
async function settled(): Promise<void> {
    const pending = async () =>
        (await page.getByText(session.text("view.unsaved"), { exact: true }).count()) +
        (await page.getByText(session.text("view.saving"), { exact: true }).count());
    await expect.poll(pending, { timeout: SETTLED }).toBe(0);
    await savedLine().waitFor({ timeout: SETTLED });
}

beforeAll(async () => {
    browser = await chromium.launch({ headless: true, args: ["--mute-audio"] });
    context = await browser.newContext({
        baseURL: session.BASE_URL,
        locale: "en-US",
        viewport: { width: 1440, height: 900 }
    });
    await pastNewYear(context);
    await context.tracing.start({ screenshots: true, snapshots: true });
    page = await session.signIn(context, "writer");
});

afterEach(async (test) => {
    if (!ARTIFACTS || test.task.result?.state !== "fail") return;
    mkdirSync(ARTIFACTS, { recursive: true });
    const name = test.task.name.replace(/[^a-z0-9]+/gi, "-").toLowerCase();
    await page.screenshot({ path: join(ARTIFACTS, `${name}.png`), fullPage: true }).catch(() => undefined);
    writeFileSync(join(ARTIFACTS, `${name}.url.txt`), `${page.url()}\n`);
});

afterAll(async () => {
    if (ARTIFACTS) await context?.tracing.stop({ path: join(ARTIFACTS, "trace.zip") }).catch(() => undefined);
    await browser?.close();
});

describe("notes in a browser", () => {
    it("makes a note, open and in the tree before the server answers", async () => {
        await openNotes();
        await page.getByRole("button", { name: session.text("tree.newNote"), exact: true }).first().click();
        await expect.poll(() => titleField().inputValue(), { timeout: AT_ONCE }).toBe(session.text("tree.untitled"));
        expect(new URL(page.url()).searchParams.get("note")).toBeTruthy();

        await titleField().fill("Field guide");
        await editor().click();
        await page.keyboard.type("What to pack, and when.");
        await row("Field guide").waitFor({ timeout: AT_ONCE });
        await settled();

        await page.reload();
        await expect.poll(() => titleField().inputValue(), { timeout: SETTLED }).toBe("Field guide");
        await row("Field guide").waitFor();
    });

    it("renames it from the title, in the tree as it is typed and after a reload", async () => {
        await titleField().fill("Field guide, second edition");
        await row("Field guide, second edition").waitFor({ timeout: AT_ONCE });
        await settled();
        await page.reload();
        await row("Field guide, second edition").waitFor({ timeout: SETTLED });
    });

    it("deletes the open note without freezing, and restores it from the trash", async () => {
        await page.getByRole("button", { name: session.text("view.deleteNote") }).click();
        const dialog = page.getByRole("dialog");
        await dialog.getByRole("button", { name: session.text("view.deleteTitle") }).click();
        // The dialog closes and the note leaves at once: the screen used to sit on
        // the confirmation while the delete queued behind every pending save.
        await dialog.waitFor({ state: "detached", timeout: AT_ONCE });
        await titleField().waitFor({ state: "detached", timeout: AT_ONCE });
        await expect.poll(() => row("Field guide, second edition").count(), { timeout: AT_ONCE }).toBe(0);
        // Something else on the screen still answers.
        await row("Parent page").click();
        await expect.poll(() => titleField().inputValue(), { timeout: SETTLED }).toBe("Parent page");

        await page.goto("/notes/trash");
        const restore = page.getByRole("button", {
            name: session.text("trash.restoreNamed", { name: "Field guide, second edition" })
        });
        await restore.waitFor({ timeout: SETTLED });
        const restored = page.waitForResponse((response) => response.url().endsWith("/api/notes/write"), { timeout: SETTLED });
        await restore.click();
        await restore.waitFor({ state: "detached", timeout: AT_ONCE });
        // Drawn before the answer; the next page is only asked for once the server has it.
        expect((await restored).ok()).toBe(true);
        await page.getByText(session.text("trash.emptyTitle")).waitFor({ timeout: SETTLED });

        await openNotes();
        await row("Field guide, second edition").waitFor({ timeout: SETTLED });
    });

    it("moves a note under another, and it stays there", async () => {
        await openNotes(`?note=${seed.notes.child}`);
        await expect.poll(() => titleField().inputValue(), { timeout: SETTLED }).toBe("Child page");
        await page.getByRole("button", { name: session.text("view.moveNote") }).click();
        const dialog = page.getByRole("dialog");
        await dialog.getByRole("button", { name: session.text("move.under", { title: "Parent page" }) }).click();
        // The breadcrumb names the new parent at once.
        const crumbs = page.getByRole("navigation", { name: session.text("view.breadcrumb") });
        await crumbs.getByRole("button", { name: "Parent page" }).waitFor({ timeout: AT_ONCE });

        await page.reload();
        await page
            .getByRole("navigation", { name: session.text("view.breadcrumb") })
            .getByRole("button", { name: "Parent page" })
            .waitFor({ timeout: SETTLED });
    });

    it("links a note with [[, and the other one lists it as linked from", async () => {
        await openNotes(`?note=${seed.notes.child}`);
        await expect.poll(() => titleField().inputValue(), { timeout: SETTLED }).toBe("Child page");
        await editor().click();
        await page.keyboard.press("ControlOrMeta+End");
        await page.keyboard.press("Enter");
        await page.keyboard.type("See [[Field");
        // The picker's rows are buttons named by the note and its kind; the tree's row ends in its excerpt.
        await page.getByRole("button", { name: /Field guide, second edition\s*Note$/ }).click({ timeout: SETTLED });
        await settled();

        await openNotes();
        await row("Field guide, second edition").click();
        await expect
            .poll(() => titleField().inputValue(), { timeout: SETTLED })
            .toBe("Field guide, second edition");
        await page.getByText(LINKED_FROM).first().waitFor({ timeout: SETTLED });
        await page.getByRole("link", { name: "Child page" }).first().waitFor({ timeout: SETTLED });
    });

    it("jumps to a note by name with the switcher, typo and all", async () => {
        await page.keyboard.press("ControlOrMeta+p");
        const search = page.getByRole("combobox", { name: session.text("switcher.search") });
        await search.waitFor({ timeout: AT_ONCE });
        await search.fill("parnt page");
        await page.getByRole("option", { name: /Parent page/ }).first().waitFor({ timeout: AT_ONCE });
        await search.press("Enter");
        await expect.poll(() => titleField().inputValue(), { timeout: SETTLED }).toBe("Parent page");
        expect(new URL(page.url()).searchParams.get("note")).toBe(seed.notes.parent);
    });
});
