/**
 * A voice conversation that is talked over (docs/polar-use-cases.md, C6), in a
 * real browser against a production build. The microphone is a tone the test
 * switches on and off, so the call's own gate, recorder and player run as they
 * do for a person; the transcription, the answer and the voice go through
 * Polaris to scripted providers (stub/speech.mjs).
 */

import { join } from "node:path";
import { prisma } from "@polaris/db";
import { calmInstance } from "./support/calm-instance";
import * as s from "./support/session";
import * as modelKeys from "@/lib/agents/model-keys";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { assignRole, createAuth, provisionUser, seedDefaultRoles, setUserAdmin } from "@polaris/auth";

const OUT = process.env.E2E_ARTIFACTS_DIR ?? ".";
const WAIT = { timeout: 60_000 };
/** How soon Polar has to be quiet once somebody talks over it. */
const QUIET_WITHIN_MS = 1500;

/** What the page's stand-in microphone and players are reached by. */
interface Ears {
    talk(on: boolean): void;
    players: HTMLAudioElement[];
}
type Listened = Window & { e2eEars?: Ears };

let browser: Browser;
let context: BrowserContext;
let page: Page;

const call = () => page.locator("[data-voice-call]");
const phase = (name: string) =>
    call().getByText(s.text(`voice.phase.${name}`), { exact: true }).first();

/** Talk for as long as a short sentence takes, then stop. */
async function talk(on: boolean): Promise<void> {
    await page.evaluate((value) => (window as Listened).e2eEars?.talk(value), on);
}

/** Whether any of Polar's voice is playing right now. */
const sounding = () =>
    page.evaluate(() =>
        ((window as Listened).e2eEars?.players ?? []).some(
            (player) => !player.paused && !player.ended && player.currentTime > 0
        )
    );

beforeAll(async () => {
    await seedDefaultRoles();
    await calmInstance();
    const { id: userId } = await provisionUser(createAuth(), {
        email: "voice@example.com",
        name: "Voice",
        username: "voice",
        password: process.env.E2E_PASSWORD ?? ""
    });
    await setUserAdmin(userId);
    await assignRole(userId, "admin");
    // Groq hears, answers and speaks, and has no live voice of its own, so the
    // call runs by transcription: the kind whose interruption is Polar's work.
    const row = { slug: "groq/e2e-chat", provider: "groq", modelId: "e2e-chat", name: "e2e-chat", attachment: true };
    await prisma.agentModel.upsert({ where: { slug: row.slug }, create: row, update: row });
    await modelKeys.createModelKey(userId, {
        provider: "groq",
        name: "e2e",
        secret: "e2e-key--groq--x",
        config: {}
    });

    browser = await chromium.launch({ args: s.browserArgs() });
    context = await s.personContext(browser);
    await context.grantPermissions(["microphone"]);
    await context.addInitScript(() => {
        const ears: Ears = { talk: () => undefined, players: [] };
        (window as Listened).e2eEars = ears;
        const RealAudio = window.Audio;
        window.Audio = class extends RealAudio {
            constructor(source?: string) {
                super(source);
                ears.players.push(this);
            }
        };
        if (!navigator.mediaDevices) return;
        navigator.mediaDevices.getUserMedia = async () => {
            const graph = new AudioContext();
            await graph.resume();
            const tone = graph.createOscillator();
            const volume = graph.createGain();
            const out = graph.createMediaStreamDestination();
            // Never a flat zero: a room is quiet, a dead microphone is silent.
            volume.gain.value = 0.0002;
            tone.connect(volume).connect(out);
            tone.start();
            ears.talk = (on) => {
                volume.gain.value = on ? 0.5 : 0.0002;
            };
            return out.stream;
        };
    });
    page = await s.signIn(context, "voice");
});

afterAll(async () => {
    if (page && !page.isClosed()) await page.screenshot({ path: join(OUT, "voice-last.png") });
    await browser?.close();
    await prisma.$disconnect();
});

describe("talking with Polar", () => {
    it("hears a question and answers it out loud", async () => {
        await page.goto("/polar");
        const open = page.getByRole("button", { name: s.text("voice.call"), exact: true }).last();
        await open.waitFor(WAIT);
        await open.click();
        await phase("listening").waitFor(WAIT);
        await talk(true);
        await phase("hearing").waitFor(WAIT);
        await page.waitForTimeout(800);
        await talk(false);
        await phase("speaking").waitFor(WAIT);
        await expect.poll(sounding, WAIT).toBe(true);
        await page.screenshot({ path: join(OUT, "voice-speaking.png") });
    });

    it("stops talking and listens when it is talked over", async () => {
        const from = Date.now();
        await talk(true);
        await expect.poll(sounding, { timeout: 10_000, interval: 50 }).toBe(false);
        expect(Date.now() - from).toBeLessThan(QUIET_WITHIN_MS);
        await phase("hearing").waitFor(WAIT);
        await page.screenshot({ path: join(OUT, "voice-interrupted.png") });
        await page.waitForTimeout(800);
        await talk(false);
        // The new question is answered, out loud again.
        await phase("speaking").waitFor(WAIT);
        await expect.poll(sounding, WAIT).toBe(true);
    });

    it("leaves both questions and their answers in the chat", async () => {
        await page.getByRole("button", { name: s.text("voice.end"), exact: true }).click();
        await expect.poll(sounding, { timeout: 5_000 }).toBe(false);
        for (const line of ["Tell me about boats.", "Stop there. What time is it?"])
            await page.getByText(line, { exact: true }).last().waitFor(WAIT);
        const thread = page.getByRole("log");
        await expect.poll(() => thread.getByText("ACK groq", { exact: true }).count(), WAIT).toBe(2);
        await page.screenshot({ path: join(OUT, "voice-chat.png") });
    });
});
