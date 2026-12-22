/**
 * Waking a battery Tapo over the LAN: the discovery packet, and the order of the
 * wake - open the control port, hold it, wait with backoff for the video port,
 * give up when the window closes. No camera is involved.
 */

import { createSocket } from "node:dgram";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WAKE_WINDOW_MS } from "@polaris-app/places/src/lib/camera-wake";
import {
    buildProbe,
    checksum,
    parseReply,
    probeTapo
} from "@polaris-app/places/src/lib/integrations/tapo-discovery";
import {
    WAKE_HOLD_MS,
    sleepsOnLan,
    wakeOnLan,
    type WakePorts
} from "@polaris-app/places/src/lib/camera-lan-wake";

const BEACON = { mac: "B8-FB-B3-00-00-01", model: "C410", asleep: true };

/** A reply as a camera sends it: the probe's header with another payload. */
function reply(sequence: number, result: unknown): Buffer {
    const payload = Buffer.from(JSON.stringify({ result, error_code: 0 }));
    const header = Buffer.from(buildProbe(sequence, "key").subarray(0, 16));
    header.writeUInt16BE(payload.length, 4);
    const packet = Buffer.concat([header, payload]);
    packet.writeUInt32BE(checksum(packet), 12);
    return packet;
}

/** Ports whose clock only moves when the wake pauses. */
function fakePorts(streamsAfter: number) {
    let now = 0;
    const pauses: number[] = [];
    const close = vi.fn();
    const knock = vi.fn(async () => ({ close }));
    const ports: WakePorts = {
        probe: async () => BEACON,
        knock,
        streaming: async () => now >= streamsAfter,
        now: () => now,
        pause: async (ms) => {
            pauses.push(ms);
            now += ms;
        }
    };
    return { ports, pauses, knock, close, elapsed: () => now };
}

afterEach(() => vi.useRealTimers());

describe("TP-Link discovery", () => {
    it("builds a probe whose length and checksum match its payload", () => {
        const packet = buildProbe(7, "key");
        expect(packet.readUInt8(0)).toBe(2);
        expect(packet.readUInt16BE(4)).toBe(packet.length - 16);
        expect(packet.readUInt32BE(12)).toBe(checksum(packet));
    });

    it("reads the MAC and the sleep state of a reply", () => {
        const packet = reply(7, { mac: BEACON.mac, device_model: "C410", sleep: true });
        expect(parseReply(packet, 7)).toEqual(BEACON);
    });

    it("refuses another probe's reply, a damaged one and a shapeless one", () => {
        const good = reply(7, { mac: BEACON.mac });
        expect(parseReply(good, 8)).toBeNull();
        const damaged = Buffer.from(good);
        damaged[damaged.length - 2] = 0;
        expect(parseReply(damaged, 7)).toBeNull();
        expect(parseReply(reply(7, { model: "C410" }), 7)).toBeNull();
        expect(parseReply(Buffer.alloc(4), 7)).toBeNull();
    });

    it("asks a camera over UDP and answers null when nothing does", async () => {
        const camera = createSocket("udp4");
        camera.on("message", (probe, from) => {
            const answer = reply(probe.readUInt32BE(8), { mac: BEACON.mac, sleep: false });
            camera.send(answer, from.port, from.address);
        });
        await new Promise<void>((done) => camera.bind(0, "127.0.0.1", done));
        const { port } = camera.address();
        await expect(probeTapo("127.0.0.1", 2000, port)).resolves.toMatchObject({
            mac: BEACON.mac,
            asleep: false
        });
        camera.removeAllListeners("message");
        await expect(probeTapo("127.0.0.1", 100, port)).resolves.toBeNull();
        camera.close();
    });
});

describe("waking a camera", () => {
    it("is only for the Tapo cameras that sleep", () => {
        expect(sleepsOnLan({ vendor: "tapo-battery", power: "battery-solar" })).toBe(true);
        expect(sleepsOnLan({ vendor: "tapo-cloud", power: "battery" })).toBe(true);
        expect(sleepsOnLan({ vendor: "tapo-cloud", power: "mains" })).toBe(false);
        expect(sleepsOnLan({ vendor: "reolink", power: "battery" })).toBe(false);
    });

    it("holds the control port and backs off until the video port answers", async () => {
        vi.useFakeTimers();
        const fake = fakePorts(1500);
        const woken = await wakeOnLan("10.0.0.1", fake.ports);
        expect(woken).toEqual({ awake: true, beacon: BEACON });
        expect(fake.pauses).toEqual([500, 1000]);
        expect(fake.knock).toHaveBeenCalledTimes(1);
        expect(fake.close).not.toHaveBeenCalled();
        vi.advanceTimersByTime(WAKE_HOLD_MS);
        expect(fake.close).toHaveBeenCalledTimes(1);
    });

    it("gives up inside the window on a camera that never answers", async () => {
        const fake = fakePorts(Number.POSITIVE_INFINITY);
        const woken = await wakeOnLan("10.0.0.2", {
            ...fake.ports,
            probe: async () => null,
            knock: async () => null
        });
        expect(woken).toEqual({ awake: false, beacon: null });
        expect(fake.elapsed()).toBeLessThan(WAKE_WINDOW_MS);
        expect(Math.max(...fake.pauses)).toBeLessThanOrEqual(4000);
    });

    it("cuts an attempt that would run past the window", async () => {
        vi.useFakeTimers();
        const fake = fakePorts(Number.POSITIVE_INFINITY);
        const woken = wakeOnLan("10.0.0.4", {
            ...fake.ports,
            now: Date.now,
            knock: () => new Promise(() => undefined)
        });
        await vi.advanceTimersByTimeAsync(WAKE_WINDOW_MS);
        await expect(woken).resolves.toMatchObject({ awake: false });
    });

    it("wakes once for viewers opening it together", async () => {
        const fake = fakePorts(0);
        await Promise.all([
            wakeOnLan("10.0.0.3", fake.ports),
            wakeOnLan("10.0.0.3", fake.ports)
        ]);
        expect(fake.knock).toHaveBeenCalledTimes(1);
    });
});
