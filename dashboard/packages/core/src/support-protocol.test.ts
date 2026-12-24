import { describe, expect, it } from "vitest";
import * as protocol from "./support-protocol";

const { SUPPORT_CHANNELS, SUPPORT_FLAGS } = protocol;

describe("support frame header", () => {
    it("writes the documented layout and reads it back", () => {
        const frame = protocol.encodeSupportFrame(
            {
                channel: SUPPORT_CHANNELS.video,
                flags: SUPPORT_FLAGS.first,
                epoch: 0x01020304,
                counter: 0x0a0b0c0d0e
            },
            Uint8Array.of(9, 8, 7)
        );
        expect(Buffer.from(frame).toString("hex")).toBe("01010100010203040000000a0b0c0d0e090807");
        const decoded = protocol.decodeSupportFrame(frame);
        expect(decoded).toMatchObject({
            channel: 1,
            flags: 1,
            epoch: 0x01020304,
            counter: 0x0a0b0c0d0e
        });
        expect([...decoded.payload]).toEqual([9, 8, 7]);
        expect(decoded.header.length).toBe(protocol.SUPPORT_HEADER_BYTES);
    });

    it("refuses what this version did not write", () => {
        const good = protocol.encodeSupportFrame(
            { channel: 4, flags: 3, epoch: 0, counter: 0 },
            new Uint8Array(4)
        );
        const variants: Array<[number, number]> = [
            [0, 2],
            [1, 99],
            [2, 0x80],
            [3, 1]
        ];
        for (const [offset, value] of variants) {
            const bad = new Uint8Array(good);
            bad[offset] = value;
            expect(() => protocol.decodeSupportFrame(bad)).toThrow(protocol.SupportFrameError);
        }
        expect(() => protocol.decodeSupportFrame(good.subarray(0, 15))).toThrow(
            protocol.SupportFrameError
        );
        const huge = new Uint8Array(good);
        huge.set([0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff], 8);
        expect(() => protocol.decodeSupportFrame(huge)).toThrow(/counter/);
        expect(() =>
            protocol.decodeSupportFrame(new Uint8Array(protocol.SUPPORT_FRAME_BYTES + 1))
        ).toThrow(/too large/);
    });

    it("refuses to write a value it cannot carry", () => {
        expect(() =>
            protocol.encodeSupportHeader({ channel: 42 as 1, flags: 0, epoch: 0, counter: 0 })
        ).toThrow();
        expect(() =>
            protocol.encodeSupportHeader({ channel: 1, flags: 4, epoch: 0, counter: 0 })
        ).toThrow();
        expect(() =>
            protocol.encodeSupportHeader({ channel: 1, flags: 0, epoch: -1, counter: 0 })
        ).toThrow();
        expect(() =>
            protocol.encodeSupportHeader({ channel: 1, flags: 0, epoch: 0, counter: 1.5 })
        ).toThrow();
        expect(() =>
            protocol.encodeSupportFrame(
                { channel: 1, flags: 0, epoch: 0, counter: 0 },
                new Uint8Array(protocol.SUPPORT_FRAME_BYTES)
            )
        ).toThrow(/too large/);
    });

    it("drops only the channels a newer frame replaces, and lists every channel by priority", () => {
        expect(protocol.SUPPORT_DROPPABLE_CHANNELS.has(SUPPORT_CHANNELS.video)).toBe(true);
        expect(protocol.SUPPORT_DROPPABLE_CHANNELS.has(SUPPORT_CHANNELS.input)).toBe(false);
        expect([...protocol.SUPPORT_CHANNEL_PRIORITY].sort()).toEqual(
            Object.keys(SUPPORT_CHANNELS).sort()
        );
        expect(protocol.SUPPORT_CHANNEL_PRIORITY.indexOf("input")).toBeLessThan(
            protocol.SUPPORT_CHANNEL_PRIORITY.indexOf("video")
        );
    });
});

describe("support code", () => {
    it("reads what was typed, forgiving spaces and dashes", () => {
        expect(protocol.parseSupportCode(" 123 456-789 ")).toEqual({
            rendezvous: "1234",
            secret: "56789"
        });
        expect(protocol.parseSupportCode("12345678")).toBeNull();
        expect(protocol.parseSupportCode("1234567890")).toBeNull();
        expect(protocol.parseSupportCode("12345678a")).toBeNull();
        expect(protocol.parseSupportCode("")).toBeNull();
    });

    it("formats it the way it is read aloud", () => {
        expect(protocol.formatSupportCode({ rendezvous: "1234", secret: "56789" })).toBe(
            "123 456 789"
        );
        expect(() => protocol.formatSupportCode({ rendezvous: "123", secret: "56789" })).toThrow();
    });

    it("draws uniform digits of the requested length", () => {
        const counts = new Array<number>(10).fill(0);
        for (let index = 0; index < 400; index++) {
            const secret = protocol.newSupportSecret();
            expect(secret).toMatch(/^\d{5}$/);
            for (const digit of secret) counts[Number(digit)]! += 1;
        }
        // 2000 digits: every one appears, none dominates.
        for (const count of counts) {
            expect(count).toBeGreaterThan(100);
            expect(count).toBeLessThan(320);
        }
    });
});

describe("support messages", () => {
    it("accepts the relay's control messages and refuses anything else", () => {
        const parse = (value: unknown) =>
            protocol.supportClientMessageSchema.safeParse(value).success;
        expect(parse({ type: "hello", v: 1, name: "Office PC", os: "windows" })).toBe(true);
        expect(parse({ type: "hello", v: 2 })).toBe(false);
        expect(parse({ type: "consent", decision: "allow", mode: "view" })).toBe(true);
        expect(parse({ type: "consent", decision: "maybe", mode: "view" })).toBe(false);
        expect(parse({ type: "signal", data: "YWJj" })).toBe(true);
        expect(parse({ type: "signal", data: "<script>" })).toBe(false);
        expect(parse({ type: "signal", data: "a".repeat(64 * 1024 + 1) })).toBe(false);
        expect(parse({ type: "bye", reason: "stopped" })).toBe(true);
        expect(parse({ type: "bye", reason: "whatever" })).toBe(false);
        expect(parse({ type: "data" })).toBe(false);
    });

    it("starts sessions with the picture only", () => {
        expect(protocol.SUPPORT_VIEW_ONLY).toEqual({
            view: true,
            control: false,
            clipboard: false,
            files: false,
            audio: false
        });
        const parse = (value: unknown) =>
            protocol.supportControlMessageSchema.safeParse(value).success;
        expect(parse({ type: "permissions", permissions: protocol.SUPPORT_VIEW_ONLY })).toBe(true);
        expect(parse({ type: "qos", rttMs: 40, lossPercent: 0.5, decodeMs: 3, queued: 1 })).toBe(
            true
        );
        expect(parse({ type: "qos", rttMs: -1, lossPercent: 0, decodeMs: 0, queued: 0 })).toBe(
            false
        );
        expect(
            parse({
                type: "displays",
                displays: [{ id: "1", name: "Main", width: 1920, height: 1080, primary: true }]
            })
        ).toBe(true);
    });
});
