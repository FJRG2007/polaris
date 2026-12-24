/**
 * An end-to-end encrypted call between real browsers, through a real media
 * server (livekit-server in dev mode, started by the workflow) with Chromium's
 * fake camera and microphone, muted:
 *
 * a. Cal starts a video call in a sealed one-to-one and Dan answers with
 *    video: both say the call is encrypted with the conversation's own keys,
 *    each decodes the other's video, and the media server reports every track
 *    it relays as encrypted (GCM) - it only ever carries ciphertext;
 * b-c. Dan's phone joins mid-call and, one seat per account, takes his place
 *    from the computer: it joins the conversation's group, the call moves to
 *    the new epoch and key, and the phone and Cal decode each other under it.
 *
 * A frame that does not decrypt is dropped by the frame cryptor, so a video
 * whose decoded frame count keeps rising is a video whose key was right.
 *
 * Accounts of its own (seed.mjs): Cal and Dan. Skipped where no media server
 * was given (E2E_CALL_SERVER_URL), with that said in the output.
 */

import { join } from "node:path";
import { mkdirSync } from "node:fs";
import * as server from "./support/server";
import * as session from "./support/session";
import { RoomServiceClient } from "livekit-server-sdk";
import { CALL_KEY_ATTRIBUTE } from "../../../src/lib/chat/call-e2ee";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";

const CALL_SERVER = process.env.E2E_CALL_SERVER_URL ?? "";
const CALL_KEY = process.env.POLARIS_CALL_SERVER_API_KEY ?? "";
const CALL_SECRET = process.env.POLARIS_CALL_SERVER_API_SECRET ?? "";
const ARTIFACTS = process.env.E2E_ARTIFACTS_DIR ?? join(process.cwd(), "e2e-artifacts");
const JOIN_MS = 60_000;
const seed = session.readSeed();

const WORDS = {
    startVideo: session.text("channelHeader.startAVideoCall"),
    joinCall: session.text("channelHeader.joinTheCall"),
    joinWithVideo: session.text("callStage.joinWithVideo"),
    cameraOn: session.text("callRoom.startVideo"),
    leave: session.text("callRoom.leaveTheCall"),
    encrypted: session.text("callRoom.lock.bound"),
    boundHint: session.text("callRoom.lock.boundHint"),
    onHint: session.text("callRoom.lock.onHint")
};

let browser: Browser;
const contexts: BrowserContext[] = [];
const pages = new Map<string, Page>();

async function device(
    label: string,
    username: keyof typeof seed.users,
    phone = false
): Promise<Page> {
    const context = phone
        ? await session.phoneContext(browser)
        : await session.personContext(browser);
    await context.grantPermissions(["camera", "microphone"]);
    await context.tracing.start({ screenshots: true, snapshots: true });
    contexts.push(context);
    const page = await session.signIn(context, username);
    pages.set(label, page);
    return page;
}

/** The call's lock: its words, and the hint that says whose keys. */
async function lockOf(page: Page): Promise<{ words: string; hint: string }> {
    const status = page.getByRole("status").filter({ hasText: WORDS.encrypted }).first();
    await status.waitFor({ state: "visible", timeout: JOIN_MS });
    return {
        words: (await status.innerText()).trim(),
        hint: (await status.getAttribute("title")) ?? ""
    };
}

/** Decoded frames of every video playing a remote track on `page` (local previews are mirrored and muted). */
async function remoteFrames(page: Page): Promise<number[]> {
    return page.evaluate(() =>
        [...document.querySelectorAll("video")]
            .filter(
                (video) =>
                    video.srcObject instanceof MediaStream &&
                    !video.srcObject
                        .getTracks()
                        .some((track) => track.label.toLowerCase().includes("fake"))
            )
            .map((video) => video.getVideoPlaybackQuality().totalVideoFrames)
    );
}

/** Some remote video on `page` keeps decoding new frames: its key is right. */
async function decodes(page: Page, who: string): Promise<void> {
    let first: number[] = [];
    await expect
        .poll(
            async () => {
                first = await remoteFrames(page);
                return first.some((count) => count > 0);
            },
            { timeout: JOIN_MS, message: `${who}: a remote video decoding frames` }
        )
        .toBe(true);
    await page.waitForTimeout(2_000);
    const later = await remoteFrames(page);
    expect(
        later.some((count, index) => count > (first[index] ?? 0)),
        `${who}: decoded frames still rising (${first.join(",")} -> ${later.join(",")})`
    ).toBe(true);
}

/** What the media server says of every track in the call's room: all encrypted. */
async function tracksEncrypted(expectedParticipants: number): Promise<void> {
    const http = CALL_SERVER.replace(/^ws/, "http");
    const rooms = new RoomServiceClient(http, CALL_KEY, CALL_SECRET);
    await expect
        .poll(
            async () => {
                const all = await rooms.listRooms();
                for (const room of all) {
                    const people = await rooms.listParticipants(room.name);
                    if (people.length !== expectedParticipants) continue;
                    const tracks = people.flatMap((person) => person.tracks);
                    if (!tracks.length) continue;
                    return tracks.every((track) => track.encryption === 1)
                        ? "all encrypted"
                        : `clear: ${tracks
                              .filter((t) => t.encryption !== 1)
                              .map((t) => t.sid)
                              .join(",")}`;
                }
                return "no room with that many people yet";
            },
            { timeout: JOIN_MS, message: "the media server's view of the tracks" }
        )
        .toBe("all encrypted");
}

/** Each participant's announced call key epoch, as the media server holds it: printed while the call binds. */
async function announcedEpochs(): Promise<string> {
    const rooms = new RoomServiceClient(CALL_SERVER.replace(/^ws/, "http"), CALL_KEY, CALL_SECRET);
    const said: string[] = [];
    for (const room of await rooms.listRooms().catch(() => [])) {
        for (const person of await rooms.listParticipants(room.name).catch(() => [])) {
            const announce = person.attributes?.[CALL_KEY_ATTRIBUTE];
            let epoch = "none";
            try {
                epoch = String(
                    (JSON.parse(announce ?? "null") as { epoch?: string | null } | null)?.epoch ??
                        "null"
                );
            } catch {
                epoch = "unreadable";
            }
            said.push(`${person.identity.slice(-6)}=${epoch}`);
        }
    }
    return said.join(" ") || "nobody";
}

beforeAll(async () => {
    mkdirSync(ARTIFACTS, { recursive: true });
    browser = await chromium.launch({
        headless: true,
        args: [
            "--mute-audio",
            "--use-fake-ui-for-media-stream",
            "--use-fake-device-for-media-stream",
            "--autoplay-policy=no-user-gesture-required"
        ]
    });
}, 120_000);

afterEach(async (context) => {
    if (context.task.result?.state !== "fail") return;
    const name = context.task.name.replace(/[^a-z0-9]+/gi, "-").slice(0, 60);
    for (const [label, page] of pages) {
        if (page.isClosed()) continue;
        await page
            .screenshot({ path: join(ARTIFACTS, `call-${name}-${label}.png`), fullPage: true })
            .catch(() => {});
    }
});

afterAll(async () => {
    for (const [index, context] of contexts.entries()) {
        await context.tracing
            .stop({ path: join(ARTIFACTS, `trace-call-${index}.zip`) })
            .catch(() => {});
        await context.close().catch(() => {});
    }
    await browser?.close();
    await server.closeDatabase().catch(() => {});
}, 120_000);

describe.skipIf(!CALL_SERVER)("an end-to-end encrypted call between devices", () => {
    it("a-c. answered with video, joined mid-call by a phone, then switched to the phone: encrypted and decoding throughout", async () => {
        const channel = seed.channels.call;
        const cal = await device("cal", "cal");
        const dan = await device("dan-desk", "dan");
        await session.openChat(cal, channel);
        await session.openChat(dan, channel);
        // The conversation is sealed before the call, so the call can be bound to its keys.
        const tag = session.tag("ca");
        await session.send(cal, `${tag} before the call`);
        await session.seen(dan, `${tag} before the call`, 30_000);

        await cal.getByRole("button", { name: WORDS.startVideo, exact: true }).first().click();
        const answer = dan.getByRole("button", { name: WORDS.joinWithVideo, exact: true });
        await answer.first().waitFor({ state: "visible", timeout: JOIN_MS });
        await answer.first().click();

        for (const [page, who] of [
            [cal, "Cal"],
            [dan, "Dan"]
        ] as const) {
            // Bound once the leader has wrapped for everybody at one epoch, which may take an exchange.
            let last = "";
            await expect
                .poll(
                    async () => {
                        const hint = (await lockOf(page)).hint;
                        const epochs = await announcedEpochs();
                        if (epochs !== last)
                            console.log(
                                `${who}: lock "${hint === WORDS.boundHint ? "bound" : hint === WORDS.onHint ? "on" : hint}", announced epochs ${epochs}`
                            );
                        last = epochs;
                        return hint;
                    },
                    {
                        timeout: 30_000,
                        interval: 500,
                        message: `${who}: the call bound to the conversation's own keys`
                    }
                )
                .toBe(WORDS.boundHint);
        }
        await decodes(cal, "Cal sees Dan");
        await session.uxShot(cal, "call-lock-desktop");
        await decodes(dan, "Dan sees Cal");
        await tracksEncrypted(2);

        // b. Dan's phone joins mid-call.
        const phone = await device("dan-phone", "dan", true);
        await session.openChat(phone, channel);
        await phone.getByRole("button", { name: WORDS.joinCall }).first().click();
        // Encrypted once its key arrives: bound when it joined the group on
        // opening, exchanged between the people in the call otherwise.
        await expect
            .poll(
                async () => [WORDS.boundHint, WORDS.onHint].includes((await lockOf(phone)).hint),
                { timeout: 30_000, interval: 500, message: "the phone's lock" }
            )
            .toBe(true);
        console.log(
            `Phone: lock "${(await lockOf(phone)).hint === WORDS.boundHint ? "bound" : "on"}", announced epochs ${await announcedEpochs()}`
        );
        // Joining a running call opens no camera (channel-header.tsx): the
        // phone turns its own on, so there is a picture of it for Cal to decode.
        await phone.getByRole("button", { name: WORDS.cameraOn, exact: true }).first().click();
        // Bound, not only encrypted: both ends end up wrapped under the conversation's epoch.
        for (const [page, who] of [
            [phone, "Dan's phone"],
            [cal, "Cal"]
        ] as const)
            await expect
                .poll(async () => (await lockOf(page)).hint, {
                    timeout: 30_000,
                    interval: 500,
                    message: `${who}: the call still bound after the phone joined`
                })
                .toBe(WORDS.boundHint);
        // b-c. One seat per account: the phone joining takes Dan's place in the
        // call from the computer (the switch), under the key drawn for it.
        await decodes(phone, "Dan's phone sees Cal");
        await decodes(cal, "Cal sees Dan's phone");
        await session.uxShot(phone, "call-lock-phone");
        await tracksEncrypted(2);
    }, 900_000);
});
