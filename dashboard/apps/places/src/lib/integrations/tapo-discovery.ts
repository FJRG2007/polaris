/**
 * TP-Link's LAN discovery (TDP v2, UDP 20004), for Tapo cameras.
 *
 * A battery camera answers this while it is asleep, without waking: one datagram
 * out, plain JSON back with its MAC and whether it is sleeping. No login and no
 * cloud. A TCP connection to its control port is what wakes it, so this is the
 * only question that costs it nothing.
 *
 * Packet layout and behavior as measured in JurajNyiri/HomeAssistant-Tapo-Control
 * issue #1503 (C460), with a comment there confirming the replies on C425.
 *
 * Server-only.
 */

import { z } from "zod";
import { crc32 } from "node:zlib";
import { isIPv4 } from "node:net";
import { createSocket } from "node:dgram";
import { generateKeyPairSync, randomBytes } from "node:crypto";

export const TDP_PORT = 20004;

const HEADER_BYTES = 16;
/** Stands where the checksum goes while the checksum is computed. */
const CHECKSUM_SEED = 0x5a6b7c8d;

const replySchema = z.object({
    result: z.object({
        mac: z.string().max(40),
        device_model: z.string().max(40).optional(),
        sleep: z.boolean().optional()
    })
});

export interface TapoBeacon {
    readonly mac: string;
    readonly model: string | null;
    /** Null when it does not say: a camera that never sleeps has no such field. */
    readonly asleep: boolean | null;
}

/** The checksum of a whole packet, whatever its checksum field holds now. */
export function checksum(packet: Buffer): number {
    const copy = Buffer.from(packet);
    copy.writeUInt32BE(CHECKSUM_SEED, 12);
    return crc32(copy) >>> 0;
}

/** One probe. `rsaKey` is any valid public key: the camera replies in clear. */
export function buildProbe(sequence: number, rsaKey: string): Buffer {
    const payload = Buffer.from(JSON.stringify({ params: { rsa_key: rsaKey } }));
    const header = Buffer.alloc(HEADER_BYTES);
    header.writeUInt8(2, 0); // version
    header.writeUInt16BE(1, 2); // opcode: probe
    header.writeUInt16BE(payload.length, 4);
    header.writeUInt8(0x11, 6); // flags
    header.writeUInt32BE(sequence >>> 0, 8);
    const packet = Buffer.concat([header, payload]);
    packet.writeUInt32BE(checksum(packet), 12);
    return packet;
}

/** The reply to the probe with this sequence number, or null for anything else. */
export function parseReply(packet: Buffer, sequence: number): TapoBeacon | null {
    if (packet.length <= HEADER_BYTES) return null;
    if (packet.readUInt32BE(8) !== sequence >>> 0) return null;
    if (packet.readUInt32BE(12) !== checksum(packet)) return null;
    let body: unknown;
    try {
        body = JSON.parse(packet.subarray(HEADER_BYTES).toString("utf8"));
    } catch {
        return null;
    }
    const parsed = replySchema.safeParse(body);
    if (!parsed.success) return null;
    const { mac, device_model, sleep } = parsed.data.result;
    return { mac, model: device_model ?? null, asleep: sleep ?? null };
}

let key: string | null = null;

function probeKey(): string {
    key ??= generateKeyPairSync("rsa", {
        modulusLength: 2048,
        publicKeyEncoding: { type: "spki", format: "pem" },
        privateKeyEncoding: { type: "pkcs8", format: "pem" }
    }).publicKey;
    return key;
}

/**
 * Ask one address what is there, or null when nothing answered in time.
 *
 * Sent three times: a single datagram to a camera on battery is now and then
 * lost. Never rejects.
 */
export function probeTapo(
    address: string,
    timeoutMs = 1500,
    port = TDP_PORT
): Promise<TapoBeacon | null> {
    return new Promise((resolve) => {
        const sequence = randomBytes(4).readUInt32BE(0);
        const packet = buildProbe(sequence, probeKey());
        const socket = createSocket("udp4");
        const send = () => socket.send(packet, port, address, () => undefined);
        const timers: NodeJS.Timeout[] = [];
        let settled = false;
        const done = (beacon: TapoBeacon | null) => {
            if (settled) return;
            settled = true;
            for (const timer of timers) clearTimeout(timer);
            socket.close();
            resolve(beacon);
        };
        socket.on("error", () => done(null));
        socket.on("message", (message, from) => {
            // Only the address that was asked may answer for it. A name cannot
            // be compared, so there the sequence number is what vouches.
            if (isIPv4(address) && from.address !== address) return;
            const beacon = parseReply(message, sequence);
            if (beacon) done(beacon);
        });
        timers.push(setTimeout(() => done(null), timeoutMs));
        send();
        for (const share of [0.2, 0.4]) timers.push(setTimeout(send, timeoutMs * share));
    });
}
