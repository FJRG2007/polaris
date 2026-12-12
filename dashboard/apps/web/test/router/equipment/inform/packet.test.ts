/**
 * The inform frame, checked against the layout the public protocol write-ups
 * give: the packets here are built by hand from that table with Node's own
 * ciphers, not with the code under test, and then read back by it.
 */

import { deflateSync } from "node:zlib";
import { createCipheriv } from "node:crypto";
import { describe, expect, it } from "vitest";
import * as packet from "@/lib/router/equipment/inform/packet";
import { managementConfig } from "@/lib/router/equipment/inform/messages";

const MAC = "f0:9f:c2:00:00:01";
const IV = Buffer.from("00112233445566778899aabbccddeeff", "hex");
const KEY = "0123456789abcdef0123456789abcdef";

/** Offsets straight from the documented table. */
function handHeader(flags: number, length: number): Buffer {
    const header = Buffer.alloc(40);
    header.write("TNBU", 0, "latin1");
    header.writeUInt32BE(0, 4);
    Buffer.from(MAC.replace(/:/g, ""), "hex").copy(header, 8);
    header.writeUInt16BE(flags, 14);
    IV.copy(header, 16);
    header.writeUInt32BE(1, 32);
    header.writeUInt32BE(length, 36);
    return header;
}

function handCbc(json: object, key: string): Buffer {
    const cipher = createCipheriv("aes-128-cbc", Buffer.from(key, "hex"), IV);
    const body = Buffer.concat([cipher.update(deflateSync(JSON.stringify(json))), cipher.final()]);
    return Buffer.concat([handHeader(0x03, body.length), body]);
}

function handGcm(json: object, key: string): Buffer {
    const plain = deflateSync(JSON.stringify(json));
    const header = handHeader(0x0b, plain.length + 16);
    const cipher = createCipheriv("aes-128-gcm", Buffer.from(key, "hex"), IV, {
        authTagLength: 16
    });
    cipher.setAAD(header);
    const body = Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
    return Buffer.concat([header, body]);
}

describe("inform packet", () => {
    it("uses MD5 of ubnt as the factory key", () => {
        expect(packet.DEFAULT_KEY_HEX).toBe("ba86f2bbe107c7c57eb5f2690775c712");
    });

    it("reads a pending device's CBC + zlib inform (flags 0x03)", () => {
        const frame = handCbc({ mac: MAC, default: true }, packet.DEFAULT_KEY_HEX);
        const header = packet.readHeader(frame);
        expect(header).toMatchObject({ mac: MAC, flags: 0x03, dataVersion: 1, packetVersion: 0 });
        expect(header.iv.equals(IV)).toBe(true);
        expect(packet.openJson(frame, header, packet.DEFAULT_KEY_HEX)).toEqual({
            mac: MAC,
            default: true
        });
    });

    it("reads an adopted device's GCM + zlib inform (flags 0x0b), header as additional data", () => {
        const frame = handGcm({ mac: MAC, cfgversion: "abc" }, KEY);
        const header = packet.readHeader(frame);
        expect(header.flags).toBe(0x0b);
        expect(packet.openJson(frame, header, KEY)).toEqual({ mac: MAC, cfgversion: "abc" });
        // The header is authenticated: a changed packet-version byte fails the tag.
        const tampered = Buffer.from(frame);
        tampered[7] = 1;
        expect(() => packet.openJson(tampered, packet.readHeader(tampered), KEY)).toThrow(
            "decrypt"
        );
    });

    it("fails to open under the wrong key", () => {
        const frame = handGcm({ mac: MAC }, KEY);
        expect(() =>
            packet.openJson(frame, packet.readHeader(frame), packet.DEFAULT_KEY_HEX)
        ).toThrow("decrypt");
    });

    it("refuses what can be refused without a key", () => {
        const good = handCbc({ mac: MAC }, KEY);
        const at = (offset: number, write: (b: Buffer) => void) => {
            const copy = Buffer.from(good);
            write(copy);
            return copy;
        };
        expect(() => packet.readHeader(good.subarray(0, 39))).toThrow("short");
        expect(() => packet.readHeader(at(0, (b) => b.write("XXXX", 0, "latin1")))).toThrow(
            "magic"
        );
        expect(() => packet.readHeader(at(32, (b) => b.writeUInt32BE(2, 32)))).toThrow(
            "dataVersion"
        );
        expect(() => packet.readHeader(at(36, (b) => b.writeUInt32BE(1, 36)))).toThrow("length");
        expect(() => packet.readHeader(at(14, (b) => b.writeUInt16BE(0x02, 14)))).toThrow("plain");
        expect(() => packet.readHeader(at(14, (b) => b.writeUInt16BE(0x05, 14)))).toThrow("snappy");
        expect(() => packet.readHeader(at(14, (b) => b.writeUInt16BE(0x41, 14)))).toThrow("flags");
        expect(() => packet.readHeader(Buffer.alloc(packet.MAX_PACKET_BYTES + 1))).toThrow("long");
    });

    it("caps what a payload may inflate to", () => {
        const bomb = deflateSync(Buffer.alloc(packet.MAX_INFLATED_BYTES + 1024));
        const cipher = createCipheriv("aes-128-cbc", Buffer.from(KEY, "hex"), IV);
        const body = Buffer.concat([cipher.update(bomb), cipher.final()]);
        const frame = Buffer.concat([handHeader(0x03, body.length), body]);
        expect(() => packet.openPayload(frame, packet.readHeader(frame), KEY)).toThrow("inflate");
    });

    it("seals replies uncompressed in either cipher, readable by the same layout", () => {
        for (const gcm of [false, true]) {
            const frame = packet.sealJson(
                { _type: "noop", interval: 10 },
                { mac: MAC, keyHex: KEY, gcm, iv: IV }
            );
            const header = packet.readHeader(frame);
            expect(header.flags).toBe(gcm ? 0x09 : 0x01);
            expect(frame.subarray(0, 40).equals(handHeader(header.flags, frame.length - 40))).toBe(
                true
            );
            expect(packet.openJson(frame, header, KEY)).toEqual({ _type: "noop", interval: 10 });
        }
    });
});

describe("management section", () => {
    it("is flat key=value lines, every value checked", () => {
        const text = managementConfig({
            authKey: KEY,
            cfgVersion: "0123456789abcdef",
            informUrl: "http://192.168.88.10:80/inform"
        });
        expect(text.split("\n")).toEqual([
            "cfgversion=0123456789abcdef",
            `authkey=${KEY}`,
            "use_aes_gcm=true",
            "inform_url=http://192.168.88.10:80/inform",
            "led_enabled=true",
            ""
        ]);
        expect(() =>
            managementConfig({
                authKey: KEY,
                cfgVersion: "0123456789abcdef",
                informUrl: "http://1.2.3.4/inform\nx=1"
            })
        ).toThrow();
    });
});
