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
import { DriverError, type Credentials, type DeviceDriver, type DeviceSnapshot } from "./contract";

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
        keys: read.keys,
        text: read.text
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

async function discovered(protocol: Protocol) {
    return (await host.tvControl.tvFound())
        .filter((unit) => unit.protocol === protocol)
        .map((unit) => ({ name: unit.name, model: unit.model, mac: null, address: unit.address }));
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
            await host.tvControl.tvPower(target, action === "turn-on");
            return;
        }
        if (action === "press" || action === "launch") {
            const parsed = tvCommandSchema.safeParse(command);
            if (!parsed.success)
                throw new DriverError("Say which key to press or which app to open.", "refused");
            if (parsed.data.action === "launch")
                await host.tvControl.tvLaunch(target, parsed.data.app);
            else if ("key" in parsed.data) await host.tvControl.tvPress(target, parsed.data.key);
            else if (host.tvControl.tvText) await host.tvControl.tvText(target, parsed.data.text);
            else throw new DriverError("Update Polaris to type on a TV.", "refused");
            return;
        }
        throw new DriverError("A TV cannot be told to do that.", "refused");
    });
}

function driver(protocol: Protocol, extra: Partial<DeviceDriver> = {}): DeviceDriver {
    return {
        connection: protocol,
        async verify(credentials) {
            const target = targetOf(protocol, credentials);
            if (protocol === ANDROID_TV && !target.cert) {
                throw new DriverError("This TV has not been paired yet.", "unauthorized");
            }
            await guarded(() => host.tvControl.tvRead(target));
        },
        async list(credentials) {
            return [
                snapshotOf(
                    await guarded(() => host.tvControl.tvRead(targetOf(protocol, credentials)))
                )
            ];
        },
        act: (credentials, _device, action, command) => act(protocol, credentials, action, command),
        discover: () => discovered(protocol),
        ...extra
    };
}

export const androidTvDriver: DeviceDriver = driver(ANDROID_TV, {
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

export const rokuDriver: DeviceDriver = driver(ROKU_TV);
