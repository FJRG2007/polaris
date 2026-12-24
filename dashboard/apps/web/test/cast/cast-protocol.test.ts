/** Google Cast framing and payloads, the protobuf helpers under them, and the edge route. */

import { describe, expect, it } from "vitest";
import { decode, delimited, enc, firstString, firstUint, splitDelimited } from "@/lib/cast/protobuf";
import {
    encodeCastMessage,
    loadPayload,
    NS_MEDIA,
    parseEurekaInfo,
    parseMediaStatus,
    parseReceiverStatus,
    readCastMessages
} from "@/lib/cast/cast-protocol";
import { renderCastRoute } from "@/lib/cast/cast-edge";

describe("protobuf", () => {
    it("round-trips varints, strings and nested messages", () => {
        const body = [...enc.uint(1, 300), ...enc.string(2, "héllo"), ...enc.message(3, enc.bool(1, true))];
        const fields = decode(Uint8Array.from(body));
        expect(firstUint(fields, 1)).toBe(300);
        expect(firstString(fields, 2)).toBe("héllo");
        expect(decode(fields.find((f) => f.no === 3)!.value as Uint8Array)[0]).toMatchObject({ no: 1, value: 1 });
    });

    it("keeps a partial delimited message for later", () => {
        const whole = delimited(enc.uint(1, 5));
        const { messages, rest } = splitDelimited(Uint8Array.from([...whole, ...whole.subarray(0, 1)]));
        expect(messages).toHaveLength(1);
        expect(rest).toHaveLength(1);
    });

    it("stops at a truncated field instead of reading past the end", () => {
        expect(decode(Uint8Array.from([0x12, 0x09, 0x61]))).toEqual([]);
    });
});

describe("cast framing", () => {
    const message = { source: "sender-polaris", destination: "receiver-0", namespace: NS_MEDIA, payload: { type: "PLAY", requestId: 4 } };

    it("encodes behind a big-endian length and reads back", () => {
        const wire = encodeCastMessage(message);
        expect(wire.readUInt32BE(0)).toBe(wire.length - 4);
        expect(readCastMessages(wire).messages).toEqual([message]);
    });

    it("waits for the rest of a split message and reads two in one chunk", () => {
        const wire = Buffer.concat([encodeCastMessage(message), encodeCastMessage(message)]);
        const first = readCastMessages(wire.subarray(0, wire.length - 3));
        expect(first.messages).toHaveLength(1);
        const second = readCastMessages(Buffer.concat([first.rest, wire.subarray(wire.length - 3)]));
        expect(second.messages).toHaveLength(1);
        expect(second.rest).toHaveLength(0);
    });

    it("refuses an absurd length", () => {
        const bad = Buffer.alloc(8);
        bad.writeUInt32BE(5_000_000);
        expect(() => readCastMessages(bad)).toThrow();
    });
});

describe("cast payloads", () => {
    it("reads a media status", () => {
        const status = parseMediaStatus({
            type: "MEDIA_STATUS",
            status: [{ mediaSessionId: 7, playerState: "PAUSED", currentTime: 12.5, media: { duration: 90 } }]
        });
        expect(status).toEqual({ mediaSessionId: 7, playerState: "PAUSED", position: 12.5, duration: 90, idleReason: null });
        expect(parseMediaStatus({ type: "MEDIA_STATUS", status: [] })).toBeNull();
    });

    it("reads the receiver's volume and running app", () => {
        const status = parseReceiverStatus({
            type: "RECEIVER_STATUS",
            status: { volume: { level: 0.42, muted: true }, applications: [{ appId: "CC1AD845", sessionId: "s", transportId: "t", displayName: "Default Media Receiver" }] }
        });
        expect(status).toMatchObject({ volume: 42, muted: true, app: { transportId: "t", sessionId: "s" } });
        expect(parseReceiverStatus({ type: "RECEIVER_STATUS", status: {} })?.app).toBeNull();
    });

    it("marks a camera as live and a file as buffered", () => {
        const base = { url: "http://x/y", mime: "video/mp4", title: "t" };
        expect(loadPayload({ ...base, live: true }, 1)).toMatchObject({ media: { streamType: "LIVE" } });
        expect(loadPayload({ ...base, live: false }, 1)).toMatchObject({ media: { streamType: "BUFFERED", contentId: "http://x/y" } });
    });

    it("names a device from its setup page and refuses anything else", () => {
        expect(parseEurekaInfo('{"name":"Living room","model_name":"Chromecast","manufacturer":"Google Inc."}')).toEqual({
            name: "Living room",
            model: "Chromecast",
            manufacturer: "Google Inc."
        });
        expect(parseEurekaInfo("<html>")).toBeNull();
        expect(parseEurekaInfo("{}")).toBeNull();
    });
});

describe("cast edge route", () => {
    const yaml = renderCastRoute("http://web:3000");

    it("is a plain-HTTP path router with an explicit priority, LAN only, read only", () => {
        expect(yaml).toContain("PathPrefix(`/cast/`)");
        expect(yaml).toContain("entryPoints: [web]");
        expect(yaml).toContain("priority: 100");
        expect(yaml).toContain('"192.168.0.0/16"');
        expect(yaml).not.toContain("Method(`POST`)");
        expect(yaml).toContain('replacement: "/api/cast/media/$1"');
    });

    it("refuses an origin that could end the file", () => {
        expect(() => renderCastRoute('http://x"\n  evil: 1')).toThrow();
    });
});
