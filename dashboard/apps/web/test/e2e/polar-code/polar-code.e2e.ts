/**
 * Polar Code end to end: one person, one Code session on this box (hostd, the
 * session image built from this commit, a real container), the agent pointed at
 * a deterministic stub model through the deployment's own key settings.
 *
 * Unit tests passed while real sessions clipped a long prompt and lost the
 * agent, ignored Esc and Stop, and named a session after a box-drawing table.
 * These scenarios use the session screen the way the owner does and check what
 * the model was actually sent (stub/model-stub.mjs records every request).
 *
 * The session is started through the public sessions API (what `plr run` and
 * the MCP tool call), so the start does not depend on which sources the Code
 * composer offers this account; everything after it happens in the browser.
 *
 * The scenarios run in order on the session the first one starts; the long
 * prompt comes last of them, since a clipped one has been seen to lose the agent.
 */

import { prisma } from "@polaris/db";
import * as s from "./support/session";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";

const ARTIFACTS = process.env.E2E_ARTIFACTS_DIR ?? "";
/** A session boots a container and installs the agent on its first start. */
const BOOT_MS = 8 * 60_000;
const TURN_MS = 120_000;
/** From Esc or Stop to the model call being hung up. */
const INTERRUPT_BUDGET_MS = 5_000;

let browser: Browser;
let context: BrowserContext;
let page: Page;
let sessionId = "";

async function shot(name: string, on: Page = page): Promise<void> {
    if (!ARTIFACTS || !on) return;
    await on
        .screenshot({ path: `${ARTIFACTS}/${name}.png`, fullPage: true })
        .catch(() => undefined);
}

/** Run a scenario and keep a screenshot of the screen when it fails. */
async function step(name: string, body: () => Promise<void>): Promise<void> {
    try {
        await body();
    } catch (caught) {
        await shot(`fail-${name}`);
        throw caught;
    }
}

/** Wait until the stub was sent `marker` and `on` shows the stub's answer to it. */
async function acknowledged(marker: string, timeout = TURN_MS, on: Page = page): Promise<void> {
    await s.stubReceived(marker, timeout);
    await on
        .getByText(`E2E-ACK ${marker} `, { exact: false })
        // The stub also answers the follow-up suggestion the composer asks for,
        // and that text sits hidden in the input's placeholder.
        .locator("visible=true")
        .last()
        .waitFor({ state: "visible", timeout });
}

/** Start a slow turn, wait until it is streaming, interrupt it with `how`, and time the hang-up. */
async function interruptWith(name: string, how: () => Promise<void>): Promise<number> {
    const marker = `E2E-SLOW-${name}-${Date.now().toString(36)}`;
    const before = (await s.stubAborts()).length;
    await s.reply(page, `${marker} count slowly`);
    await s.stubReceived(marker, TURN_MS);
    await s.eventually("the slow answer streaming", TURN_MS, async () => {
        const live = await s.stubStreaming();
        return live.some((entry) => entry.words >= 3) ? true : null;
    });
    const pressed = Date.now();
    await how();
    const abort = await s
        .eventually(`the slow turn being interrupted by ${name}`, 30_000, async () => {
            const aborts = await s.stubAborts();
            return aborts.slice(before).find((entry) => entry.tag === "slow") ?? null;
        })
        .catch(async (caught: unknown) => {
            // Let the slow answer run out before the next scenario, so one
            // interrupt that did not work does not fail every test after it.
            await s
                .eventually(
                    "the slow answer ending",
                    180_000,
                    async () => ((await s.stubStreaming()).length === 0 ? true : null),
                    1_000
                )
                .catch(() => undefined);
            throw caught;
        });
    return abort.at - pressed;
}

beforeAll(async () => {
    browser = await chromium.launch({ args: s.browserArgs() });
    context = await s.personContext(browser);
    await context.tracing.start({ screenshots: true, snapshots: true });
    page = await s.signIn(context, "coder");
});

afterAll(async () => {
    if (ARTIFACTS)
        await context?.tracing.stop({ path: `${ARTIFACTS}/trace.zip` }).catch(() => undefined);
    await browser?.close();
    await prisma.$disconnect();
});

describe("Polar Code end to end", () => {
    it("starts a Code session and answers its first prompt", () =>
        step("start", async () => {
            const prompt = [
                // The table first: a title taken from the first line is box drawing.
                "┌──────┬──────┐",
                "│ café │ ñandú│",
                "└──────┴──────┘",
                "E2E-START hello",
                "Say hello back."
            ].join("\n");
            sessionId = await s.startSession(prompt);
            // The page opens once the session's container is up and has asked
            // the model: starting it adds a container network on this same
            // host, and Chrome aborts a navigation under a network change
            // (net::ERR_NETWORK_CHANGED) - a CI artifact, as a person's browser
            // is not on the container host.
            await s.stubReceived("E2E-START", BOOT_MS);
            await page.goto(`/polar?session=${sessionId}`);
            await shot("started");
            await acknowledged("E2E-START", BOOT_MS);
            await shot("first-answer");
        }));

    it("names the session with a clean short title, never box drawing", () =>
        step("title", async () => {
            expect(sessionId, "the session started").not.toBe("");
            const title = await s.eventually("the session getting a title", 60_000, async () => {
                const row = await prisma.agentSession.findUnique({
                    where: { id: sessionId },
                    select: { title: true }
                });
                return row?.title ? row.title : null;
            });
            const shown = JSON.stringify(title);
            expect(title, `title ${shown} has box drawing`).not.toMatch(/[─-╿]/);
            expect(title, `title ${shown} spans lines`).not.toMatch(/[\r\n\t]/);
            expect(title.length, `title ${shown} is too long`).toBeLessThanOrEqual(80);
            expect(title, `title ${shown} has no words`).toMatch(/\p{L}{2}/u);
        }));

    it("round-trips the bash, read and edit tools", () =>
        step("tools", async () => {
            await s.reply(page, "E2E-TOOLS write, read and edit the e2e file");
            await page
                .getByText("E2E-TOOLS-DONE")
                .last()
                .waitFor({ state: "visible", timeout: TURN_MS * 2 });
            const requests = await s.stubRequests();
            const last = requests.at(-1)?.body.messages ?? [];
            const results = last.filter(
                (message) =>
                    message.role === "tool" ||
                    (Array.isArray(message.content) &&
                        message.content.some(
                            (part) => (part as { type?: string }).type === "tool_result"
                        ))
            );
            expect(results.length, "tool results the model got back").toBeGreaterThanOrEqual(3);
            expect(JSON.stringify(last), "the read tool returned the file bash wrote").toContain(
                "e2e-original"
            );
        }));

    it("records the agent's hook events on the session", () =>
        step("hooks", async () => {
            // The events are written on a chain behind the reply the page shows,
            // so the last turn's may land a moment after it (docs/bugs/ci-and-releases/BUG-0283).
            const read = () =>
                prisma.agentSessionEvent.findMany({
                    where: { sessionId },
                    select: { kind: true, subject: true, detail: true }
                });
            const isTool = (event: { subject: string | null; detail: string | null }) =>
                /bash|read|edit/i.test(`${event.subject} ${event.detail}`);
            let events = await read();
            await expect
                .poll(async () => (events = await read()).filter(isTool).length, {
                    timeout: 15_000,
                    interval: 250,
                    message: "tool events recorded"
                })
                .toBeGreaterThan(0)
                .catch((error: unknown) => {
                    throw new Error(
                        `${String(error)}; events: ${JSON.stringify(events.map((event) => [event.kind, event.subject]))}`
                    );
                });
            expect(events.length, "hook events recorded").toBeGreaterThan(0);
        }));

    // One Escape, as in Claude Code and as the owner presses it. Two of them
    // interrupted on main in run 46412148043; the report was about one.
    it("Esc interrupts a running turn, and the next message works", () =>
        step("esc", async () => {
            const took = await interruptWith("esc", async () => {
                await s.replyBox(page).focus();
                await page.keyboard.press("Escape");
            });
            expect(took, "ms from Esc to the model call ending").toBeLessThanOrEqual(
                INTERRUPT_BUDGET_MS
            );
            const marker = `E2E-AFTER-ESC-${Date.now().toString(36)}`;
            await s.reply(page, marker);
            await acknowledged(marker);
        }));

    it("Stop interrupts a running turn, and the next message works", () =>
        step("stop", async () => {
            const took = await interruptWith("stop", async () => {
                await page.getByRole("button", { name: s.STRINGS.stopTurn }).first().click();
            });
            expect(took, "ms from Stop to the model call ending").toBeLessThanOrEqual(
                INTERRUPT_BUDGET_MS
            );
            const marker = `E2E-AFTER-STOP-${Date.now().toString(36)}`;
            await s.reply(page, marker);
            await acknowledged(marker);
        }));

    it("resumes the session on another tab with its whole transcript", () =>
        step("resume", async () => {
            // Earlier answers, whichever of the scenarios above got theirs.
            const texts = s.userTexts(await s.stubRequests());
            const earlier = ["E2E-START", "E2E-AFTER-ESC", "E2E-AFTER-STOP"].filter((marker) =>
                texts.some((value) => value.includes(marker))
            );
            expect(earlier, "the first prompt was sent").toContain("E2E-START");
            const other = await context.newPage();
            try {
                await other.goto(`/polar?session=${sessionId}`);
                for (const marker of earlier) {
                    await other
                        .getByText(`E2E-ACK ${marker}`, { exact: false })
                        .first()
                        .waitFor({ state: "attached", timeout: 60_000 });
                }
                const marker = `E2E-AFTER-RESUME-${Date.now().toString(36)}`;
                await s.reply(other, marker);
                await acknowledged(marker, TURN_MS, other);
            } catch (caught) {
                await shot("fail-resume-tab", other);
                throw caught;
            } finally {
                await other.close();
            }
        }));

    it("runs a notebook's cells on the session's machine, and keeps what they showed", () =>
        step("notebook", async () => {
            const code = (source: string) => ({
                cell_type: "code",
                execution_count: null,
                metadata: {},
                outputs: [],
                source: [source]
            });
            const notebook = JSON.stringify({
                cells: [code("x = 20"), code("print('the answer is', x * 2 + 2)")],
                metadata: { language_info: { name: "python" } },
                nbformat: 4,
                nbformat_minor: 4
            });
            const written = await page.evaluate(
                async ({ sessionId, notebook }) => {
                    const response = await fetch("/api/agents/sessions/checkout/write", {
                        method: "POST",
                        headers: { "content-type": "application/json" },
                        body: JSON.stringify({
                            sessionId,
                            input: {
                                path: "e2e-notes.ipynb",
                                text: notebook,
                                version: "-",
                                force: true
                            }
                        })
                    });
                    return `${response.status} ${await response.text()}`;
                },
                { sessionId, notebook }
            );
            expect(written, "the notebook was written").toMatch(/^200 /);
            await page.keyboard.press("Control+p");
            await page
                .getByRole("combobox", { name: s.text("bench.palette.title") })
                .fill("e2e-notes.ipynb");
            await page.getByRole("option", { name: /e2e-notes\.ipynb/ }).first().click();
            await page.getByRole("button", { name: s.text("bench.notebook.runAll") }).click();
            await page
                .getByText("the answer is 42", { exact: true })
                .first()
                .waitFor({ state: "visible", timeout: TURN_MS });
            await shot("notebook");
            await page.goto(`/polar?session=${sessionId}`);
        }));

    it("delivers a long multi-line prompt to the model byte for byte", () =>
        step("long-prompt", async () => {
            const marker = `E2E-LONG-${Date.now().toString(36)}`;
            const prompt = s.longPrompt(marker, 19_000);
            expect(Buffer.byteLength(prompt, "utf8"), "the prompt is past 16 KiB").toBeGreaterThan(
                16 * 1024
            );
            await s.reply(page, prompt);
            await s.stubReceived(`${marker}-END`, TURN_MS).catch(async () => {
                const partial = await s.stubReceived(marker, 1_000).catch(() => "");
                const from = partial.indexOf(marker);
                throw new Error(
                    partial
                        ? `the model got a clipped prompt: ${s.firstDifference(prompt, partial.slice(from))}`
                        : "the model never got the long prompt"
                );
            });
            // Claude Code also sends the session's text in a side request of
            // its own (the title), with every newline folded into a space and
            // often ahead of the turn. That copy is the agent's summary, not
            // what Polaris delivered: the turn has to carry the prompt. Claude
            // Code's input box also turns a pasted tab into spaces, so a tab
            // and a run of spaces count as the same; every other byte,
            // newlines included, has to match.
            const loose = (value: string) => value.replace(/[\t ]+/g, " ");
            const expected = loose(prompt);
            await s
                .eventually("a request carrying the prompt exactly", TURN_MS, async () =>
                    s
                        .userTexts(await s.stubRequests())
                        .some((value) => loose(value).includes(expected))
                        ? true
                        : null
                )
                .catch(async () => {
                    const copies = s
                        .userTexts(await s.stubRequests())
                        .filter((value) => value.includes(marker));
                    const differences = copies.map((value) => {
                        const copy = loose(value);
                        const from = copy.indexOf(marker);
                        return s.firstDifference(
                            expected,
                            copy.slice(from, from + expected.length)
                        );
                    });
                    throw new Error(
                        `no request carried the prompt exactly: ${differences.join("; ")}`
                    );
                });
            await page
                .getByText(`E2E-ACK ${marker} `, { exact: false })
                .last()
                .waitFor({ state: "visible", timeout: TURN_MS });
            // The session is still there for the next one.
            const after = `E2E-AFTER-LONG-${Date.now().toString(36)}`;
            await s.reply(page, after);
            await acknowledged(after);
        }));

    it("runs headless with plr run --output-format stream-json", () =>
        step("plr", async () => {
            const seed = s.readSeed();
            const cli = fileURLToPath(
                new URL("../../../../../packages/cli/dist/polaris.mjs", import.meta.url)
            );
            const marker = `E2E-HEADLESS-${Date.now().toString(36)}`;
            const args = [
                cli,
                "run",
                "--agent",
                s.AGENT,
                "--output-format",
                "stream-json",
                `${marker} say hi`
            ];
            const { code, stdout, stderr } = await new Promise<{
                code: number | null;
                stdout: string;
                stderr: string;
            }>((resolve) => {
                const child = spawn(process.execPath, args, {
                    env: { ...process.env, POLARIS_URL: s.BASE_URL, POLARIS_TOKEN: seed.cliToken },
                    stdio: ["ignore", "pipe", "pipe"]
                });
                let out = "";
                let err = "";
                child.stdout.on("data", (chunk) => (out += chunk));
                child.stderr.on("data", (chunk) => (err += chunk));
                const timer = setTimeout(() => child.kill("SIGTERM"), BOOT_MS);
                child.on("close", (exit) => {
                    clearTimeout(timer);
                    resolve({ code: exit, stdout: out, stderr: err });
                });
            });
            // stdout too: a result line there with no exit means plr finished and was held open.
            expect(
                code,
                `plr exited ${code}: ${stderr.slice(-2_000)}\nstdout: ${stdout.slice(-2_000)}`
            ).toBe(0);
            const frames = stdout.split("\n").filter(Boolean);
            for (const frame of frames)
                expect(() => JSON.parse(frame), `not JSON: ${frame.slice(0, 200)}`).not.toThrow();
            expect(stdout, "the answer in the stream").toContain(`E2E-ACK ${marker} `);
            await s.stubReceived(marker, 1_000);
        }));
});
