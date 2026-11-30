/**
 * What a sealed conversation carries besides plain words: files made here
 * (a real PNG, WAV and WebM, and bytes of no kind at all), dropped on the
 * composer the way a person drags them in, and the SHA-256 of what each side's
 * screen opened them to. A file counts as received only when the bytes behind
 * what the other browser shows hash to the bytes that were sent.
 */

import { crc32, deflateSync } from "node:zlib";
import type { Locator, Page } from "playwright";
import { composer, rowWith, text } from "./session";
import { createHash, randomBytes } from "node:crypto";

export interface Fixture {
    readonly name: string;
    readonly type: string;
    readonly base64: string;
    readonly sha256: string;
}

function fixture(name: string, type: string, bytes: Buffer): Fixture {
    return { name, type, base64: bytes.toString("base64"), sha256: createHash("sha256").update(bytes).digest("hex") };
}

function chunk(kind: string, data: Buffer): Buffer {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(kind, "ascii"), data]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([length, body, sum]);
}

/** A 48 x 32 PNG whose colors come from `seed`, so every one is a different file. */
export function png(name: string, seed = randomBytes(3)): Fixture {
    const width = 48;
    const height = 32;
    const header = Buffer.alloc(13);
    header.writeUInt32BE(width, 0);
    header.writeUInt32BE(height, 4);
    header.set([8, 2, 0, 0, 0], 8);
    const raw = Buffer.alloc((width * 3 + 1) * height);
    for (let y = 0; y < height; y++) {
        const row = y * (width * 3 + 1);
        for (let x = 0; x < width; x++) raw.set([(seed[0]! + x * 5) & 255, (seed[1]! + y * 7) & 255, seed[2]!], row + 1 + x * 3);
    }
    const bytes = Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk("IHDR", header),
        chunk("IDAT", deflateSync(raw)),
        chunk("IEND", Buffer.alloc(0))
    ]);
    return fixture(name, "image/png", bytes);
}

/** One second of a 440 Hz tone as 16-bit mono WAV, with a random tail so each is unique. */
export function wav(name: string): Fixture {
    const rate = 8000;
    const samples = Buffer.alloc(rate * 2);
    for (let i = 0; i < rate; i++) samples.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 12000), i * 2);
    samples.set(randomBytes(16), samples.length - 16);
    const header = Buffer.alloc(44);
    header.write("RIFF", 0, "ascii");
    header.writeUInt32LE(36 + samples.length, 4);
    header.write("WAVEfmt ", 8, "ascii");
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(1, 22);
    header.writeUInt32LE(rate, 24);
    header.writeUInt32LE(rate * 2, 28);
    header.writeUInt16LE(2, 32);
    header.writeUInt16LE(16, 34);
    header.write("data", 36, "ascii");
    header.writeUInt32LE(samples.length, 40);
    return fixture(name, "audio/wav", Buffer.concat([header, samples]));
}

/** Bytes that are no kind of media, under a name no viewer claims. */
export function binary(name: string): Fixture {
    return fixture(name, "application/octet-stream", randomBytes(20_000));
}

/** About a second of WebM video, recorded from a canvas in `page` (Chromium encodes it). */
export async function webm(page: Page, name: string): Promise<Fixture> {
    const base64 = await page.evaluate(async () => {
        const canvas = document.createElement("canvas");
        canvas.width = 64;
        canvas.height = 48;
        const context = canvas.getContext("2d")!;
        const stream = canvas.captureStream(15);
        const recorder = new MediaRecorder(stream, { mimeType: "video/webm" });
        const parts: Blob[] = [];
        recorder.ondataavailable = (event) => parts.push(event.data);
        const done = new Promise<void>((resolve) => (recorder.onstop = () => resolve()));
        recorder.start(100);
        const started = performance.now();
        await new Promise<void>((resolve) => {
            const draw = () => {
                const t = performance.now() - started;
                context.fillStyle = `hsl(${Math.round(t / 4) % 360} 80% 50%)`;
                context.fillRect(0, 0, 64, 48);
                if (t < 1200) requestAnimationFrame(draw);
                else resolve();
            };
            draw();
        });
        recorder.stop();
        await done;
        const bytes = new Uint8Array(await new Blob(parts, { type: "video/webm" }).arrayBuffer());
        let binary = "";
        for (const byte of bytes) binary += String.fromCharCode(byte);
        return btoa(binary);
    });
    return fixture(name, "video/webm", Buffer.from(base64, "base64"));
}

/**
 * Drop files on the composer as a drag from the desktop would. The event goes
 * to the editor's parent, which bubbles it to the composer's drop handler
 * without the editor itself taking it as text.
 */
export async function drop(page: Page, files: readonly Fixture[]): Promise<void> {
    const handle = await composer(page).elementHandle();
    if (!handle) throw new Error("no composer to drop files on");
    await page.evaluate(
        ({ editor, files }) => {
            const transfer = new DataTransfer();
            for (const file of files) {
                const bytes = Uint8Array.from(atob(file.base64), (c) => c.charCodeAt(0));
                transfer.items.add(new File([bytes], file.name, { type: file.type }));
            }
            const target = (editor as HTMLElement).parentElement ?? (editor as HTMLElement);
            for (const type of ["dragenter", "dragover", "drop"])
                target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer }));
        },
        { editor: handle, files: files.map(({ name, type, base64 }) => ({ name, type, base64 })) }
    );
}

/**
 * SHA-256 of every blob a part of the page shows or links to (img, video,
 * audio, source, a), and of the video a still's play button opens
 * (`data-video-src` in components/video-preview.tsx: a video in a list is
 * fetched only when somebody presses play, so it has no element of its own).
 */
export async function blobHashes(scope: Locator): Promise<string[]> {
    return scope.evaluateAll(async (elements) => {
        const urls = new Set<string>();
        for (const element of elements)
            for (const node of [element, ...element.querySelectorAll("img, video, audio, source, a, [data-src], [data-video-src]")]) {
                for (const name of ["src", "href", "data-src", "data-video-src", "poster"]) {
                    const value = node.getAttribute(name);
                    if (value?.startsWith("blob:")) urls.add(value);
                }
                const current = (node as HTMLMediaElement).currentSrc;
                if (current?.startsWith("blob:")) urls.add(current);
            }
        const out: string[] = [];
        for (const url of urls) {
            try {
                const bytes = await (await fetch(url)).arrayBuffer();
                const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
                out.push([...digest].map((byte) => byte.toString(16).padStart(2, "0")).join(""));
            } catch {
                // A revoked URL is not a file this screen still shows.
            }
        }
        return out;
    });
}

/**
 * Wait until the row holding `tag` shows every one of `hashes` - opened on
 * this device, bytes identical to what was sent. A file that only offers a
 * download is downloaded and hashed instead.
 */
export async function expectFiles(page: Page, tag: string, files: readonly Fixture[], timeout = 30_000): Promise<void> {
    const row = rowWith(page, tag).last();
    await row.waitFor({ state: "visible", timeout });
    const deadline = Date.now() + timeout;
    let seen: string[] = [];
    let missing = files;
    while (Date.now() < deadline) {
        seen = await blobHashes(row);
        missing = files.filter((file) => !seen.includes(file.sha256));
        if (missing.length === 0) return;
        await page.waitForTimeout(500);
    }
    // Whatever is left may only be offered as a download.
    for (const file of [...missing]) {
        const link = row.getByText(file.name, { exact: false }).first();
        if ((await link.count()) === 0) continue;
        const download = await Promise.all([page.waitForEvent("download", { timeout: 10_000 }), link.click()]).then(([d]) => d).catch(() => null);
        // A name that opens a viewer instead of downloading leaves it over the conversation: closed, as a person would.
        if (!download) {
            await page.keyboard.press("Escape");
            continue;
        }
        const path = await download.path();
        const { readFileSync } = await import("node:fs");
        if (path && createHash("sha256").update(readFileSync(path)).digest("hex") === file.sha256) missing = missing.filter((m) => m !== file);
    }
    if (missing.length > 0)
        throw new Error(`not opened to the bytes sent: ${missing.map((file) => file.name).join(", ")} (row shows ${seen.length} blob(s))`);
}

/** Open the message's own menu ("More for this message") and pick `item`. */
export async function messageMenu(page: Page, tag: string, item: string): Promise<void> {
    const row = rowWith(page, tag).last();
    const trigger = row.getByRole("button", { name: text("messageList.moreForThisMessage"), exact: true });
    await (await hoverButton(page, tag, text("messageList.moreForThisMessage"))).click();
    const option = page.getByRole("menuitem", { name: item, exact: true }).first();
    try {
        await option.click({ timeout: 15_000 });
    } catch (error) {
        // An item that never holds still: say what was moving, the menu or what it hangs from.
        throw new Error(`${(error as Error).message.split("\n")[0]} / moving: ${await movement(option, trigger)}`);
    }
}

/** Where the item, its trigger and the conversation's scroll sat over ten frames. */
async function movement(option: Locator, trigger: Locator): Promise<string> {
    const anchor = await trigger.elementHandle({ timeout: 1_000 }).catch(() => null);
    return option
        .evaluate(async (node, opener) => {
            const frames: string[] = [];
            const scroller = (opener as HTMLElement | null)?.closest("[data-radix-scroll-area-viewport], .overflow-y-auto");
            for (let i = 0; i < 10; i++) {
                await new Promise((resolve) => requestAnimationFrame(resolve));
                const a = node.getBoundingClientRect();
                const b = (opener as HTMLElement | null)?.getBoundingClientRect();
                frames.push(`${Math.round(a.top)},${Math.round(a.left)}|${b ? `${Math.round(b.top)},${Math.round(b.left)}` : "-"}|${scroller ? Math.round(scroller.scrollTop) : "-"}`);
            }
            return frames.join(" ");
        }, anchor)
        .catch((reason: Error) => `unmeasured (${reason.message.split("\n")[0]})`);
}

/** Open the message's full menu (a right click on it, `message-menu.tsx`) and pick `item`. */
export async function contextMenu(page: Page, tag: string, item: string): Promise<void> {
    const row = rowWith(page, tag).last();
    await row.scrollIntoViewIfNeeded();
    await row.click({ button: "right" });
    await page.getByRole("menuitem", { name: item, exact: true }).first().click();
}

/** A button on the message's hover bar (Reply, Reply in a thread, React with ...). */
export async function hoverButton(page: Page, tag: string, name: string): Promise<Locator> {
    const row = rowWith(page, tag).last();
    const button = row.getByRole("button", { name, exact: true }).first();
    // The bar shows only under the pointer, and a conversation still settling (a message
    // arriving, the list keeping to the bottom) moves the row out from under it. A person
    // points again; so does this, until the bar is there.
    for (let attempt = 0; attempt < 10; attempt++) {
        await row.scrollIntoViewIfNeeded();
        await row.hover();
        if (await button.isVisible().catch(() => false)) break;
        await page.waitForTimeout(500);
    }
    return button;
}

export interface CaseResult {
    readonly name: string;
    readonly ok: boolean;
    readonly why?: string;
}

/**
 * Runs each case on its own, so one failure is recorded and the rest still run.
 * `onFailure` is called after a case fails (a screenshot, then whatever it left
 * open closed), so the next case starts from a screen a person could use.
 */
export class Cases {
    readonly results: CaseResult[] = [];

    constructor(private readonly onFailure?: (name: string) => Promise<void>) {}

    async run(name: string, body: () => Promise<void>): Promise<boolean> {
        try {
            await body();
            this.results.push({ name, ok: true });
            return true;
        } catch (caught) {
            // The first line says what failed; Playwright's call log under it says why (what covered the element, for one).
            const lines = (caught instanceof Error ? caught.message : String(caught)).split("\n").map((line) => line.trim()).filter(Boolean);
            const why = lines.slice(0, 6).join(" / ").replaceAll("|", "/").slice(0, 600);
            this.results.push({ name, ok: false, why });
            await this.onFailure?.(name).catch(() => {});
            return false;
        }
    }

    get failed(): CaseResult[] {
        return this.results.filter((result) => !result.ok);
    }
}
