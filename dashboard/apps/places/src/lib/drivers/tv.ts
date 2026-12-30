/**
 * Televisions on the same network, as devices: a TCL or any other Google TV /
 * Android TV, and a Roku TV.
 *
 * One connection is one TV. Power, volume, mute, the open app and what is on are
 * read into a profile (`tv-kinds`); what is told is a remote key, an app to open
 * or power. The protocols themselves - the Android TV remote with its pairing
 * code, Roku's ECP - run in the dashboard (`host.tvControl`), because they are
 * shared with casting and need sockets this app has no business opening.
 *
 * An Android TV is paired once: the TV shows a code, it is typed in the connect
 * dialog, and the certificate the TV now knows Polaris by is stored encrypted
 * with the connection. A Roku asks nothing.
 *
 * Server-only.
 */

import { host } from "@polaris/app-host";
import type { DeviceAction } from "../device-kinds";
import { tvCommandSchema, tvProfile, type TvReading } from "../tv-kinds";
import {
    DriverError,
    type Credentials,
    type DeviceDriver,
    type DeviceSnapshot,
    type WakeTarget
} from "./contract";

export const ANDROID_TV = "androidtv";
export const ROKU_TV = "roku";

/** The one device a TV connection holds. */
const EXTERNAL_ID = "tv";

type Protocol = typeof ANDROID_TV | typeof ROKU_TV;

interface Target {
    readonly protocol: Protocol;
    readonly address: string;
    readonly cert?: string;
    readonly key?: string;
}

function targetOf(protocol: Protocol, credentials: Credentials): Target {
    const address = credentials.host?.trim() ?? "";
    if (!address) throw new DriverError("Choose the TV to connect.", "refused");
    return {
        protocol,
        address,
        ...(credentials.cert ? { cert: credentials.cert } : {}),
        ...(credentials.key ? { key: credentials.key } : {})
    };
}

/** What a refusal from the dashboard's TV service is, as the driver says it. */
async function guarded<T>(work: () => Promise<T>): Promise<T> {
    try {
        return await work();
    } catch (error) {
        const kind = (error as { kind?: unknown }).kind;
        const message = error instanceof Error ? error.message : "The TV did not answer.";
        if (kind === "unauthorized" || kind === "unreachable" || kind === "refused") {
            throw new DriverError(message, kind);
        }
        throw error;
    }
}

function snapshotOf(read: Awaited<ReturnType<typeof host.tvControl.tvRead>>): DeviceSnapshot {
    const reading: TvReading = {
        on: read.on,
        volume: read.volume,
        muted: read.muted,
        apps: read.apps,
        app: read.app,
        playing: read.playing,
        playback: read.playback,
        keys: read.keys,
        text: read.text,
        // An older dashboard does not say, and has no voice to offer.
        voice: (read as { voice?: boolean }).voice === true
    };
    return {
        externalId: EXTERNAL_ID,
        kind: "tv",
        name: read.name || "TV",
        model: read.model || null,
        firmware: null,
        state: read.on === null ? "unknown" : read.on ? "on" : "off",
        doorState: "none",
        batteryPercent: null,
        batteryCritical: false,
        online: true,
        profile: tvProfile(reading)
    };
}

/** What is said when a TV could not be switched on. */
export const TV_STAYED_OFF =
    "The TV did not come on. On the TV, turn on the setting that keeps it on the network in standby (often called Network standby, Quick start or Wake on LAN; on a Roku TV, Fast TV start), then switch it on once with its own remote.";

/** How long, and how often, a woken TV is given to answer. */
const WAKE_FOR_MS = 25_000;
const WAKE_EVERY_MS = 3_000;

/** Send the wake packet and the switch-on again until the TV answers. */
async function wake(targets: readonly WakeTarget[], retry: () => Promise<void>): Promise<void> {
    const until = Date.now() + WAKE_FOR_MS;
    while (Date.now() < until) {
        let sent = false;
        for (const target of targets) {
            // Absent on a Polaris older than this app.
            sent = (await host.tvControl.tvWake?.(target.address, target.mac)) === true || sent;
        }
        // With no packet to send, the switch-on is still asked once more: the
        // first one may have reached a TV that came on and dropped the line.
        await new Promise((resolve) => setTimeout(resolve, WAKE_EVERY_MS));
        try {
            await retry();
            return;
        } catch (error) {
            if (!(error instanceof DriverError) || error.kind !== "unreachable") throw error;
        }
        if (!sent) break;
    }
    throw new DriverError(TV_STAYED_OFF, "unreachable");
}

async function list(protocol: Protocol, credentials: Credentials): Promise<DeviceSnapshot[]> {
    const target = targetOf(protocol, credentials);
    return [snapshotOf(await guarded(() => host.tvControl.tvRead(target)))];
}

async function discovered(protocol: Protocol) {
    return (await host.tvControl.tvFound())
        .filter((unit) => unit.protocol === protocol)
        .map((unit) => ({ name: unit.name, model: unit.model, mac: null, address: unit.address }));
}

/** How long a TV whose power press failed is given before it is read back. */
const SETTLE_MS = 1_500;

/** Whether the TV, read again, is in the power state it was told. */
async function settledAs(target: Target, on: boolean): Promise<boolean> {
    await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
    try {
        return (await host.tvControl.tvRead(target))?.on === on;
    } catch {
        return false;
    }
}

async function act(
    protocol: Protocol,
    credentials: Credentials,
    action: DeviceAction,
    command: unknown
): Promise<void> {
    const target = targetOf(protocol, credentials);
    await guarded(async () => {
        if (action === "turn-on" || action === "turn-off") {
            const on = action === "turn-on";
            try {
                await host.tvControl.tvPower(target, on);
            } catch (error) {
                // A TV changing power often drops the connection the key went out
                // on, so the press fails and the TV switches anyway: ask it before
                // saying it did not. A switch-on that reached nothing is left to
                // `wake`, which asks again itself.
                const unreachable = (error as { kind?: unknown }).kind === "unreachable";
                if ((on && unreachable) || !(await settledAs(target, on))) throw error;
            }
            return;
        }
        if (action === "press" || action === "launch") {
            const parsed = tvCommandSchema.safeParse(command);
            if (!parsed.success)
                throw new DriverError("Say which key to press or which app to open.", "refused");
            if (parsed.data.action === "launch")
                await host.tvControl.tvLaunch(target, parsed.data.app);
            else if ("key" in parsed.data) {
                for (let press = 0; press < (parsed.data.times ?? 1); press += 1)
                    await host.tvControl.tvPress(target, parsed.data.key);
            } else if ("voice" in parsed.data || "audio" in parsed.data) {
                const voice = (host.tvControl as { tvVoice?: typeof host.tvControl.tvVoice })
                    .tvVoice;
                if (!voice) throw new DriverError("Update Polaris to talk to a TV.", "refused");
                await voice(
                    target,
                    "audio" in parsed.data
                        ? { step: "audio", audio: parsed.data.audio }
                        : { step: parsed.data.voice }
                );
            } else if (host.tvControl.tvText) await host.tvControl.tvText(target, parsed.data.text);
            else throw new DriverError("Update Polaris to type on a TV.", "refused");
            return;
        }
        throw new DriverError("A TV cannot be told to do that.", "refused");
    });
}

/** The part of a driver that differs between the two makes. */
type Hearing = Pick<DeviceDriver, "listen"> | Pick<DeviceDriver, "polledBecause">;

/**
 * Hear an Android TV say what changed. A Polaris older than this app cannot
 * hold the connection for it, and the TV is polled until Polaris is updated.
 */
const listenToTv: NonNullable<DeviceDriver["listen"]> = async (
    credentials,
    changed,
    signal,
    live
) => {
    const target = targetOf(ANDROID_TV, credentials);
    const listen = host.tvControl.tvListen as typeof host.tvControl.tvListen | undefined;
    if (!listen) {
        await new Promise<void>((resolve) => {
            if (signal.aborted) return resolve();
            signal.addEventListener("abort", () => resolve(), { once: true });
        });
        return;
    }
    await guarded(() =>
        listen(
            target,
            {
                // Whatever changed while nothing was heard is read now.
                ready: () => {
                    live(true);
                    changed([EXTERNAL_ID]);
                },
                changed: () => changed([EXTERNAL_ID])
            },
            signal
        )
    );
};

function driver(
    protocol: Protocol,
    hearing: Hearing,
    extra: Partial<Omit<DeviceDriver, "listen" | "polledBecause">> = {}
): DeviceDriver {
    const made = {
        connection: protocol,
        async verify(credentials: Credentials) {
            const target = targetOf(protocol, credentials);
            if (protocol === ANDROID_TV && !target.cert) {
                throw new DriverError("This TV has not been paired yet.", "unauthorized");
            }
            await guarded(() => host.tvControl.tvRead(target));
        },
        list: (credentials: Credentials) => list(protocol, credentials),
        silentWhenOff: true,
        wake,
        act: (
            credentials: Credentials,
            _device: unknown,
            action: DeviceAction,
            command?: unknown
        ) => act(protocol, credentials, action, command),
        discover: () => discovered(protocol),
        ...extra,
        ...hearing
    };
    return made as DeviceDriver;
}

export const androidTvDriver: DeviceDriver = driver(ANDROID_TV, { listen: listenToTv }, {
    pair: {
        /** Puts the code on the TV's screen. The state only names the attempt. */
        async start(fields) {
            const address = targetOf(ANDROID_TV, fields).address;
            const id = await guarded(() => host.tvControl.tvPairBegin(address));
            return { state: { id } };
        },
        /** Waits for the code to be typed, then proves it to the TV. */
        async poll(fields, state) {
            const code = state.code?.trim() ?? "";
            if (!code || !state.id) return { done: false };
            const paired = await guarded(() => host.tvControl.tvPairEnd(state.id!, code));
            return {
                done: true,
                credentials: {
                    host: targetOf(ANDROID_TV, fields).address,
                    cert: paired.cert,
                    key: paired.key
                }
            };
        }
    }
});

/** ECP, Roku's local API, answers questions and announces nothing; Home
 *  Assistant's Roku integration polls it for the same reason. */
export const rokuDriver: DeviceDriver = driver(ROKU_TV, {
    polledBecause:
        "Roku's local API (ECP) only answers when asked: Home Assistant's integration declares it local_polling."
});
