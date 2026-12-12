/**
 * The inform packet UniFi access points and switches POST to their controller,
 * and the reply that goes back in the same frame. Pure apart from Node's crypto
 * and zlib.
 *
 * A 40-byte header, then the payload:
 *
 *   0  4  magic "TNBU"
 *   4  4  packet version (big endian; devices send 0)
 *   8  6  the device's MAC (must equal the payload's `mac`)
 *  14  2  flags: 0x01 encrypted, 0x02 zlib, 0x04 snappy, 0x08 AES-GCM
 *  16 16  IV, which is also the GCM nonce
 *  32  4  data version, always 1
 *  36  4  payload length (for GCM, including the 16-byte tag)
 *
 * The key is the device's 32-hex-digit authkey decoded to 16 bytes, with no
 * derivation; before adoption it is MD5("ubnt"). CBC is AES-128-CBC with PKCS#7
 * padding. GCM is AES-128-GCM with the whole header, length filled in, as the
 * additional data and the tag appended. A pending device sends 0x03 (CBC +
 * zlib), an adopted one 0x0b (GCM + zlib). Every check that does not need the
 * key runs before any decryption is tried, and nothing unencrypted is accepted.
 *
 * Sources: the public protocol write-ups of community reimplementations of the
 * device side (header table, flag values, GCM additional data, default key).
 */

import { inflateSync } from "node:zlib";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

export const MAGIC = "TNBU";
export const HEADER_BYTES = 40;
/** Far above any real inform (a few KB to tens of KB), far below what would hurt. */
export const MAX_PACKET_BYTES = 512 * 1024;
/** What a payload may inflate to: a cap, so a small packet cannot fill memory. */
export const MAX_INFLATED_BYTES = 4 * 1024 * 1024;
const TAG_BYTES = 16;

export const FLAG = { encrypted: 0x01, zlib: 0x02, snappy: 0x04, gcm: 0x08 } as const;

/** MD5 of "ubnt": what every device that has not been adopted encrypts with. */
export const DEFAULT_KEY_HEX = createHash("md5").update("ubnt").digest("hex");

export type PacketRefusal =
    "short" | "long" | "magic" | "dataVersion" | "length" | "plain" | "snappy" | "flags";

export class PacketError extends Error {
    constructor(readonly code: PacketRefusal | "decrypt" | "inflate" | "json") {
        super(code);
        this.name = "PacketError";
    }
}

export interface InformHeader {
    readonly packetVersion: number;
    /** Lower case, colon separated. */
    readonly mac: string;
    readonly flags: number;
    readonly iv: Buffer;
    readonly dataVersion: number;
    readonly length: number;
}

const KEY = /^[0-9a-f]{32}$/;

export function keyBytes(hex: string): Buffer {
    if (!KEY.test(hex)) throw new Error("bad key");
    return Buffer.from(hex, "hex");
}

/** A fresh authkey: 16 random bytes as 32 hex digits. */
export function newAuthKey(): string {
    return randomBytes(16).toString("hex");
}

function macOf(bytes: Buffer): string {
    return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join(":");
}

/** Everything that can be checked without a key. Throws `PacketError`. */
export function readHeader(packet: Buffer): InformHeader {
    if (packet.length < HEADER_BYTES) throw new PacketError("short");
    if (packet.length > MAX_PACKET_BYTES) throw new PacketError("long");
    if (packet.subarray(0, 4).toString("latin1") !== MAGIC) throw new PacketError("magic");
    const header: InformHeader = {
        packetVersion: packet.readUInt32BE(4),
        mac: macOf(packet.subarray(8, 14)),
        flags: packet.readUInt16BE(14),
        iv: Buffer.from(packet.subarray(16, 32)),
        dataVersion: packet.readUInt32BE(32),
        length: packet.readUInt32BE(36)
    };
    if (header.dataVersion !== 1) throw new PacketError("dataVersion");
    if (header.length !== packet.length - HEADER_BYTES) throw new PacketError("length");
    if ((header.flags & FLAG.encrypted) === 0) throw new PacketError("plain");
    if (header.flags & FLAG.snappy) throw new PacketError("snappy");
    if (header.flags & ~(FLAG.encrypted | FLAG.zlib | FLAG.gcm)) throw new PacketError("flags");
    const gcm = (header.flags & FLAG.gcm) !== 0;
    if (gcm ? header.length <= TAG_BYTES : header.length === 0 || header.length % 16 !== 0)
        throw new PacketError("length");
    return header;
}

/** The payload's plaintext, inflated when the flags say so. Throws `PacketError`. */
export function openPayload(packet: Buffer, header: InformHeader, keyHex: string): Buffer {
    const key = keyBytes(keyHex);
    const body = packet.subarray(HEADER_BYTES);
    let plain: Buffer;
    try {
        if (header.flags & FLAG.gcm) {
            const decipher = createDecipheriv("aes-128-gcm", key, header.iv, {
                authTagLength: TAG_BYTES
            });
            decipher.setAAD(packet.subarray(0, HEADER_BYTES));
            decipher.setAuthTag(body.subarray(body.length - TAG_BYTES));
            plain = Buffer.concat([
                decipher.update(body.subarray(0, body.length - TAG_BYTES)),
                decipher.final()
            ]);
        } else {
            const decipher = createDecipheriv("aes-128-cbc", key, header.iv);
            plain = Buffer.concat([decipher.update(body), decipher.final()]);
        }
    } catch {
        throw new PacketError("decrypt");
    }
    if ((header.flags & FLAG.zlib) === 0) return plain;
    try {
        return inflateSync(plain, { maxOutputLength: MAX_INFLATED_BYTES });
    } catch {
        throw new PacketError("inflate");
    }
}

/** The payload as JSON, not yet validated: the caller runs it through a schema. */
export function openJson(packet: Buffer, header: InformHeader, keyHex: string): unknown {
    const text = openPayload(packet, header, keyHex).toString("utf8");
    try {
        return JSON.parse(text);
    } catch {
        throw new PacketError("json");
    }
}

export interface SealOptions {
    readonly mac: string;
    readonly keyHex: string;
    readonly gcm: boolean;
    /** Swapped in tests for a fixed vector; random otherwise. */
    readonly iv?: Buffer;
    /** The payload is already zlib-deflated. Replies go uncompressed, as controllers send them. */
    readonly deflated?: boolean;
}

function macBytes(mac: string): Buffer {
    if (!/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(mac)) throw new Error("bad mac");
    return Buffer.from(mac.replace(/:/g, ""), "hex");
}

/** A packet carrying `payload`, encrypted for `keyHex`. */
export function sealPacket(payload: Buffer, options: SealOptions): Buffer {
    const key = keyBytes(options.keyHex);
    const iv = options.iv ?? randomBytes(16);
    if (iv.length !== 16) throw new Error("bad iv");
    const flags =
        FLAG.encrypted | (options.gcm ? FLAG.gcm : 0) | (options.deflated ? FLAG.zlib : 0);
    const header = Buffer.alloc(HEADER_BYTES);
    header.write(MAGIC, 0, "latin1");
    header.writeUInt32BE(0, 4);
    macBytes(options.mac).copy(header, 8);
    header.writeUInt16BE(flags, 14);
    iv.copy(header, 16);
    header.writeUInt32BE(1, 32);
    let body: Buffer;
    if (options.gcm) {
        header.writeUInt32BE(payload.length + TAG_BYTES, 36);
        const cipher = createCipheriv("aes-128-gcm", key, iv, { authTagLength: TAG_BYTES });
        cipher.setAAD(header);
        body = Buffer.concat([cipher.update(payload), cipher.final(), cipher.getAuthTag()]);
    } else {
        const cipher = createCipheriv("aes-128-cbc", key, iv);
        body = Buffer.concat([cipher.update(payload), cipher.final()]);
        header.writeUInt32BE(body.length, 36);
    }
    return Buffer.concat([header, body]);
}

/** A reply: JSON, uncompressed, in the cipher the device last used. */
export function sealJson(value: object, options: SealOptions): Buffer {
    return sealPacket(Buffer.from(JSON.stringify(value), "utf8"), options);
}
