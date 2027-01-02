/**
 * Changing engine in one running Code session, as the thread's Switch does it:
 * Claude Code to Codex, back, to Polaris's own agent and back again, a change
 * asked while a turn runs, and one after the session was stopped and continued.
 * Each time the new agent's own first turn, as the scripted model received it,
 * has to carry what was said and which files were written.
 *
 * The two tools run on the machine's own login: an API key runs on Polaris's
 * own agent (`nativeCanServe`), so a tool is only ever switched to for a plan
 * or a sign-in. ci/switch-overlay.sh makes the session image such a machine,
 * with fixture values the scripted model accepts.
 */

import { prisma } from "@polaris/db";
import * as s from "./support/session";
import { createHash } from "node:crypto";
import { fromWire } from "@/lib/app-bundles/wire";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const BOOT_MS = 8 * 60_000;
const TURN_MS = 180_000;

const CLAUDE = { source: "machine:claude", provider: "", model: null };
const CODEX = { source: "machine:codex", provider: "", model: null };
const NATIVE = { source: "polar:enigma", provider: "enigma", model: "e2e-model" };

let browser: Browser;
let page: Page;
let sessionId = "";

/** What the person has said, oldest first; every later agent must be told. */
const said: string[] = [];

beforeAll(async () => {
    browser = await chromium.launch({ args: s.browserArgs() });
    const context = await s.personContext(browser);
    page = await s.signIn(context, "coder");
});

afterAll(async () => {
    if (sessionId) await s.stopSession(sessionId).catch(() => undefined);
    await browser?.close();
    await prisma.$disconnect();
});

/** The same POST the Switch dialog sends, from the signed-in page. */
async function post(path: string, body: unknown): Promise<{ id?: string; error?: string }> {
    const answer = await page.evaluate(
        async ([url, sent]) => {
            const response = await fetch(url!, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: sent
            });
            return { status: response.status, text: await response.text() };
        },
        [path, JSON.stringify(body)]
    );
    expect(answer.status, `${path}: ${answer.text.slice(0, 400)}`).toBe(200);
    return fromWire((JSON.parse(answer.text) as { value?: unknown }).value) as {
        id?: string;
        error?: string;
    };
}

/** The notes agents have been started with, as the model received them. */
async function notes(): Promise<string[]> {
    return s
        .userTexts(s.agentTurns(await s.stubRequests()))
        .filter((text) => text.includes("<polaris-handoff"))
        // Codex names its thread from its first message, in a request of its own.
        .filter((text) => !/Generate a concise, single-line task title/.test(text));
}

/** Wait until the session's transcript holds the scripted answer to `text`. */
async function answered(text: string): Promise<void> {
    const sha = createHash("sha256").update(text, "utf8").digest("hex").slice(0, 16);
    await s.eventually(`the answer to "${text.slice(0, 40)}" in the transcript`, TURN_MS, async () =>
        (await prisma.agentSessionMessage.count({
            where: { sessionId, role: "agent", kind: "text", body: { contains: sha } }
        })) > 0
            ? true
            : null
    );
}

/** Say something to the running agent and wait for its answer. */
async function say(marker: string): Promise<void> {
    const text = `${marker} please note this`;
    const seed = s.readSeed();
    // A session still coming up refuses the prompt; asked again until it takes it.
    await s.eventually(
        `the session taking "${marker}"`,
        BOOT_MS,
        async () => {
            const response = await fetch(`${s.BASE_URL}/api/v1/sessions/${sessionId}/prompt`, {
                method: "POST",
                headers: { authorization: `Bearer ${seed.cliToken}`, "content-type": "application/json" },
                body: JSON.stringify({ text })
            });
            return response.ok ? true : null;
        },
        2_000
    );
    await answered(await s.stubReceived(marker, TURN_MS));
    said.push(marker);
}

/**
 * Switch, and check the note the new agent was started with: everything said so
 * far and the file the tools wrote.
 */
async function switchTo(pick: typeof CLAUDE | typeof NATIVE, cli: string): Promise<string> {
    const before = (await notes()).length;
    const answer = await post("/api/polar/code/switch", { sessionId, pick });
    expect(answer.error).toBeUndefined();
    expect(answer.id, "the switch happens in the same session").toBe(sessionId);
    const note = await s.eventually(`${cli} being told the conversation`, BOOT_MS, async () => {
        const all = await notes();
        return all.length > before ? all.at(-1)! : null;
    });
    const row = await prisma.agentSession.findUnique({
        where: { id: sessionId },
        select: { cli: true, state: true, error: true }
    });
    expect(row?.cli, JSON.stringify(row)).toBe(cli);
    for (const marker of said) expect(note, `${cli} was not told ${marker}`).toContain(marker);
    expect(note, `${cli} was not told which file changed`).toContain("/tmp/e2e-tools.txt");
    await answered(note);
    return note;
}

/** The agent's own request that carried `marker`. */
async function requestWith(marker: string): Promise<s.StubRequest> {
    return s.eventually(`the request with ${marker}`, TURN_MS, async () => {
        const turns = s.agentTurns(await s.stubRequests());
        return turns.find((request) => s.userTexts([request]).some((text) => text.includes(marker))) ?? null;
    });
}

/** Hold the session in Chat, asked again while it is still on its last turn. */
async function toChat(): Promise<void> {
    await s.eventually("the session moving to Chat", TURN_MS, async () =>
        (await post("/api/polar/code/surface", { sessionId, surface: "chat" })).error ? null : true
    );
}

/** Change the running session's model as the thread's picker does, and check
 *  the next message is answered by it. */
async function changeModel(model: string, marker: string): Promise<s.StubRequest> {
    const answer = await post("/api/polar/code/model", { sessionId, model });
    expect(answer.error, `changing to ${model}`).toBeUndefined();
    await say(marker);
    const request = await requestWith(marker);
    expect((request.body as { model?: string }).model, `who answered ${marker}`).toBe(model);
    return request;
}

describe("changing engine in one Code session", () => {
    it("starts on Claude Code and writes a file", async () => {
        sessionId = await s.startSession("E2E-SWITCH-START hello");
        await answered(await s.stubReceived("E2E-SWITCH-START", BOOT_MS));
        said.push("E2E-SWITCH-START");
        const seed = s.readSeed();
        await fetch(`${s.BASE_URL}/api/v1/sessions/${sessionId}/prompt`, {
            method: "POST",
            headers: { authorization: `Bearer ${seed.cliToken}`, "content-type": "application/json" },
            body: JSON.stringify({ text: "E2E-TOOLS write, read and edit the e2e file" })
        });
        await s.eventually("the file being written and edited", TURN_MS, async () =>
            (await prisma.agentSessionMessage.count({
                where: { sessionId, role: "agent", body: { contains: "E2E-TOOLS-DONE" } }
            })) > 0
                ? true
                : null
        );
        said.push("E2E-TOOLS");
    });

    it("goes to Codex, back to Claude Code, to Polaris's own agent and back", async () => {
        await switchTo(CODEX, "codex");
        await say("E2E-SAID-CODEX");
        await switchTo(CLAUDE, "claude");
        await say("E2E-SAID-CLAUDE");
        await switchTo(NATIVE, "polaris-native");
        await say("E2E-SAID-NATIVE");
        await switchTo(CLAUDE, "claude");
        await say("E2E-SAID-BACK");
    });

    it("changes model between two messages in Chat, twice, with the session's tools there", async () => {
        await toChat();
        const first = await changeModel("claude-sonnet-5-6", "E2E-MODEL-ONE");
        // Chat starts Claude Code through an adapter, which gave it none of them.
        expect(JSON.stringify(first.body), "the Polaris tools in Chat").toContain("mcp__polaris__");
        await changeModel("claude-opus-5-5", "E2E-MODEL-TWO");
        const row = await prisma.agentSession.findUnique({
            where: { id: sessionId },
            select: { surface: true }
        });
        expect(row?.surface, "the session stayed in Chat").toBe("chat");
    });

    it("changes Codex's model between two messages in Chat", async () => {
        await switchTo(CODEX, "codex");
        await toChat();
        await changeModel("e2e-codex-one", "E2E-CODEX-ONE");
        await changeModel("e2e-codex-two", "E2E-CODEX-TWO");
        await switchTo(CLAUDE, "claude");
    });

    it("changes while a turn is running, which is hung up", async () => {
        const marker = "E2E-SLOW-SWITCH";
        const seed = s.readSeed();
        const aborts = (await s.stubAborts()).length;
        await fetch(`${s.BASE_URL}/api/v1/sessions/${sessionId}/prompt`, {
            method: "POST",
            headers: { authorization: `Bearer ${seed.cliToken}`, "content-type": "application/json" },
            body: JSON.stringify({ text: `${marker} count slowly` })
        });
        await s.stubReceived(marker, TURN_MS);
        await s.eventually("the slow answer streaming", TURN_MS, async () =>
            (await s.stubStreaming()).some((entry) => entry.words >= 3) ? true : null
        );
        // The transcript may not hold the running turn yet; it has to by the
        // time the note is written, which is what the marker checks.
        said.push(marker);
        await switchTo(CODEX, "codex");
        const after = (await s.stubAborts()).slice(aborts);
        expect(after.some((entry) => entry.tag === "slow"), "the running turn was hung up").toBe(true);
        await say("E2E-SAID-AFTER-SLOW");
    });

    it("changes after the session was stopped and continued", async () => {
        await s.stopSession(sessionId);
        await s.eventually("the session stopping", BOOT_MS, async () => {
            const row = await prisma.agentSession.findUnique({
                where: { id: sessionId },
                select: { state: true }
            });
            return row?.state === "stopped" ? true : null;
        });
        const continued = await post("/api/polar/code/continue", { sessionId });
        expect(continued.error).toBeUndefined();
        expect(continued.id).toBe(sessionId);
        await say("E2E-SAID-CONTINUED");
        await switchTo(CLAUDE, "claude");
        await say("E2E-SAID-LAST");
    });
});
