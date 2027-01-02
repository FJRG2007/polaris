/**
 * What every Polar Code scenario shares: the seed, the screen's own en-US
 * strings, signing in through the real form, the stub model's record of what
 * it was sent, and the few things a person does in a Code session.
 *
 * Locators are the labels a person reads (messages/en-US/polar.json), never a
 * class name, so a restyle does not break the test and a renamed label does.
 */

import { pastNewYear } from "../../new-year-seen";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { Browser, BrowserContext, Locator, Page } from "playwright";

export const BASE_URL = process.env.E2E_BASE_URL ?? "http://127.0.0.1:3000";
export const STUB_URL = process.env.E2E_STUB_URL ?? "http://127.0.0.1:4010";
const PASSWORD = process.env.E2E_PASSWORD ?? "";

export interface Seed {
    readonly userId: string;
    readonly modelKeyId: string;
    readonly cliToken: string;
    /** The Spanish reader of the Polar tour, and their key to start sessions. */
    readonly userIdEs?: string;
    readonly cliTokenEs?: string;
}

export function readSeed(): Seed {
    const file = process.env.E2E_SEED_FILE;
    if (!file) throw new Error("E2E_SEED_FILE is not set: run seed.setup.ts first");
    return JSON.parse(readFileSync(file, "utf8")) as Seed;
}

type Messages = Record<string, unknown>;
const polarMessages = JSON.parse(
    readFileSync(
        fileURLToPath(new URL("../../../../messages/en-US/polar.json", import.meta.url)),
        "utf8"
    )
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

/**
 * The agent every session here runs on: Claude Code, on the deployment's
 * Anthropic key, in the session image this run builds - which points it at the
 * stub (.github/workflows/polar-code-e2e.yml). The tool most sessions run on,
 * and the one whose prompts go through the queue runner.
 */
export const AGENT = "claude";

/**
 * The browser flags. The browser reaches the dashboard on 127.0.0.1 (a secure
 * context, as the HTTPS every install serves is; the page needs one for
 * `crypto.randomUUID`), while the session container calls it back on the
 * bridge address the deployment's app URL names.
 */
export function browserArgs(): string[] {
    return ["--mute-audio"];
}

export async function personContext(browser: Browser): Promise<BrowserContext> {
    return pastNewYear(
        await browser.newContext({
            baseURL: BASE_URL,
            locale: "en-US",
            viewport: { width: 1440, height: 900 }
        })
    );
}

/** Start a session through the public sessions API, as `plr run` and the MCP tool do. */
export async function startSession(prompt: string, agent: string = AGENT, model: string | null = null, alone: { repo: string; finish: "branch" | "pull" | "merge" } | null = null): Promise<string> {
    const seed = readSeed();
    const response = await fetch(`${BASE_URL}/api/v1/sessions`, {
        method: "POST",
        headers: { authorization: `Bearer ${seed.cliToken}`, "content-type": "application/json" },
        body: JSON.stringify({ prompt, agent, ...(model ? { model } : {}), ...alone })
    });
    const body = (await response.json().catch(() => null)) as {
        session?: { id?: string };
        queuedAt?: number | null;
    } | null;
    if (response.status !== 201 || !body?.session?.id) {
        throw new Error(
            `starting a session answered ${response.status}: ${JSON.stringify(body).slice(0, 500)}`
        );
    }
    if (body.queuedAt !== null && body.queuedAt !== undefined)
        throw new Error(`the session was queued at ${body.queuedAt}`);
    return body.session.id;
}

/** Sign in through the sign-in form. */
/** Stops a session through the public API, so the next one is not queued behind it. */
export async function stopSession(sessionId: string): Promise<void> {
    const seed = readSeed();
    await fetch(`${BASE_URL}/api/v1/sessions/${sessionId}/stop`, {
        method: "POST",
        headers: { authorization: `Bearer ${seed.cliToken}` }
    });
}

export async function signIn(context: BrowserContext, username: string): Promise<Page> {
    if (!PASSWORD) throw new Error("E2E_PASSWORD is not set");
    const page = await context.newPage();
    await page.goto("/oauth/login");
    // The form is server-rendered, so it is on screen before React owns it. Filled and submitted
    // while the page is still hydrating (a busy runner), the words land in the inputs but never in
    // the form's state, the submit sends nothing, and the page sits on the sign-in screen until the
    // wait below times out. Wait until React has attached its props to the submit button, as it
    // does to every element it hydrates.
    await page.waitForFunction(
        () => {
            const button = document.querySelector('form button[type="submit"]');
            return (
                button !== null &&
                Object.keys(button).some((key) => key.startsWith("__reactProps$"))
            );
        },
        undefined,
        { timeout: 60_000 }
    );
    await page.locator('input[autocomplete="username"]').fill(username);
    await page.locator('input[autocomplete="current-password"]').fill(PASSWORD);
    await page.locator('form button[type="submit"]').first().click();
    try {
        await page.waitForURL((url) => !url.pathname.startsWith("/oauth/login"), { timeout: 60_000 });
    } catch {
        const shown = (await page.locator("body").innerText()).replace(/\s+/g, " ").slice(0, 500);
        throw new Error(`${username} is still on the sign-in screen, which says: ${shown}`);
    }
    if (new URL(page.url()).pathname.startsWith("/oauth/")) {
        throw new Error(
            `${username} signed in but was sent to ${page.url()} instead of the dashboard`
        );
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

export interface StubRequest {
    readonly at: number;
    readonly path: string;
    readonly body: {
        messages?: { role: string; content: unknown }[];
        tools?: unknown[];
        stream?: boolean;
    };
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

export interface StubStream {
    readonly id: number;
    readonly at: number;
    readonly tag: string;
    readonly words: number;
}

/** The slow replies the stub is still streaming. */
export async function stubStreaming(): Promise<StubStream[]> {
    const response = await fetch(`${STUB_URL}/_e2e/streaming`);
    return (await response.json()) as StubStream[];
}

/** Every text a message carries, in either API's shape. */
export function textOf(content: unknown): string {
    if (typeof content === "string") return content;
    if (!Array.isArray(content)) return "";
    return content
        .map((part) =>
            part &&
            typeof part === "object" &&
            typeof (part as { text?: unknown }).text === "string"
                ? (part as { text: string }).text
                : ""
        )
        .join("");
}

/** Every user text the stub was sent, newest request last. */
export function userTexts(requests: readonly StubRequest[]): string[] {
    return requests.flatMap((request) =>
        (request.body.messages ?? [])
            .filter((message) => message.role === "user")
            .map((message) => textOf(message.content))
    );
}

/** What a session's machine shows and its agent wrote, for a failure's log. */
export function machineSaid(sessionId: string): string {
    const look = [
        'for w in $(tmux list-windows -a -F "#{session_name}:#{window_index}"); do echo "== window $w"; tmux capture-pane -p -t "$w" | grep -v "^ *$" | tail -n 50; done',
        'for f in argv rc err out; do [ -f "/session/polaris/acp/$f" ] && echo "== acp/$f" && tail -c 3000 "/session/polaris/acp/$f"; done',
        'for f in $(ls -t /home/node/.local/share/opencode/log/*.log 2>/dev/null | head -n 2); do echo "== $f"; head -n 15 "$f" | cut -c1-300; tail -n 25 "$f" | cut -c1-300; done',
        "ps -eo pid,etimes,args | cut -c1-200 | tail -n 30"
    ].join("; ");
    try {
        return execFileSync("docker", ["exec", `polaris-session-${sessionId}`, "sh", "-c", `{ ${look}; } 2>&1`], {
            windowsHide: true,
            encoding: "utf8",
            timeout: 30_000,
            maxBuffer: 4 * 1024 * 1024
        }).slice(-14_000);
    } catch (error) {
        return `the machine of ${sessionId} could not be read: ${error instanceof Error ? error.message.slice(0, 500) : "unknown"}`;
    }
}

/** Poll `check` until it answers something other than null, or fail with `what`. */
export async function eventually<T>(
    what: string,
    timeout: number,
    check: () => Promise<T | null>,
    everyMs = 250
): Promise<T> {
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
    throw new Error(
        `${what} did not happen within ${timeout} ms${last ? ` (last error: ${String(last)})` : ""}`
    );
}

/**
 * Only the agent's own turns: the requests that offer tools, as the stub tells
 * them apart too. The side calls about the same text - Polaris naming the
 * session, which folds the prompt onto one line on purpose - can reach the
 * stub first and are not what the agent was sent.
 */
export function agentTurns(requests: readonly StubRequest[]): StubRequest[] {
    return requests.filter(
        (request) => Array.isArray(request.body.tools) && request.body.tools.length > 0
    );
}

/** Wait until the agent's turn has been sent a user text containing `marker`. */
export function stubReceived(marker: string, timeout: number): Promise<string> {
    return eventually(`the model being sent "${marker.slice(0, 40)}"`, timeout, async () => {
        const found = userTexts(agentTurns(await stubRequests())).find((value) =>
            value.includes(marker)
        );
        return found ?? null;
    });
}

/**
 * A prompt of `chars` characters (under the 20,000 a prompt may hold) over
 * many lines: box-drawing tables, accents, tabs and a few shell-looking
 * characters, each line numbered so a clipped or reordered copy says where it
 * went wrong. Box drawing is three bytes a character in UTF-8, so the prompt
 * is far past 16 KiB on the wire.
 */
export function longPrompt(marker: string, chars: number): string {
    const head = `${marker} Read this whole table and answer with one line.`;
    const tail = `${marker}-END`;
    const lines = [head];
    let size = head.length + tail.length + 1;
    for (let row = 0; ; row += 1) {
        const line =
            row % 4 === 0
                ? `┌──────┬────────────┬──────────┐ ${row}`
                : row % 4 === 1
                  ? `│ ${String(row).padStart(4, "0")} │ café ñandú │ árbol ü  │ «${row}» $HOME \`x\` 'q' "d"\t·`
                  : row % 4 === 2
                    ? `├──────┼────────────┼──────────┤ ${row} — É Ñ Ç Ø ß 漢字`
                    : `└──────┴────────────┴──────────┘ ${row}`;
        if (size + line.length + 1 > chars) break;
        lines.push(line);
        size += line.length + 1;
    }
    lines.push(tail);
    return lines.join("\n");
}

/** Where the first difference between two strings is, for a readable failure. */
export function firstDifference(expected: string, actual: string): string {
    const limit = Math.min(expected.length, actual.length);
    let index = 0;
    while (index < limit && expected[index] === actual[index]) index += 1;
    return `first difference at character ${index} of ${expected.length} (received ${actual.length}): expected ${JSON.stringify(expected.slice(index, index + 40))}, got ${JSON.stringify(actual.slice(index, index + 40))}`;
}
