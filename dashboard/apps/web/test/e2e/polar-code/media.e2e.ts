/**
 * Asks for a picture, marks a part of it and asks for a change, in a real
 * browser against a production build (docs/polar-use-cases.md, C5). The image
 * provider is scripted (stub/images.mjs) and keeps what it was sent, so the
 * test reads the mask's own pixels: the marked part is the part to change, and
 * nothing else is.
 */

import { join } from "node:path";
import { prisma } from "@polaris/db";
import { calmInstance } from "./support/calm-instance";
import * as s from "./support/session";
import * as modelKeys from "@/lib/agents/model-keys";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { assignRole, createAuth, provisionUser, seedDefaultRoles, setUserAdmin } from "@polaris/auth";

const STUB = process.env.E2E_PROVIDER_STUB ?? "http://127.0.0.1:4020";
const OUT = process.env.E2E_ARTIFACTS_DIR ?? ".";
const ASKED = "A paper boat on a lake";
const CHANGE = "Make the sail red";
const WAIT = { timeout: 60_000 };

interface Edit {
    prompt: string;
    images: string[];
    mask: string | null;
}

let browser: Browser;
let context: BrowserContext;
let page: Page;

const word = (key: string, values: Record<string, number> = {}) =>
    s.text(`media.${key}`).replace(/\{(\w+)\}/g, (_, name: string) => String(values[name]));

const shoot = (name: string) => page.screenshot({ path: join(OUT, `media-${name}.png`) });

async function lastEdit(): Promise<Edit> {
    const edits = (await (await fetch(`${STUB}/_e2e/edits`)).json()) as Edit[];
    const last = edits.at(-1);
    if (!last) throw new Error("the provider was never asked for an edit");
    return last;
}

/** One pixel of a PNG, as red, green, blue and alpha; the place is a share of each side. */
async function pixel(png: string, x: number, y: number): Promise<number[]> {
    const reader = await context.newPage();
    try {
        return await reader.evaluate(
            async ([data, left, top]) => {
                const image = new Image();
                image.src = `data:image/png;base64,${data}`;
                await image.decode();
                const canvas = document.createElement("canvas");
                canvas.width = image.naturalWidth;
                canvas.height = image.naturalHeight;
                const drawn = canvas.getContext("2d")!;
                drawn.drawImage(image, 0, 0);
                const at = [Math.floor(canvas.width * left), Math.floor(canvas.height * top)] as const;
                return [...drawn.getImageData(at[0], at[1], 1, 1).data];
            },
            [png, x, y] as const
        );
    } finally {
        await reader.close();
    }
}

/** The editor's drawing surface, once the picture under it has loaded. */
async function surface() {
    const canvas = page.getByLabel(word("canvas"), { exact: true });
    await canvas.waitFor(WAIT);
    const box = await canvas.boundingBox();
    if (!box) throw new Error("the picture is not on screen");
    return box;
}

const shownSource = () =>
    page.getByRole("dialog").locator("img").first().getAttribute("src");

beforeAll(async () => {
    await seedDefaultRoles();
    await calmInstance();
    const { id: userId } = await provisionUser(createAuth(), {
        email: "media@example.com",
        name: "Media",
        username: "media",
        password: process.env.E2E_PASSWORD ?? ""
    });
    await setUserAdmin(userId);
    await assignRole(userId, "admin");
    await modelKeys.createModelKey(userId, {
        provider: "openai",
        name: "e2e",
        secret: "e2e-key--openai--x",
        config: {}
    });
    browser = await chromium.launch({ args: s.browserArgs() });
    context = await s.personContext(browser);
    page = await s.signIn(context, "media");
});

afterAll(async () => {
    if (page && !page.isClosed()) await shoot("last");
    await browser?.close();
    await prisma.$disconnect();
});

describe("changing one part of a picture", () => {
    it("makes the picture that was asked for", async () => {
        await page.goto("/polar/artifacts");
        const prompt = page.getByRole("textbox", { name: word("describeImage") });
        await prompt.waitFor(WAIT);
        await prompt.fill(ASKED);
        await page.getByRole("button", { name: word("create"), exact: true }).click();
        await page.locator(`img[alt="${ASKED}"]`).first().waitFor(WAIT);
        await shoot("library");
    });

    it("sends only the marked part as the part to change", async () => {
        await page.getByRole("button", { name: word("open"), exact: true }).first().click();
        const box = await surface();
        const before = await shownSource();
        await page.getByRole("button", { name: word("tools.box"), exact: true }).click();
        await page.mouse.move(box.x + box.width * 0.1, box.y + box.height * 0.2);
        await page.mouse.down();
        await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.4, { steps: 5 });
        await page.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.6, { steps: 5 });
        await page.mouse.up();
        await page.getByRole("textbox", { name: word("change"), exact: true }).fill(CHANGE);
        await shoot("marked");
        await page.getByRole("button", { name: word("apply"), exact: true }).click();
        await page.getByText(word("versionOf", { at: 2, count: 2 })).waitFor(WAIT);

        const edit = await lastEdit();
        expect(edit.prompt).toContain(CHANGE);
        expect(edit.images).toHaveLength(1);
        // The picture goes as it was, with no mark drawn on it.
        expect(await pixel(edit.images[0]!, 0.25, 0.4)).toEqual([0, 0, 255, 255]);
        expect(edit.mask).not.toBeNull();
        // Clear where it was marked, solid everywhere else.
        expect((await pixel(edit.mask!, 0.25, 0.4))[3]).toBe(0);
        for (const [x, y] of [[0.05, 0.4], [0.25, 0.1], [0.5, 0.4], [0.25, 0.7], [0.75, 0.75]] as const)
            expect((await pixel(edit.mask!, x, y))[3], `${x}, ${y}`).toBe(255);
        expect(await shownSource()).not.toBe(before);
        await shoot("changed");
    });

    it("keeps the picture it started from, one step back", async () => {
        const changed = await shownSource();
        await page.getByRole("button", { name: word("previous"), exact: true }).click();
        await page.getByText(word("versionOf", { at: 1, count: 2 })).waitFor(WAIT);
        expect(await shownSource()).not.toBe(changed);
        await page.getByRole("button", { name: word("next"), exact: true }).click();
        await page.getByText(word("versionOf", { at: 2, count: 2 })).waitFor(WAIT);
        expect(await shownSource()).toBe(changed);
    });

    it("sends a comment pinned on the picture with the place it names", async () => {
        const box = await surface();
        await page.getByRole("button", { name: word("tools.pin"), exact: true }).click();
        await page.mouse.click(box.x + box.width * 0.75, box.y + box.height * 0.25);
        await page
            .getByRole("textbox", { name: word("pinLabel", { number: 1 }), exact: true })
            .fill("Add a gull");
        await page.getByRole("button", { name: word("apply"), exact: true }).click();
        await page.getByText(word("versionOf", { at: 3, count: 3 })).waitFor(WAIT);

        const edit = await lastEdit();
        expect(edit.prompt).toMatch(/Mark 1 \(7[456]% from the left, 2[456]% from the top\): Add a gull/);
        // The clean picture, and a copy that shows where.
        expect(edit.images).toHaveLength(2);
        expect(edit.mask).toBeNull();
        expect(await pixel(edit.images[0]!, 0.75, 0.25)).toEqual([255, 0, 0, 255]);
        expect(await pixel(edit.images[1]!, 0.75, 0.25)).not.toEqual([255, 0, 0, 255]);
    });

    it("leaves one picture in the library, showing its newest version", async () => {
        const newest = await shownSource();
        await page.getByRole("button", { name: word("close"), exact: true }).click();
        await page.reload();
        const tiles = page.getByRole("button", { name: word("open"), exact: true });
        await tiles.first().waitFor(WAIT);
        expect(await tiles.count()).toBe(1);
        expect(await tiles.first().locator("img").getAttribute("src")).toBe(newest);
    });
});
