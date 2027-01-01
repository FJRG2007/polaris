/**
 * A model on the person's own computer (docs/polar-use-cases.md, P7): the real
 * dashboard and its socket sidecar (ws-server.mjs), a computer paired the way
 * the app pairs one, and in this process the program on that computer (the
 * runner protocol) and the model server it finds there. Chat is used from the
 * browser. Polaris never dials the model server itself.
 */

import { join } from "node:path";
import { mkdirSync } from "node:fs";
import { prisma } from "@polaris/db";
import * as s from "./support/session";
import { fileURLToPath } from "node:url";
import { createServer, type Server } from "node:http";
import { spawn, type ChildProcess } from "node:child_process";
import * as computers from "@/lib/computers/computer-service";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";

const MODEL_NAME = "Fixture local model";
const ANSWER = "hello from the model on my computer";
const SIDECAR = "ws://127.0.0.1:3001/api/deploy/ws/runner";

interface Socket {
    send(data: string): void;
    close(): void;
    addEventListener(type: string, listener: (event: { data?: unknown }) => void): void;
}

let sidecar: ChildProcess;
let modelServer: Server;
let modelPort = 0;
let socket: Socket;
let heartbeat: ReturnType<typeof setInterval>;
let browser: Browser;
let context: BrowserContext;
let runnerId = "";
const asked: string[] = [];

const frame = (type: string, body: object) => socket.send(JSON.stringify({ v: 1, type, ...body }));

/** What the program on the computer does with a turn: ask its own model server. */
async function answerTurn(turn: { turnId: string; messages: { text: string }[] }): Promise<void> {
    let seq = 0;
    const event = (body: object) => frame("chat.event", { turnId: turn.turnId, seq: seq++, event: body });
    try {
        const answer = await fetch(`http://127.0.0.1:${modelPort}/v1/chat/completions`, {
            method: "POST",
            body: JSON.stringify({ messages: turn.messages }),
            signal: AbortSignal.timeout(10_000)
        });
        event({ kind: "text", text: ((await answer.json()) as { text: string }).text });
        event({ kind: "finish", reason: "stop", usage: { input: 5, output: 5 } });
    } catch {
        event({ kind: "error", code: "unreachable" });
    }
}

/** The program connecting, saying what this computer has. */
async function connect(token: string): Promise<void> {
    const Ws = WebSocket as unknown as new (url: string, options: object) => Socket;
    socket = new Ws(SIDECAR, { headers: { authorization: `Bearer ${token}` } });
    await new Promise<void>((resolve, reject) => {
        socket.addEventListener("error", () => reject(new Error("the sidecar refused the computer")));
        socket.addEventListener("open", () =>
            frame("hello", { runnerVersion: "1.0.0", protocol: { min: 1, max: 1 } })
        );
        socket.addEventListener("message", (event) => {
            const message = JSON.parse(String(event.data)) as { type: string; turnId: string; messages: { text: string }[] };
            if (message.type === "welcome") resolve();
            if (message.type === "chat.turn") void answerTurn(message);
        });
    });
    frame("capabilities", {
        os: { platform: "linux", release: "6.0", arch: "x64" },
        hostname: "fixture-computer",
        shells: [],
        clis: [],
        maxSessions: 0,
        features: ["claude-chat", "local-models"],
        localModels: [
            { server: "ollama", host: "127.0.0.1:11434", models: [{ id: "fixture:latest", name: MODEL_NAME }] }
        ]
    });
    heartbeat = setInterval(() => frame("heartbeat", { sessions: [] }), 10_000);
}

async function ask(page: Page, words: string): Promise<void> {
    await page.getByRole("textbox", { name: s.STRINGS.promptLabel }).or(page.getByRole("textbox").last()).first().fill(words);
    await page.keyboard.press("Enter");
}

beforeAll(async () => {
    const { userId } = s.readSeed();
    mkdirSync(process.env.E2E_ARTIFACTS_DIR ?? "polar-code-artifacts", { recursive: true });
    // The sidecar a deployment starts beside the dashboard.
    sidecar = spawn("node", ["ws-server.mjs"], {
        cwd: fileURLToPath(new URL("../../..", import.meta.url)),
        env: { ...process.env, NODE_ENV: "production", PORT: "3000", POLARIS_WS_PORT: "3001", NODE_OPTIONS: "" },
        stdio: "inherit"
    });
    modelServer = createServer((req, res) => {
        let body = "";
        req.on("data", (chunk) => (body += chunk));
        req.on("end", () => {
            asked.push(body);
            res.writeHead(200, { "content-type": "application/json", connection: "close" });
            res.end(JSON.stringify({ text: ANSWER }));
        });
    });
    await new Promise<void>((resolve) => modelServer.listen(0, "127.0.0.1", resolve));
    modelPort = (modelServer.address() as { port: number }).port;

    const pairing = await computers.openPairing(userId);
    const paired = pairing && (await computers.claimPairing({ code: pairing.code, name: "Fixture computer" }));
    if (!paired) throw new Error("the computer could not be paired");
    runnerId = paired.runnerId;
    await s.eventually("the sidecar taking the computer", 30_000, async () => {
        await connect(paired.token);
        return true;
    });
    await s.eventually("the computer being online", 30_000, async () => {
        const row = await prisma.agentRunner.findUnique({ where: { id: runnerId }, select: { capabilities: true, relayNode: true } });
        return row?.relayNode && row.capabilities ? true : null;
    });

    browser = await chromium.launch({ args: s.browserArgs() });
    context = await s.personContext(browser);
    await (await s.signIn(context, "coder")).close();
}, 120_000);

afterAll(async () => {
    clearInterval(heartbeat);
    socket?.close();
    modelServer?.close();
    sidecar?.kill();
    await browser?.close();
    await prisma.$disconnect();
});

describe("a model on the person's computer", () => {
    it("P7: answers in Chat, and says so when its server or the computer is off", { timeout: 300_000 }, async () => {
        const page = await context.newPage();
        const shot = (name: string) =>
            page.screenshot({
                path: join(process.env.E2E_ARTIFACTS_DIR ?? "polar-code-artifacts", `computer-${name}.png`)
            });
        await page.addInitScript(() => localStorage.setItem("polar.mode", "chat"));
        await page.goto("/polar?new=1");
        await page.locator(`button[title="${s.text("picker.title")}"]:visible`).last().click();
        await page.getByPlaceholder(s.text("picker.search")).fill(MODEL_NAME);
        await page.getByRole("menu").last().getByText(new RegExp(MODEL_NAME)).first().click();
        await page.keyboard.press("Escape");

        await ask(page, "P7-HELLO say hello");
        await page.getByText(ANSWER).last().waitFor({ timeout: 60_000 });
        expect(asked.join("\n")).toContain("P7-HELLO");

        // The model server stops; the computer stays on.
        modelServer.close();
        modelServer.closeAllConnections();
        await ask(page, "P7-SERVER-OFF say hello");
        await page
            .getByText(s.text("localModels.errors.unreachable").replace("{server}", "Ollama"))
            .first()
            .waitFor({ timeout: 60_000 });
        await shot("server-off");

        // The computer is switched off.
        clearInterval(heartbeat);
        socket.close();
        await s.eventually("the computer being offline", 30_000, async () => {
            const row = await prisma.agentRunner.findUnique({ where: { id: runnerId }, select: { relayNode: true } });
            return row?.relayNode ? null : true;
        });
        await ask(page, "P7-COMPUTER-OFF say hello");
        await page.getByText(s.text("localModels.errors.offline")).first().waitFor({ timeout: 60_000 });
        await shot("computer-off");
    });
});
