/**
 * What every Polar Code scenario shares: the seed, the screen's own en-US
 * strings, signing in through the real form, the stub model's record of what
 * it was sent, and the few things a person does in a Code session.
 *
 * Locators are the labels a person reads (messages/en-US/polar.json), never a
 * class name, so a restyle does not break the test and a renamed label does.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Browser, BrowserContext, Locator, Page } from "playwright";

export const BASE_URL = process.env.E2E_BASE_URL ?? "http://127.0.0.1:3000";
export const STUB_URL = process.env.E2E_STUB_URL ?? "http://127.0.0.1:4010";
const PASSWORD = process.env.E2E_PASSWORD ?? "";

export interface Seed {
    readonly userId: string;
    readonly modelKeyId: string;
    readonly cliToken: string;
}

export function readSeed(): Seed {
    const file = process.env.E2E_SEED_FILE;
    if (!file) throw new Error("E2E_SEED_FILE is not set: run seed.setup.ts first");
    return JSON.parse(readFileSync(file, "utf8")) as Seed;
}

type Messages = Record<string, unknown>;
const polarMessages = JSON.parse(
    readFileSync(fileURLToPath(new URL("../../../../messages/en-US/polar.json", import.meta.url)), "utf8")
) as Messages;

/** One en-US Polar string by its dotted key. */
export function text(key: string): string {
    let node: unknown = polarMessages;
    for (const part of key.split(".")) node = (node as Messages | undefined)?.[part];
    if (typeof node === "string") return node;
    throw new Error(`polar.${key} is not in messages/en-US/polar.json`);
}

export const STRINGS = {
    modeSwitch: text("code.switchLabel"),
    code: text("code.code"),
    promptLabel: text("code.promptLabel"),
    start: text("code.start"),
    reply: text("code.reply"),
    send: text("code.send"),
    stopTurn: text("code.queue.stopTurn")
};

export async function personContext(browser: Browser): Promise<BrowserContext> {
    return browser.newContext({ baseURL: BASE_URL, locale: "en-US", viewport: { width: 1440, height: 900 } });
}

/** Sign in through the sign-in form. */
export async function signIn(context: BrowserContext, username: string): Promise<Page> {
    if (!PASSWORD) throw new Error("E2E_PASSWORD is not set");
    const page = await context.newPage();
    await page.goto("/oauth/login");
    await page.locator('input[autocomplete="username"]').fill(username);
    await page.locator('input[autocomplete="current-password"]').fill(PASSWORD);
    await page.locator('form button[type="submit"]').first().click();
    await page.waitForURL((url) => !url.pathname.startsWith("/oauth/login"), { timeout: 60_000 });
    if (new URL(page.url()).pathname.startsWith("/oauth/")) {
        throw new Error(`${username} signed in but was sent to ${page.url()} instead of the dashboard`);
    }
    return page;
}

/** The box a running session takes the next message in. */
export function replyBox(page: Page): Locator {
    return page.getByRole("textbox", { name: STRINGS.reply }).first();
}

/** Write `body` into the reply box and press Send. */
export async function reply(page: Page, body: string): Promise<void> {
    const box = replyBox(page);
    await box.waitFor({ state: "visible", timeout: 120_000 });
    await box.fill(body);
    await page.getByRole("button", { name: STRINGS.send, exact: true }).first().click();
}

/** The session id in the address (`/polar?session=<id>`), once there is one. */
export async function sessionIdOf(page: Page, timeout = 120_000): Promise<string> {
    await page.waitForURL((url) => url.searchParams.has("session"), { timeout });
    return new URL(page.url()).searchParams.get("session")!;
}

export interface StubRequest {
    readonly at: number;
    readonly path: string;
    readonly body: { messages?: { role: string; content: unknown }[]; tools?: unknown[]; stream?: boolean };
}

export interface StubAbort {
    readonly at: number;
    readonly path: string;
    readonly tag: string;
}

export async function stubRequests(): Promise<StubRequest[]> {
    const response = await fetch(`${STUB_URL}/_e2e/requests`);
    return (await response.json()) as StubRequest[];
}

export async function stubAborts(): Promise<StubAbort[]> {
    const response = await fetch(`${STUB_URL}/_e2e/aborts`);
    return (await response.json()) as StubAbort[];
}

/** Every text a message carries, in either API's shape. */
export function textOf(content: unknown): string {
    if (typeof content === "string") return content;
    if (!Array.isArray(content)) return "";
    return content
        .map((part) => (part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string" ? (part as { text: string }).text : ""))
        .join("");
}

/** Every user text the stub was sent, newest request last. */
export function userTexts(requests: readonly StubRequest[]): string[] {
    return requests.flatMap((request) =>
        (request.body.messages ?? []).filter((message) => message.role === "user").map((message) => textOf(message.content))
    );
}

/** Poll `check` until it answers something other than null, or fail with `what`. */
export async function eventually<T>(what: string, timeout: number, check: () => Promise<T | null>, everyMs = 250): Promise<T> {
    const until = Date.now() + timeout;
    let last: unknown = null;
    while (Date.now() < until) {
        try {
            const value = await check();
            if (value !== null) return value;
        } catch (caught) {
            last = caught;
        }
        await new Promise((resolve) => setTimeout(resolve, everyMs));
    }
    throw new Error(`${what} did not happen within ${timeout} ms${last ? ` (last error: ${String(last)})` : ""}`);
}

/** Wait until the stub has been sent a user text containing `marker`. */
export function stubReceived(marker: string, timeout: number): Promise<string> {
    return eventually(`the model being sent "${marker.slice(0, 40)}"`, timeout, async () => {
        const found = userTexts(await stubRequests()).find((value) => value.includes(marker));
        return found ?? null;
    });
}

/**
 * A prompt of about `bytes` UTF-8 bytes over many lines: box-drawing tables,
 * accents, tabs and a few shell-looking characters, each line numbered so a
 * clipped or reordered copy says where it went wrong.
 */
export function longPrompt(marker: string, bytes: number): string {
    const lines = [`${marker} Read this whole table and answer with one line.`];
    let size = Buffer.byteLength(lines[0]!, "utf8");
    for (let row = 0; size < bytes; row += 1) {
        const line =
            row % 4 === 0
                ? `┌──────┬────────────┬──────────┐ ${row}`
                : row % 4 === 1
                  ? `│ ${String(row).padStart(4, "0")} │ café ñandú │ árbol ü  │ «${row}» $HOME \`x\` 'q' "d"\t·`
                  : row % 4 === 2
                    ? `├──────┼────────────┼──────────┤ ${row} — É Ñ Ç Ø ß 漢字`
                    : `└──────┴────────────┴──────────┘ ${row}`;
        lines.push(line);
        size += Buffer.byteLength(line, "utf8") + 1;
    }
    lines.push(`${marker}-END`);
    return lines.join("\n");
}

/** Where the first difference between two strings is, for a readable failure. */
export function firstDifference(expected: string, actual: string): string {
    const limit = Math.min(expected.length, actual.length);
    let index = 0;
    while (index < limit && expected[index] === actual[index]) index += 1;
    return `first difference at character ${index} of ${expected.length} (received ${actual.length}): expected ${JSON.stringify(expected.slice(index, index + 40))}, got ${JSON.stringify(actual.slice(index, index + 40))}`;
}
