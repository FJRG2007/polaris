/**
 * A multi-GB file through encrypted Drive in a real browser (docs/e2ee-readiness.md,
 * row 4g): Tom saves his recovery kit, creates his Drive key, turns encryption on,
 * uploads a 2.25 GiB file from the picker, and downloads it again. The bytes that
 * come back hash the same as the ones that went in, and nothing the server wrote
 * to disk is the file or begins with it.
 *
 * A persistent browser profile, not an incognito context: the download is a Blob
 * of the whole file, and Chromium moves a large Blob to disk only outside
 * incognito, which is how a person's browser runs.
 *
 * Needs the dashboard started with POLARIS_INTERNAL_DRIVE_E2EE=1 (encrypted Drive
 * is off by default) and about 10 GB free: the file, its sealed copy, the
 * download and the browser's copy of the Blob.
 */

import { join } from "node:path";
import * as keys from "./support/keys";
import * as session from "./support/session";
import { pipeline } from "node:stream/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type BrowserContext, type Page } from "playwright";
import { createCipheriv, createHash, randomBytes } from "node:crypto";
import {
    closeSync,
    createReadStream,
    createWriteStream,
    mkdirSync,
    mkdtempSync,
    openSync,
    readdirSync,
    readFileSync,
    readSync,
    rmSync,
    statSync
} from "node:fs";

const ARTIFACTS = process.env.E2E_ARTIFACTS_DIR ?? join(process.cwd(), "e2e-artifacts");
const DATA_DIR = process.env.POLARIS_DATA_DIR ?? "";
const ON = process.env.POLARIS_INTERNAL_DRIVE_E2EE === "1";
/** Past 2 GiB, where a 32-bit offset or length would wrap. */
const SIZE = 2.25 * 1024 ** 3;
const NAME = "fixture-large.bin";
const UPLOAD_MS = 20 * 60_000;
const seed = session.readSeed();

/** One en-US Drive string by its dotted key: the label the screen shows, so a renamed one fails here. */
const DRIVE_WORDS = JSON.parse(
    readFileSync(new URL("../../../messages/en-US/drive.json", import.meta.url), "utf8")
) as Record<string, unknown>;
function drive(key: string): string {
    let node: unknown = DRIVE_WORDS;
    for (const part of key.split(".")) node = (node as Record<string, unknown> | undefined)?.[part];
    if (typeof node !== "string") throw new Error(`No Drive string ${key}`);
    return node;
}

let work = "";
let context: BrowserContext;

/** A pseudo-random file of `size` bytes (AES-CTR over zeros, so nothing compresses it), and its SHA-256. */
async function makeFile(path: string, size: number): Promise<string> {
    const cipher = createCipheriv("aes-256-ctr", randomBytes(32), randomBytes(16));
    const hash = createHash("sha256");
    const block = Buffer.alloc(8 * 1024 * 1024);
    async function* bytes() {
        for (let left = size; left > 0; left -= block.length) {
            const out = cipher.update(left >= block.length ? block : block.subarray(0, left));
            hash.update(out);
            yield out;
        }
    }
    await pipeline(bytes(), createWriteStream(path));
    return hash.digest("hex");
}

async function sha256(path: string): Promise<string> {
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
    return hash.digest("hex");
}

function head(path: string, length: number): Buffer {
    const fd = openSync(path, "r");
    try {
        const out = Buffer.alloc(length);
        readSync(fd, out, 0, length, 0);
        return out;
    } finally {
        closeSync(fd);
    }
}

/** Every file under `dir` at least `min` bytes long. */
function largeFiles(dir: string, min: number): string[] {
    const found: string[] = [];
    for (const entry of readdirSync(dir, { withFileTypes: true, recursive: true })) {
        if (!entry.isFile()) continue;
        const path = join(entry.parentPath, entry.name);
        if (statSync(path).size >= min) found.push(path);
    }
    return found;
}

beforeAll(async () => {
    mkdirSync(ARTIFACTS, { recursive: true });
    work = mkdtempSync(join(process.env.RUNNER_TEMP ?? ARTIFACTS, "drive-large-"));
}, 60_000);

afterAll(async () => {
    await context?.tracing.stop({ path: join(ARTIFACTS, "trace-drive-large.zip") }).catch(() => {});
    await context?.close().catch(() => {});
    if (work) rmSync(work, { recursive: true, force: true });
}, 120_000);

describe.skipIf(!ON)("a multi-GB file in encrypted Drive, from a browser", () => {
    it(
        "a. 2.25 GiB uploaded through the picker and downloaded again: the same bytes, never on the server's disk in the clear",
        async () => {
            const source = join(work, NAME);
            const sourceHash = await makeFile(source, SIZE);

            context = await chromium.launchPersistentContext(join(work, "profile"), {
                headless: true,
                baseURL: session.BASE_URL,
                locale: "en-US",
                viewport: { width: 1440, height: 900 },
                acceptDownloads: true,
                args: ["--mute-audio"]
            });
            await context.tracing.start({ screenshots: true, snapshots: false });
            const page: Page = await session.signInOn(
                context.pages()[0] ?? (await context.newPage()),
                "tom"
            );

            // Encryption on: the recovery kit first, then the Drive key, then the switch.
            await keys.createRecoveryKit(page);
            await page.goto("/drive/settings");
            await page
                .getByRole("button", { name: drive("settings.encryption.setUp"), exact: true })
                .click();
            const toggle = page.getByRole("switch", { name: drive("settings.encryption.title") });
            await toggle.waitFor({ state: "visible", timeout: 60_000 });
            await toggle.click();
            await expect
                .poll(() => toggle.getAttribute("aria-checked"), {
                    timeout: 30_000,
                    message: "encryption switched on"
                })
                .toBe("true");
            await page.getByRole("link", { name: drive("settings.encryption.openFiles") }).click();

            // Upload through the picker, as a person does.
            const upload = page.getByRole("button", {
                name: drive("encrypted.upload"),
                exact: true
            });
            await expect
                .poll(() => upload.isEnabled(), {
                    timeout: 60_000,
                    message: "the encrypted location ready"
                })
                .toBe(true);
            await upload.click();
            const picked = Date.now();
            await page
                .locator('[role="dialog"] input[type="file"]:not([data-picker-folder])')
                .first()
                .setInputFiles(source);
            const started = Date.now();
            const actions = page.getByRole("button", {
                name: drive("encrypted.actionsFor").replace("{name}", NAME)
            });
            await actions.first().waitFor({ state: "visible", timeout: UPLOAD_MS });
            const uploadSeconds = (Date.now() - started) / 1000; // enigma:allow-manual-relative-time - a measured duration, not a shown time
            await session.uxShot(page, "drive-encrypted-large-desktop");

            // On the server's disk: nothing that is the file, nothing that begins with it.
            expect(DATA_DIR, "POLARIS_DATA_DIR").toBeTruthy();
            const stored = largeFiles(DATA_DIR, SIZE);
            expect(
                stored.length,
                "a sealed copy at least as large as the file on the server's disk"
            ).toBeGreaterThan(0);
            const sourceHead = head(source, 4096);
            // Everything the upload wrote that is still there, whatever its size: a clear copy of
            // only the first block would sit beside the sealed one.
            const written = largeFiles(DATA_DIR, 0).filter(
                (path) => statSync(path).mtimeMs >= picked - 1000
            );
            for (const path of written)
                expect(
                    head(path, 64 * 1024).includes(sourceHead),
                    `${path} holds the file's first bytes`
                ).toBe(false);
            for (const path of stored) {
                expect(await sha256(path), `${path} is the file in the clear`).not.toBe(sourceHash);
            }

            // Download it again from the row's menu.
            await actions.first().click();
            const downloaded = page.waitForEvent("download", { timeout: UPLOAD_MS });
            await page
                .getByRole("menuitem", { name: drive("encrypted.download"), exact: true })
                .click();
            const download = await downloaded;
            const back = join(work, "back.bin");
            await download.saveAs(back);
            const downloadSeconds = (Date.now() - started) / 1000 - uploadSeconds; // enigma:allow-manual-relative-time - a measured duration, not a shown time
            expect(statSync(back).size, "the size that came back").toBe(SIZE);
            expect(await sha256(back), "the SHA-256 that came back").toBe(sourceHash);
            console.log(
                `Drive: ${SIZE} bytes sealed and uploaded in ${uploadSeconds.toFixed(0)} s, downloaded and opened in ${downloadSeconds.toFixed(0)} s, SHA-256 equal; ${stored.length} sealed file(s) on disk, none in the clear (user ${seed.users.tom.slice(-6)}).`
            );
        },
        45 * 60_000
    );
});
