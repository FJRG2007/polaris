/**
 * Matter lights, plugs, switches, remotes and sensors, as devices.
 *
 * One connection is one paired node. It is added with the code the device's own
 * app (or its box) shows, through the Matter bridge the cameras already use: the
 * bridge joins it to its fabric and answers the node id, which is all that is
 * kept - the code is a one-time secret and is dropped. Everything after that is
 * the bridge's read of the node (`matter-devices.ts` decodes it) and cluster
 * commands sent back through it.
 *
 * A remote's presses are the bridge's buffer of Switch events, read as history
 * (one row per press, idempotent by the device's own counter); each new row is
 * what starts an automation, and the last one is the reading `button-<n>-<how>`
 * a condition can check.
 *
 * A change is heard over one request held open to the bridge (`listen`), which
 * reads the Matter server's subscription, as Home Assistant's Matter integration
 * does; commands are sent to the same server.
 *
 * Paired again (a reconnect), the device is a new node on the fabric; its
 * devices are carried onto the new node's ids so they keep everything.
 *
 * Server-only.
 */

import { HomeError } from "../home-error";
import { lightCommandOf, type LightCommand } from "../device-kinds";
import type { BridgeEndpoint } from "../matter-bridge";
import * as node from "../matter-devices";
import {
    DriverError,
    type DeviceDriver,
    type Credentials,
    type DeviceHistoryEntry,
    type DeviceSnapshot
} from "./contract";
import { byGroup, positionsBy, sendSegments } from "./write-batch";

export const MATTER = "matter";

/** The machine whose bridge holds the device. Only the one Polaris runs on now. */
const SERVER = "local";

function nodeIdOf(credentials: Credentials): number {
    const id = Number(credentials.nodeId);
    if (!credentials.nodeId?.trim() || !Number.isSafeInteger(id) || id < 0) {
        throw new DriverError(
            "This Matter device was never added. Remove it and add it with its pairing code.",
            "unauthorized"
        );
    }
    return id;
}

/** The bridge client, loaded when a Matter device is first used: it brings the
 *  relay and its SSH tunnels, which every other connection does without. */
const bridgeApi = () => import("../matter-bridge");

type BridgeApi = Awaited<ReturnType<typeof bridgeApi>>;

async function bridgeOf(
    credentials: Credentials
): Promise<{ bridge: BridgeEndpoint; api: BridgeApi }> {
    const api = await bridgeApi();
    const bridge = await api.matterBridge(credentials.server?.trim() || SERVER);
    if (!bridge) {
        throw new DriverError(
            "The Matter bridge is not running. Remove this device and add it again.",
            "unreachable"
        );
    }
    return { bridge, api };
}

/** A way of sending cluster commands to one endpoint. */
async function senderTo(credentials: Credentials, externalId: string) {
    const { bridge, api } = await bridgeOf(credentials);
    const target = node.parseExternalId(externalId);
    if (!target || target.endpointId === null) {
        throw new HomeError("A Matter remote cannot be told to do that");
    }
    const { nodeId, endpointId } = target;
    const send = async (matter: node.MatterCommand) => {
        if (!(await api.sendMatterCommand(bridge, nodeId, endpointId, matter))) {
            throw new DriverError("The device did not take that", "unreachable");
        }
    };
    return send;
}

export const matterDriver: DeviceDriver = {
    connection: MATTER,
    /** The Matter server subscribes to every attribute and event of the node;
     *  the bridge passes on the ones that change what is shown. */
    async listen(credentials, changed, signal, live) {
        const { bridge, api } = await bridgeOf(credentials);
        await api.watchMatterNode(
            bridge,
            nodeIdOf(credentials),
            {
                // Anything that moved while nothing was heard is read now.
                ready: () => {
                    live(true);
                    changed([]);
                },
                changed: () => changed([])
            },
            signal
        );
    },

    /** Join the device with its code the first time; afterwards prove the bridge
     *  still holds it. What is kept is where it is, never the code. */
    async verify(credentials) {
        const { bridge, api } = await bridgeOf(credentials);
        if (credentials.nodeId?.trim()) {
            if (!(await api.readMatterNode(bridge, nodeIdOf(credentials)))) {
                throw new DriverError(
                    "The Matter bridge did not answer for this device",
                    "unreachable"
                );
            }
            return;
        }
        const code = credentials.code?.trim();
        if (!code) throw new HomeError("Type the pairing code the device shows");
        const nodeId = await api.commissionMatterDevice(
            bridge,
            code,
            credentials.host?.trim() ?? ""
        );
        return { server: credentials.server?.trim() || SERVER, nodeId: String(nodeId) };
    },

    async list(credentials) {
        const { bridge, api } = await bridgeOf(credentials);
        const nodeId = nodeIdOf(credentials);
        const read = await api.readMatterNode(bridge, nodeId);
        if (!read) throw new DriverError("The Matter bridge did not answer", "unreachable");
        const identity = node.identityOf(read.attributes);
        const base = identity.name ?? identity.model ?? "Matter device";
        const battery = node.batteryOf(read.attributes);
        const common = {
            model: identity.model,
            firmware: identity.firmware,
            doorState: "none" as const,
            batteryPercent: battery.percent,
            batteryCritical: battery.critical,
            online: read.available
        };

        const endpoints = node.endpointsOf(read.attributes).flatMap((endpoint) => {
            const kind = node.endpointKind(endpoint);
            return kind ? [{ endpoint, kind }] : [];
        });
        const loads = endpoints.filter(
            (entry) => entry.kind !== "remote" && entry.kind !== "sensor"
        );
        const snapshots: DeviceSnapshot[] = loads.map(({ endpoint, kind }, index) => ({
            ...common,
            externalId: node.externalIdOf(nodeId, endpoint.id),
            kind,
            name: loads.length > 1 ? `${base} ${index + 1}` : base,
            state: read.available ? node.stateOf(read.attributes, endpoint.id) : "unknown",
            light:
                kind === "light" && read.available
                    ? node.lightSettingsOf(read.attributes, endpoint.id)
                    : null
        }));

        const sensors = endpoints.flatMap(({ endpoint, kind }) => {
            const reading = kind === "sensor" ? node.sensorOf(read.attributes, endpoint) : null;
            if (!reading) return [];
            const own = node.bridgedOf(read.attributes, endpoint.id);
            return [{ endpoint, reading, own, label: own.name ?? base }];
        });
        for (const { endpoint, reading, own, label } of sensors) {
            // Several rows under one name are told apart by what each reads.
            const shared =
                loads.length > 0 || sensors.filter((other) => other.label === label).length > 1;
            const battery = node.sensorBatteryOf(read.attributes, endpoint.id);
            const online = read.available && own.reachable;
            snapshots.push({
                ...common,
                externalId: node.externalIdOf(nodeId, endpoint.id),
                kind: "sensor",
                name: shared ? `${label} ${reading.what}` : label,
                model: own.model ?? identity.model,
                state: "unknown",
                batteryPercent: battery.percent,
                batteryCritical: battery.critical,
                online,
                value: reading.value,
                unit: reading.unit,
                ...(online && reading.value !== null ? {} : { unheard: true })
            });
        }

        if (endpoints.some((entry) => entry.kind === "remote")) {
            const buttons = node.buttonsOf(read.attributes);
            const presses = await api.readMatterPresses(bridge, nodeId);
            const last = [...presses]
                .reverse()
                .map((press) => node.pressWord(buttons, press))
                .find((word) => word !== null);
            snapshots.push({
                ...common,
                externalId: node.externalIdOf(nodeId, null),
                kind: "remote",
                name: base,
                state: "unknown",
                value: last ?? null,
                unit: ""
            });
        }
        return snapshots;
    },

    async history(credentials, limit) {
        const { bridge, api } = await bridgeOf(credentials);
        const nodeId = nodeIdOf(credentials);
        const read = await api.readMatterNode(bridge, nodeId);
        if (!read) return [];
        const buttons = node.buttonsOf(read.attributes);
        if (buttons.length === 0) return [];
        const presses = await api.readMatterPresses(bridge, nodeId);
        return presses.slice(-limit).flatMap((press): DeviceHistoryEntry[] => {
            const word = node.pressWord(buttons, press);
            if (!word) return [];
            return [
                {
                    externalId: `${nodeId}:${press.number}`,
                    deviceExternalId: node.externalIdOf(nodeId, null),
                    action: word,
                    actor: "",
                    via: "button",
                    outcome: "ok",
                    note: null,
                    at: new Date(press.at)
                }
            ];
        });
    },

    // A command is one cluster each, so writes made together are only spared
    // the repeats: one "on", and the last of each kind of setting.
    batching: {
        async send(credentials, writes) {
            return byGroup(
                writes,
                positionsBy(writes, (write) => write.device.externalId),
                (members) =>
                    sendSegments(members, async (segment) => {
                        const { device } = segment.writes[0]!;
                        const lights = new Map<string, LightCommand>();
                        for (const write of segment.writes) {
                            const light = lightCommandOf(write.command);
                            if (!light) continue;
                            // A white and a color replace each other.
                            const key = light.action === "set-brightness" ? "level" : "tone";
                            lights.delete(key);
                            lights.set(key, light);
                        }
                        if (segment.off || lights.size === 0) {
                            const last = segment.writes.at(-1)!;
                            return matterDriver.act(credentials, device, last.action);
                        }
                        const send = await senderTo(credentials, device.externalId);
                        // A level switches the light on itself; a tone is
                        // ignored by a light that is off.
                        if (lights.has("tone")) await send(node.onOffCommand(true));
                        for (const light of lights.values()) await send(node.lightCommand(light));
                    })
            );
        }
    },

    async act(credentials, device, action, command) {
        const send = await senderTo(credentials, device.externalId);
        const light = lightCommandOf(command);
        if (light) {
            // A white or a color is ignored by a light that is off.
            if (light.action !== "set-brightness") await send(node.onOffCommand(true));
            await send(node.lightCommand(light));
            return;
        }
        if (action !== "turn-on" && action !== "turn-off") {
            throw new HomeError("A Matter device cannot be told to do that");
        }
        await send(node.onOffCommand(action === "turn-on"));
    },

    carryIds(previous, next) {
        const from = Number(previous.nodeId);
        const to = Number(next.nodeId);
        if (!previous.nodeId?.trim() || !next.nodeId?.trim()) return null;
        if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from === to) return null;
        return (externalId) => node.carryExternalId(externalId, from, to);
    },

    async forget(credentials) {
        const nodeId = Number(credentials.nodeId);
        if (!credentials.nodeId?.trim() || !Number.isSafeInteger(nodeId)) return;
        const api = await bridgeApi();
        const bridge = await api.matterBridge(credentials.server?.trim() || SERVER);
        if (bridge) await api.forgetMatterNode(bridge, nodeId);
    }
};
