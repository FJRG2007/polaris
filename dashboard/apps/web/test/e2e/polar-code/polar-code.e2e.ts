/**
 * Polar Code end to end: one person, one Code session on this box (hostd, the
 * session image built from this commit, a real container), the agent pointed at
 * a deterministic stub model through the deployment's own key settings.
 *
 * Unit tests passed while real sessions clipped a long prompt and lost the
 * agent, ignored Esc and Stop, and named a session after a box-drawing table.
 * These scenarios use the screens the way the owner does and check what the
 * model was actually sent (stub/model-stub.mjs records every request).
 *
 * The scenarios run in order on the session the first one starts.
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
const INTERRUPT_BUDGET_MS = 2_000;

let browser: Browser;
let context: BrowserContext;
let page: Page;
let sessionId = "";

async function shot(name: string): Promise<void> {
    if (!ARTIFACTS || !page) return;
    await page.screenshot({ path: `${ARTIFACTS}/${name}.png`, fullPage: true }).catch(() => undefined);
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

/** Wait until the stub answered `marker` and the page shows that answer. */
async function acknowledged(marker: string, timeout = TURN_MS): Promise<void> {
    await s.stubReceived(marker, timeout);
    await page.getByText(/E2E-ACK [0-9a-f]{16}/).last().waitFor({ state: "visible", timeout });
}

/** Start a slow turn, wait until it is streaming, interrupt it with `how`, and time the hang-up. */
async function interruptWith(name: string, how: () => Promise<void>): Promise<number> {
    const marker = `E2E-SLOW-${name}-${Date.now().toString(36)}`;
    const before = (await s.stubAborts()).length;
    await s.reply(page, `${marker} count slowly`);
    await s.stubReceived(marker, TURN_MS);
    await page.getByText(/slow-3/).last().waitFor({ state: "visible", timeout: TURN_MS });
    const pressed = Date.now();
    await how();
    const abort = await s.eventually(`the slow turn being interrupted by ${name}`, 30_000, async () => {
        const aborts = await s.stubAborts();
        return aborts.slice(before).find((entry) => entry.tag === "slow") ?? null;
    });
    return abort.at - pressed;
}

beforeAll(async () => {
    browser = await chromium.launch({ args: ["--mute-audio"] });
    context = await s.personContext(browser);
    await context.tracing.start({ screenshots: true, snapshots: true });
    page = await s.signIn(context, "coder");
});

afterAll(async () => {
    if (ARTIFACTS) await context?.tracing.stop({ path: `${ARTIFACTS}/trace.zip` }).catch(() => undefined);
    await browser?.close();
    await prisma.$disconnect();
});

describe("Polar Code end to end", () => {
    it("starts a Code session from the composer", () =>
        step("start", async () => {
            await page.goto("/polar");
            await page.getByRole("radiogroup", { name: s.STRINGS.modeSwitch }).or(page.getByRole("group", { name: s.STRINGS.modeSwitch }))
                .getByText(s.STRINGS.code, { exact: true })
                .click();
            const prompt = [
                // The table first: a title taken from the first line is box drawing.
                "┌──────┬──────┐",
                "│ café │ ñandú│",
                "└──────┴──────┘",
                "E2E-START hello",
                "Say hello back."
            ].join("\n");
            await page.getByRole("textbox", { name: s.STRINGS.promptLabel }).fill(prompt);
            await page.getByRole("button", { name: s.STRINGS.start, exact: true }).first().click();
            sessionId = await s.sessionIdOf(page);
            await shot("started");
            await acknowledged("E2E-START", BOOT_MS);
            await shot("first-answer");
        }));

    it("names the session with a clean short title, never box drawing", () =>
        step("title", async () => {
            expect(sessionId).not.toBe("");
            const title = await s.eventually("the session getting a title", 60_000, async () => {
                const row = await prisma.agentSession.findUnique({ where: { id: sessionId }, select: { title: true } });
                return row?.title ? row.title : null;
            });
            expect(title, `title ${JSON.stringify(title)}`).not.toMatch(/[─-╿]/);
            expect(title, `title ${JSON.stringify(title)}`).not.toMatch(/[\r\n\t]/);
            expect(title.length, `title ${JSON.stringify(title)}`).toBeLessThanOrEqual(80);
            expect(title, `title ${JSON.stringify(title)}`).toMatch(/\p{L}{2}/u);
            await expect(page.getByText(title, { exact: false }).first().isVisible()).resolves.toBe(true);
        }));

    it("round-trips the bash, read and edit tools", () =>
        step("tools", async () => {
            await s.reply(page, "E2E-TOOLS write, read and edit the e2e file");
            await page.getByText("E2E-TOOLS-DONE").last().waitFor({ state: "visible", timeout: TURN_MS * 2 });
            const requests = await s.stubRequests();
            const results = requests.at(-1)?.body.messages?.filter(
                (message) =>
                    message.role === "tool" ||
                    (Array.isArray(message.content) && message.content.some((part) => (part as { type?: string }).type === "tool_result"))
            );
            expect(results?.length ?? 0, "tool results the model got back").toBeGreaterThanOrEqual(3);
            const flat = JSON.stringify(requests.at(-1)?.body.messages ?? []);
            expect(flat, "the read tool returned the file bash wrote").toContain("e2e-original");
        }));

    it("records the agent's hook events on the session", () =>
        step("hooks", async () => {
            const events = await prisma.agentSessionEvent.findMany({
                where: { sessionId },
                select: { kind: true, subject: true, detail: true }
            });
            expect(events.length, "hook events recorded").toBeGreaterThan(0);
            const tools = events.filter((event) => /bash|read|edit/i.test(`${event.subject} ${event.detail}`));
            expect(tools.length, `tool events among ${JSON.stringify(events.map((event) => event.kind))}`).toBeGreaterThan(0);
        }));

    it("answers /goal check", () =>
        step("goal", async () => {
            const before = await page.locator("body").innerText();
            await s.reply(page, "/goal check");
            await s.eventually(
                "an answer to /goal check",
                TURN_MS,
                async () => {
                    const now = await page.locator("body").innerText();
                    const added = now.length > before.length ? now.replace(before, "") : "";
                    return /goal/i.test(added) ? true : null;
                },
                1_000
            );
            await expect(page.getByRole("alert").filter({ hasText: /fail|error|could not/i }).count()).resolves.toBe(0);
        }));

    it("Esc interrupts a running turn within 2 s, and the next message works", () =>
        step("esc", async () => {
            const took = await interruptWith("esc", async () => {
                await s.replyBox(page).focus();
                await page.keyboard.press("Escape");
                await page.keyboard.press("Escape");
            });
            expect(took, "ms from Esc to the model call ending").toBeLessThanOrEqual(INTERRUPT_BUDGET_MS);
            const marker = `E2E-AFTER-ESC-${Date.now().toString(36)}`;
            await s.reply(page, marker);
            await acknowledged(marker);
        }));

    it("Stop interrupts a running turn within 2 s, and the next message works", () =>
        step("stop", async () => {
            const took = await interruptWith("stop", async () => {
                await page.getByRole("button", { name: s.STRINGS.stopTurn }).first().click();
            });
            expect(took, "ms from Stop to the model call ending").toBeLessThanOrEqual(INTERRUPT_BUDGET_MS);
            const marker = `E2E-AFTER-STOP-${Date.now().toString(36)}`;
            await s.reply(page, marker);
            await acknowledged(marker);
        }));

    it("delivers a 200 KB multi-line prompt to the model byte for byte", () =>
        step("long-prompt", async () => {
            const marker = `E2E-LONG-${Date.now().toString(36)}`;
            const prompt = s.longPrompt(marker, 200 * 1024);
            await s.reply(page, prompt);
            const received = await s.stubReceived(`${marker}-END`, TURN_MS).catch(async () => {
                const partial = await s.stubReceived(marker, 1_000).catch(() => "");
                const from = partial.indexOf(marker);
                throw new Error(
                    partial
                        ? `the model got a clipped prompt: ${s.firstDifference(prompt, partial.slice(from))}`
                        : "the model never got the long prompt"
                );
            });
            const from = received.indexOf(marker);
            const copy = received.slice(from, from + prompt.length);
            expect(copy === prompt, s.firstDifference(prompt, copy)).toBe(true);
            await page.getByText(/E2E-ACK [0-9a-f]{16}/).last().waitFor({ state: "visible", timeout: TURN_MS });
            const after = `E2E-AFTER-LONG-${Date.now().toString(36)}`;
            await s.reply(page, after);
            await acknowledged(after);
        }));

    it("keeps the whole transcript after a reload", () =>
        step("resume", async () => {
            const texts = s.userTexts(await s.stubRequests());
            for (const marker of ["E2E-START", "E2E-TOOLS", "E2E-AFTER-ESC", "E2E-AFTER-STOP"]) {
                expect(texts.some((value) => value.includes(marker)), `${marker} was sent`).toBe(true);
            }
            await page.reload();
            for (const marker of ["E2E-START hello", "E2E-TOOLS-DONE", "E2E-AFTER-ESC", "E2E-AFTER-STOP"]) {
                await page.getByText(marker).first().waitFor({ state: "attached", timeout: 60_000 });
            }
            const marker = `E2E-AFTER-RELOAD-${Date.now().toString(36)}`;
            await s.reply(page, marker);
            await acknowledged(marker);
        }));

    it("runs headless with plr run --output-format stream-json", () =>
        step("plr", async () => {
            const seed = s.readSeed();
            const cli = fileURLToPath(new URL("../../../../../packages/cli/dist/polaris.mjs", import.meta.url));
            const marker = `E2E-HEADLESS-${Date.now().toString(36)}`;
            const { code, stdout, stderr } = await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
                const child = spawn(process.execPath, [cli, "run", "--output-format", "stream-json", `${marker} say hi`], {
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
            expect(code, `plr exited ${code}: ${stderr.slice(-2_000)}`).toBe(0);
            const frames = stdout.split("\n").filter(Boolean);
            for (const frame of frames) expect(() => JSON.parse(frame), `not JSON: ${frame.slice(0, 200)}`).not.toThrow();
            expect(stdout, "the answer in the stream").toMatch(/E2E-ACK [0-9a-f]{16}/);
            await s.stubReceived(marker, 1_000);
        }));
});
