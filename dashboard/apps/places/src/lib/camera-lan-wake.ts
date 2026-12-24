/**
 * Waking a battery Tapo camera over the LAN, without a hub and without the
 * maker's cloud.
 *
 * The camera sleeps with only its radio up. A TCP connection to its control port
 * wakes it, it stays awake while that connection is open (about 17 s when idle),
 * and an open video stream keeps it awake from then on. So the control port is
 * opened and held, the video port is waited for, and the relay dials it.
 *
 * Only for a camera somebody is opening: every wake costs charge, so nothing
 * that runs on a timer calls this.
 *
 * Server-only.
 */

import { Socket } from "node:net";
import { portOpen } from "./discovery";
import { WAKE_WINDOW_MS } from "./camera-wake";
import { drawsFromBattery } from "./camera-models";
import { probeTapo, type TapoBeacon } from "./integrations/tapo-discovery";
import { cameraVendor, TAPO_CONTROL_PORT, TAPO_NATIVE_PORT } from "./vendors";

/** How long the control connection is held once the wait is over: long enough
 *  for the relay to open the video, which holds it awake from then on. */
export const WAKE_HOLD_MS = 17_000;
/** The first gap between two looks at the video port; it doubles up to the cap. */
export const WAKE_POLL_MS = 500;
export const WAKE_POLL_CAP_MS = 4_000;
const KNOCK_TIMEOUT_MS = 3_000;
const LOOK_TIMEOUT_MS = 1_000;

/** Whether this is a camera that has to be woken before it can be watched. */
export function sleepsOnLan(camera: { vendor: string; power: string }): boolean {
    const vendor = cameraVendor(camera.vendor);
    return (
        vendor.nativeScheme === "tapo" &&
        (vendor.battery === true || drawsFromBattery(camera.power))
    );
}

/** A held connection; `close` lets the camera go. */
export interface Knock {
    close(): void;
}

/** What a wake touches, so the flow is testable without a camera. */
export interface WakePorts {
    probe(address: string): Promise<TapoBeacon | null>;
    /** Open the control port and keep it open; null when it did not connect. */
    knock(address: string): Promise<Knock | null>;
    /** Whether the video port accepts a connection. */
    streaming(address: string): Promise<boolean>;
    now(): number;
    pause(ms: number): Promise<void>;
}

function knock(address: string): Promise<Knock | null> {
    return new Promise((resolve) => {
        const socket = new Socket();
        const failed = () => {
            socket.destroy();
            resolve(null);
        };
        socket.setTimeout(KNOCK_TIMEOUT_MS);
        socket.once("timeout", failed);
        socket.once("error", failed);
        socket.connect(TAPO_CONTROL_PORT, address, () => {
            socket.setTimeout(0);
            socket.off("error", failed);
            // The camera closing it first is nothing to report.
            socket.on("error", () => socket.destroy());
            socket.unref();
            resolve({ close: () => socket.destroy() });
        });
    });
}

const LAN: WakePorts = {
    probe: (address) => probeTapo(address),
    knock,
    streaming: (address) => portOpen(address, TAPO_NATIVE_PORT, LOOK_TIMEOUT_MS),
    now: Date.now,
    pause: (ms) => new Promise((done) => setTimeout(done, ms))
};

export interface Woken {
    /** Its video port answered. */
    readonly awake: boolean;
    /** What discovery said, or null when it never answered. */
    readonly beacon: TapoBeacon | null;
}

const inFlight = new Map<string, Promise<Woken>>();

/**
 * Wake the camera at an address and wait, with backoff, until it serves video or
 * the window closes. Viewers opening it together share one attempt.
 */
export function wakeOnLan(address: string, ports: WakePorts = LAN): Promise<Woken> {
    const running = inFlight.get(address);
    if (running) return running;
    const attempt = wake(address, ports).finally(() => inFlight.delete(address));
    inFlight.set(address, attempt);
    return attempt;
}

/** `work`, or `otherwise` once `ms` have passed. */
function within<T>(work: Promise<T>, ms: number, otherwise: T, late?: (value: T) => void) {
    return new Promise<T>((resolve, reject) => {
        let over = false;
        const timer = setTimeout(() => {
            over = true;
            resolve(otherwise);
        }, ms);
        work.then((value) => {
            clearTimeout(timer);
            if (over) late?.(value);
            else resolve(value);
        }, reject);
    });
}

async function wake(address: string, ports: WakePorts): Promise<Woken> {
    const deadline = ports.now() + WAKE_WINDOW_MS;
    const left = () => Math.max(0, deadline - ports.now());
    const beacon = await ports.probe(address);
    let held: Knock | null = null;
    let gap = WAKE_POLL_MS;
    let awake = false;
    for (;;) {
        // Every attempt is cut at the deadline, not only the pauses between them.
        held ??= await within(ports.knock(address), left(), null, (late) => late?.close());
        awake = await within(ports.streaming(address), left(), false);
        if (awake || left() <= gap) break;
        await ports.pause(gap);
        gap = Math.min(gap * 2, WAKE_POLL_CAP_MS);
    }
    if (held) {
        const connection = held;
        setTimeout(() => connection.close(), WAKE_HOLD_MS).unref?.();
    }
    return { awake, beacon };
}
