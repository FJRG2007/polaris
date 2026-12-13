/**
 * The remote-support handshake and frame encryption. What a malicious relay
 * (the instance itself) can do here is guess the code, swap a public value,
 * replay a message from another session or instance, flip header bytes, or
 * replay and reorder frames. Every one of those must end with nothing opened.
 *
 * The key schedule and the AEAD are also checked against node:crypto's own
 * HKDF and AES-GCM, so the vectors are not only this code agreeing with itself.
 */

import { describe, expect, it } from "vitest";
import { canonical, concat } from "../src/bytes";
import { createDecipheriv, createHash, hkdfSync } from "node:crypto";
import {
    SUPPORT_CHANNELS,
    SUPPORT_FLAGS,
    SUPPORT_HEADER_BYTES,
    decodeSupportFrame
} from "@polaris/core/support-protocol";
import * as session from "../src/support-session";

const BINDING: session.SupportBinding = {
    session: "0190a1b2-0000-7000-8000-000000000001",
    rendezvous: "1234",
    origin: "https://polaris.example"
};
const SECRET = "56789";

const seeded = (label: string, length: number) =>
    new Uint8Array(createHash("sha512").update(label).digest()).subarray(0, length);
const VIEWER_RANDOM: session.SupportTestRandom = {
    spake: seeded("viewer spake", 64),
    kemSeed: seeded("viewer kem", 32)
};
const HOST_RANDOM: session.SupportTestRandom = {
    spake: seeded("host spake", 64),
    ekm: seeded("host ekm", 64)
};

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const text = (value: string) => new TextEncoder().encode(value);

async function establish(
    viewerSecret = SECRET,
    hostSecret = SECRET,
    viewerBinding = BINDING,
    hostBinding = BINDING
): Promise<{ viewer: session.SupportCipher; host: session.SupportCipher }> {
    const viewer = await session.beginViewerHandshake(viewerSecret, viewerBinding);
    const host = await session.answerViewerHandshake(hostSecret, hostBinding, viewer.hello);
    const { confirm, cipher } = await viewer.finish(host.reply);
    return { viewer: cipher, host: await host.finish(confirm) };
}

describe("support handshake", () => {
    it("matches the known answers for fixed randomness", async () => {
        const viewer = await session.beginViewerHandshake(SECRET, BINDING, VIEWER_RANDOM);
        const host = await session.answerViewerHandshake(
            SECRET,
            BINDING,
            viewer.hello,
            HOST_RANDOM
        );
        expect(viewer.hello.length).toBe(session.SUPPORT_HELLO_BYTES);
        expect(host.reply.length).toBe(session.SUPPORT_REPLY_BYTES);
        const { confirm, cipher } = await viewer.finish(host.reply);
        expect(confirm.length).toBe(session.SUPPORT_CONFIRM_BYTES);
        const hostCipher = await host.finish(confirm);
        const fromHost = await hostCipher.seal(SUPPORT_CHANNELS.control, text("hello viewer"));
        const fromViewer = await cipher.seal(SUPPORT_CHANNELS.input, text("hello host"));
        const answers = {
            hello: digest(viewer.hello),
            reply: digest(host.reply),
            confirm: hex(confirm),
            fromHost: hex(fromHost),
            fromViewer: hex(fromViewer)
        };
        expect(answers).toEqual(GOLDEN);
    });

    it("establishes both directions with the same code", async () => {
        const { viewer, host } = await establish();
        const opened = await host.open(await viewer.seal(SUPPORT_CHANNELS.input, text("click")));
        expect(opened.channel).toBe(SUPPORT_CHANNELS.input);
        expect(opened.flags).toBe(SUPPORT_FLAGS.first | SUPPORT_FLAGS.last);
        expect(new TextDecoder().decode(opened.payload)).toBe("click");
        const back = await viewer.open(
            await host.seal(
                SUPPORT_CHANNELS.video,
                new Uint8Array(1000).fill(7),
                SUPPORT_FLAGS.first
            )
        );
        expect(back.flags).toBe(SUPPORT_FLAGS.first);
        expect(back.payload.every((byte) => byte === 7)).toBe(true);
    });

    it("fails the viewer's check on a wrong code, and the host never confirms", async () => {
        const viewer = await session.beginViewerHandshake("56780", BINDING);
        const host = await session.answerViewerHandshake(SECRET, BINDING, viewer.hello);
        await expect(viewer.finish(host.reply)).rejects.toMatchObject({ reason: "confirm_failed" });
    });

    it("fails on a different session, rendezvous or instance", async () => {
        for (const other of [
            { ...BINDING, session: "0190a1b2-0000-7000-8000-000000000002" },
            { ...BINDING, rendezvous: "1235" },
            { ...BINDING, origin: "https://elsewhere.example" }
        ]) {
            await expect(establish(SECRET, SECRET, BINDING, other)).rejects.toBeInstanceOf(
                session.SupportHandshakeError
            );
        }
    });

    it("fails when the relay swaps the viewer's public key or the host's encapsulation", async () => {
        const viewer = await session.beginViewerHandshake(SECRET, BINDING);
        const intruder = await session.beginViewerHandshake(SECRET, BINDING);
        // The relay puts its own X-Wing key in front of the viewer's SPAKE2 message.
        const swapped = concat(intruder.hello.subarray(0, 1217), viewer.hello.subarray(1217));
        const host = await session.answerViewerHandshake(SECRET, BINDING, swapped);
        await expect(viewer.finish(host.reply)).rejects.toMatchObject({ reason: "confirm_failed" });

        const honest = await session.beginViewerHandshake(SECRET, BINDING);
        const answer = await session.answerViewerHandshake(SECRET, BINDING, honest.hello);
        const flipped = new Uint8Array(answer.reply);
        flipped[10] ^= 0x01;
        await expect(honest.finish(flipped)).rejects.toBeInstanceOf(session.SupportHandshakeError);
    });

    it("lets the host refuse a forged confirmation", async () => {
        const viewer = await session.beginViewerHandshake(SECRET, BINDING);
        const host = await session.answerViewerHandshake(SECRET, BINDING, viewer.hello);
        const { confirm } = await viewer.finish(host.reply);
        const forged = new Uint8Array(confirm);
        forged[5] ^= 0x80;
        await expect(host.finish(forged)).rejects.toMatchObject({ reason: "confirm_failed" });
        // A handshake is one try: the real confirmation does not open it afterwards.
        await expect(host.finish(confirm)).rejects.toMatchObject({ reason: "malformed" });
    });

    it("refuses malformed messages without throwing anything else", async () => {
        await expect(
            session.answerViewerHandshake(SECRET, BINDING, new Uint8Array(10))
        ).rejects.toMatchObject({ reason: "malformed" });
        const wrongTag = new Uint8Array(session.SUPPORT_HELLO_BYTES);
        wrongTag[0] = 2;
        await expect(
            session.answerViewerHandshake(SECRET, BINDING, wrongTag)
        ).rejects.toMatchObject({ reason: "malformed" });
        const viewer = await session.beginViewerHandshake(SECRET, BINDING);
        await expect(
            viewer.finish(new Uint8Array(session.SUPPORT_REPLY_BYTES))
        ).rejects.toBeInstanceOf(session.SupportHandshakeError);
        await expect(session.beginViewerHandshake("1234", BINDING)).rejects.toThrow();
        await expect(
            session.beginViewerHandshake(SECRET, { ...BINDING, origin: "polaris.example" })
        ).rejects.toThrow();
    });

    it("gives the code up on the host after three failed confirmations", async () => {
        const guard = new session.SupportCodeGuard();
        for (let attempt = 0; attempt < 3; attempt++) {
            const viewer = await session.beginViewerHandshake(SECRET, BINDING);
            const host = await guard.answer(SECRET, BINDING, viewer.hello);
            const forged = new Uint8Array(session.SUPPORT_CONFIRM_BYTES);
            forged[0] = 3;
            await expect(host.finish(forged)).rejects.toMatchObject({ reason: "confirm_failed" });
        }
        expect(guard.open).toBe(false);
        const viewer = await session.beginViewerHandshake(SECRET, BINDING);
        await expect(guard.answer(SECRET, BINDING, viewer.hello)).rejects.toMatchObject({
            reason: "refused"
        });
    });

    it("counts a hello that is never confirmed as a failed guess", async () => {
        const guard = new session.SupportCodeGuard();
        for (let attempt = 0; attempt < 3; attempt++) {
            const guess = await session.beginViewerHandshake(`0000${attempt}`, BINDING);
            const host = await guard.answer(SECRET, BINDING, guess.hello);
            await expect(guess.finish(host.reply)).rejects.toMatchObject({
                reason: "confirm_failed"
            });
        }
        expect(guard.open).toBe(false);
        const viewer = await session.beginViewerHandshake(SECRET, BINDING);
        await expect(guard.answer(SECRET, BINDING, viewer.hello)).rejects.toMatchObject({
            reason: "refused"
        });
    });

    it("does not charge a malformed hello or a confirmed handshake", async () => {
        const guard = new session.SupportCodeGuard(1);
        await expect(guard.answer(SECRET, BINDING, new Uint8Array(10))).rejects.toMatchObject({
            reason: "malformed"
        });
        for (let attempt = 0; attempt < 2; attempt++) {
            const viewer = await session.beginViewerHandshake(SECRET, BINDING);
            const host = await guard.answer(SECRET, BINDING, viewer.hello);
            const { confirm } = await viewer.finish(host.reply);
            await host.finish(confirm);
        }
        expect(guard.open).toBe(true);
    });

    it("carries handshake messages in plaintext handshake frames", () => {
        const frame = session.supportHandshakeFrame(new Uint8Array([3, 1, 2]), 2);
        expect(decodeSupportFrame(frame).channel).toBe(SUPPORT_CHANNELS.handshake);
        expect([...session.readSupportHandshakeFrame(frame)]).toEqual([3, 1, 2]);
        expect(() =>
            session.readSupportHandshakeFrame(frame.subarray(0, SUPPORT_HEADER_BYTES))
        ).toThrow(session.SupportHandshakeError);
    });
});

describe("support frames", () => {
    it("derives keys and seals frames the way node:crypto computes them", async () => {
        const kem = seeded("kem", 32);
        const pake = seeded("pake", 64);
        const transcript = seeded("transcript", 32);
        const keys = await session.deriveSupportKeys(kem, pake, transcript);
        const label = "polaris/remote-support/v1";
        const expected = (purpose: string) =>
            Buffer.from(
                hkdfSync("sha256", concat(kem, pake), transcript, canonical(label, purpose), 32)
            ).toString("hex");
        expect(hex(keys.hostToViewer)).toBe(expected("traffic host to viewer"));
        expect(hex(keys.viewerToHost)).toBe(expected("traffic viewer to host"));
        expect(hex(keys.hostConfirm)).toBe(expected("confirm host"));

        const epochKey = await session.epochKeyBytes(keys.hostToViewer, 0);
        expect(hex(epochKey)).toBe(
            Buffer.from(
                hkdfSync(
                    "sha256",
                    keys.hostToViewer,
                    new Uint8Array(0),
                    canonical(label, "epoch", 0),
                    32
                )
            ).toString("hex")
        );
        const sender = new session.SupportCipher(keys.hostToViewer, keys.viewerToHost);
        await sender.seal(SUPPORT_CHANNELS.control, text("first"));
        const frame = await sender.seal(SUPPORT_CHANNELS.chat, text("second"));
        const decoded = decodeSupportFrame(frame);
        expect(decoded.counter).toBe(1);
        const nonce = Buffer.alloc(12);
        nonce.writeUInt32BE(0, 0);
        nonce.writeBigUInt64BE(1n, 4);
        const decipher = createDecipheriv("aes-256-gcm", epochKey, nonce);
        decipher.setAAD(decoded.header);
        decipher.setAuthTag(decoded.payload.subarray(decoded.payload.length - 16));
        const plain = Buffer.concat([
            decipher.update(decoded.payload.subarray(0, decoded.payload.length - 16)),
            decipher.final()
        ]);
        expect(plain.toString()).toBe("second");
    });

    it("rejects a replayed frame, a flipped header and the wrong direction", async () => {
        const { viewer, host } = await establish();
        const frame = await viewer.seal(SUPPORT_CHANNELS.input, text("once"));
        await host.open(frame);
        await expect(host.open(frame)).rejects.toBeInstanceOf(session.SupportFrameRejected);

        const next = await viewer.seal(SUPPORT_CHANNELS.input, text("key"));
        const relabeled = new Uint8Array(next);
        relabeled[1] = SUPPORT_CHANNELS.chat;
        await expect(host.open(relabeled)).rejects.toBeInstanceOf(session.SupportFrameRejected);
        // The genuine frame still opens: a forged one does not burn its counter.
        await expect(host.open(next)).resolves.toMatchObject({ channel: SUPPORT_CHANNELS.input });

        const own = await host.seal(SUPPORT_CHANNELS.input, text("mine"));
        await expect(host.open(own)).rejects.toBeInstanceOf(session.SupportFrameRejected);
        await expect(host.open(new Uint8Array(8))).rejects.toBeInstanceOf(
            session.SupportFrameRejected
        );
        await expect(
            host.open(session.supportHandshakeFrame(new Uint8Array(40), 0))
        ).rejects.toBeInstanceOf(session.SupportFrameRejected);
    });

    it("accepts reordering inside the window and refuses what fell out of it", async () => {
        const { viewer, host } = await establish();
        const frames = [];
        for (let index = 0; index < 70; index++)
            frames.push(await viewer.seal(SUPPORT_CHANNELS.video, Uint8Array.of(index)));
        await host.open(frames[69]!);
        await expect(host.open(frames[10]!)).resolves.toBeTruthy();
        await expect(host.open(frames[10]!)).rejects.toBeInstanceOf(session.SupportFrameRejected);
        await expect(host.open(frames[2]!)).rejects.toBeInstanceOf(session.SupportFrameRejected);
    });

    it("moves to a new key on schedule and the peer follows", async () => {
        let clock = 1_000_000;
        const keys = await session.deriveSupportKeys(
            seeded("k", 32),
            seeded("p", 64),
            seeded("t", 32)
        );
        const sender = new session.SupportCipher(keys.viewerToHost, keys.hostToViewer, () => clock);
        const receiver = new session.SupportCipher(
            keys.hostToViewer,
            keys.viewerToHost,
            () => clock
        );
        const before = await sender.seal(SUPPORT_CHANNELS.control, text("epoch zero"));
        clock += session.SUPPORT_REKEY.ms;
        const after = await sender.seal(SUPPORT_CHANNELS.control, text("epoch one"));
        expect(decodeSupportFrame(after)).toMatchObject({ epoch: 1, counter: 0 });
        expect(sender.epoch).toBe(1);
        await expect(receiver.open(after)).resolves.toBeTruthy();
        // A frame from the previous epoch still in flight is accepted once.
        await expect(receiver.open(before)).resolves.toBeTruthy();
        // Two epochs ahead is refused rather than derived on a peer's say-so.
        const forged = new Uint8Array(after);
        forged[7] = 3;
        await expect(receiver.open(forged)).rejects.toBeInstanceOf(session.SupportFrameRejected);
    });

    it("refuses to encrypt a handshake frame", async () => {
        const { viewer } = await establish();
        await expect(viewer.seal(SUPPORT_CHANNELS.handshake, text("no"))).rejects.toThrow(
            RangeError
        );
    });
});

/** Pinned outputs of the first test; a change to the wire or the key schedule shows up here. */
const GOLDEN = {
    hello: "255442e2bc4b3b2534c8a42c3846b977a29c3b8e330fc6058034a228540009f1",
    reply: "db9d119f3f0aaa515742e5d08b87c95288701f63493a72d667676426226f7fa4",
    confirm: "035dc0e9df3f9c21555265d8f37ce0c4c2339974a8e0a550f4d406f64e0da77b26",
    fromHost:
        "01040300000000000000000000000000040c987ad6e8069eab6c64a945e7d2a0b111f03f32001d0e076a8531",
    fromViewer:
        "01030300000000000000000000000000bba81c9cee7bf76cb99c5d19fc7364befaadb62f6a9855558b61"
};
