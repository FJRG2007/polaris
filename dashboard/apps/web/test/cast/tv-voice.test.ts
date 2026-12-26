/**
 * Talking to a Google TV through the phone: the audio brought down to what the
 * TV takes, cut into payloads it accepts, and the voice messages of the remote
 * protocol (androidtvremote2's remotemessage.proto, fields 30-32).
 */

import { describe, expect, it } from "vitest";
import * as kinds from "@polaris-app/places/src/lib/device-kinds";
import { decode, enc, firstBytes, firstUint } from "@/lib/cast/protobuf";
import { downsample, toBase64, toPcm16 } from "@polaris-app/places/src/screens/devices/tv-voice";
import {
    readRemoteEvent,
    remoteMessage,
    VOICE_CHUNK_MAX,
    VOICE_CHUNK_MIN,
    voicePieces
} from "@/lib/cast/android-tv";

/** A message without its length prefix. */
function body(message: Buffer): Uint8Array {
    let at = 0;
    while (message[at]! & 0x80) at++;
    return message.subarray(at + 1);
}

describe("the audio a TV takes", () => {
    it("averages 48 kHz down to 8 kHz", () => {
        const input = new Float32Array(48).map((_, i) => (i < 6 ? 0.5 : 0));
        const out = downsample(input, 48_000, 8000);
        expect(out).toHaveLength(8);
        expect(out[0]).toBeCloseTo(0.5);
        expect(out[1]).toBe(0);
    });

    it("writes 16-bit little-endian PCM, clipped", () => {
        const bytes = toPcm16(Float32Array.from([0, 1, -1, 2]));
        const view = new DataView(bytes.buffer);
        expect([0, 2, 4, 6].map((at) => view.getInt16(at, true))).toEqual([
            0, 32767, -32767, 32767
        ]);
    });

    it("is sent as base64 the command accepts", () => {
        const audio = toBase64(new Uint8Array(kinds.TV_AUDIO_BYTES_MAX).fill(7));
        expect(kinds.tvCommandSchema.safeParse({ action: "press", audio }).success).toBe(true);
        const over = toBase64(new Uint8Array(kinds.TV_AUDIO_BYTES_MAX + 3));
        expect(kinds.tvCommandSchema.safeParse({ action: "press", audio: over }).success).toBe(
            false
        );
        expect(
            kinds.tvCommandSchema.safeParse({ action: "press", audio: "not base64!" }).success
        ).toBe(false);
    });
});

describe("voice payloads", () => {
    it("cuts at the most a TV takes and pads the last to the least", () => {
        const pieces = voicePieces(new Uint8Array(VOICE_CHUNK_MAX + 10).fill(1));
        expect(pieces.map((piece) => piece.length)).toEqual([VOICE_CHUNK_MAX, VOICE_CHUNK_MIN]);
        expect(pieces[1]![9]).toBe(1);
        expect(pieces[1]![10]).toBe(0);
    });

    it("builds begin, payload and end for the session", () => {
        const begin = decode(body(remoteMessage.voiceBegin(42)));
        expect(firstUint(decode(firstBytes(begin, 30)!), 1)).toBe(42);
        const payload = decode(firstBytes(decode(body(remoteMessage.voicePayload(42, Uint8Array.from([1, 2])))), 31)!);
        expect(firstUint(payload, 1)).toBe(42);
        expect([...firstBytes(payload, 2)!]).toEqual([1, 2]);
        const end = decode(body(remoteMessage.voiceEnd(42)));
        expect(firstUint(decode(firstBytes(end, 32)!), 1)).toBe(42);
    });

    it("reads the session a TV opens after a search key", () => {
        const message = Uint8Array.from(enc.message(30, [...enc.uint(1, 7), ...enc.string(2, "com.google.android.katniss")]));
        expect(readRemoteEvent(message)).toEqual({ type: "voice", session: 7 });
    });
});

describe("what a TV's remote offers", () => {
    const reading = {
        on: true,
        volume: null,
        muted: null,
        apps: [],
        app: null,
        playing: null,
        keys: Array.from({ length: 120 }, () => "up")
    };

    it("keeps typing and talking ahead of a long key list", () => {
        const remote = kinds.tvRemoteOf(kinds.tvProfile({ ...reading, text: true, voice: true }));
        expect(remote.text).toBe(true);
        expect(remote.voice).toBe(true);
    });

    it("refuses talking to a TV that did not say it listens", () => {
        const view = kinds.tvProfile({ ...reading, keys: ["up"], text: true });
        expect(kinds.tvCommandIssue(view, { action: "press", voice: "start" })).not.toBeNull();
        const listens = kinds.tvProfile({ ...reading, keys: ["up"], voice: true });
        expect(kinds.tvCommandIssue(listens, { action: "press", voice: "start" })).toBeNull();
    });
});
