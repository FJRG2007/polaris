/**
 * Tuya's cloud push for an app sign-in: the MQTT channel its device-sharing SDK
 * opens (`tuya_sharing/mq.py`, `manager.py`), which Home Assistant's Tuya
 * integration hears every change over. A signed call hands out a broker, a
 * short-lived login and the topics; each home and each device is subscribed,
 * and a change arrives as a report of the points that moved.
 *
 * Server-only.
 */

import mqtt from "mqtt";
import { z } from "zod";
import { TuyaError } from "./tuya-api";
import { randomUUID } from "node:crypto";
import * as sharing from "./tuya-sharing";

const CONNECT_MS = 15_000;
/** The login is traded for a new one this long before it lapses. */
const RENEW_MARGIN_MS = 60_000;

const configSchema = z.object({
    url: z.string().min(1).max(500),
    clientId: z.string().min(1).max(500),
    username: z.string().max(500),
    password: z.string().max(2000),
    expireTime: z.number().int().positive(),
    topic: z.object({
        ownerId: z.object({ sub: z.string().min(1).max(500) }),
        devId: z.object({ sub: z.string().min(1).max(500) })
    })
});

const relationsSchema = z.object({
    dpStatusRelationDTOS: z
        .array(
            z.object({
                dpId: z.number().int(),
                statusCode: z.string(),
                supportLocal: z.boolean().optional()
            })
        )
        .default([])
});

const pointSchema = z.object({
    code: z.string().max(64).optional(),
    dpId: z.number().int().optional(),
    value: z.unknown()
});
const messageSchema = z.object({
    protocol: z.number().int(),
    data: z.object({
        devId: z.string().max(64).optional(),
        status: z.array(z.unknown()).optional(),
        bizCode: z.string().max(64).optional(),
        bizData: z.object({ devId: z.string().max(64) }).passthrough().optional()
    })
});

/** The SDK's two message kinds: points that moved, and news about a device. */
const PROTOCOL_DEVICE_REPORT = 4;
const PROTOCOL_OTHER = 20;

export interface TuyaCloudReport {
    readonly deviceId: string;
    readonly online?: boolean;
    /** Points that moved, by code. */
    readonly status?: Readonly<Record<string, unknown>>;
}

/** What one message says, or null for one that says nothing Polaris reads.
 *  `codes` names the numbered points of a device that reports by number. */
export function tuyaReportOf(
    payload: string,
    codes: ReadonlyMap<string, ReadonlyMap<number, string>>
): TuyaCloudReport | null {
    let raw: unknown;
    try {
        raw = JSON.parse(payload);
    } catch {
        return null;
    }
    const parsed = messageSchema.safeParse(raw);
    if (!parsed.success) return null;
    const { protocol, data } = parsed.data;
    if (protocol === PROTOCOL_OTHER) {
        const deviceId = data.bizData?.devId;
        if (!deviceId || (data.bizCode !== "online" && data.bizCode !== "offline")) return null;
        return { deviceId, online: data.bizCode === "online" };
    }
    if (protocol !== PROTOCOL_DEVICE_REPORT || !data.devId) return null;
    const status: Record<string, unknown> = {};
    for (const entry of data.status ?? []) {
        const point = pointSchema.safeParse(entry);
        if (!point.success) continue;
        const { code, dpId, value } = point.data;
        const name = code ?? (dpId === undefined ? undefined : codes.get(data.devId)?.get(dpId));
        if (name !== undefined && value !== undefined) status[name] = value;
    }
    return Object.keys(status).length > 0 ? { deviceId: data.devId, status } : null;
}

/**
 * Hear every device on the account through Tuya's cloud. Resolves when the
 * channel closes, its login is about to lapse or `signal` aborts; rejects when
 * it could not be opened.
 */
export async function watchTuyaCloud(
    session: sharing.TuyaSession,
    hooks: { ready(): void; report(report: TuyaCloudReport): void },
    signal: AbortSignal
): Promise<void> {
    const homes = await sharing.listTuyaHomes(session);
    const ids: string[] = [];
    for (const home of homes)
        for (const device of await sharing.listTuyaHomeDevices(session, home.id))
            ids.push(device.id);
    const codes = new Map<string, ReadonlyMap<number, string>>();
    /** Devices whose reports come numbered, on their own topic. */
    const numbered = new Set<string>();
    for (const id of ids) {
        const relations = relationsSchema.safeParse(await sharing.tuyaSharedDpMap(session, id));
        const list = relations.success ? relations.data.dpStatusRelationDTOS : [];
        codes.set(id, new Map(list.map((each) => [each.dpId, each.statusCode])));
        if (!list.some((each) => each.supportLocal === false)) numbered.add(id);
    }
    const config = configSchema.safeParse(await sharing.tuyaSharedMqttConfig(session, randomUUID()));
    if (!config.success) throw new TuyaError("Tuya answered with something unexpected.", "refused");
    const { url, clientId, username, password, expireTime, topic } = config.data;
    const broker = new URL(url);
    // The login and every report travel over this: never in the clear.
    if (!["ssl:", "tls:", "mqtts:"].includes(broker.protocol))
        throw new TuyaError("Tuya answered with something unexpected.", "refused");
    const topics = [
        ...homes.map((home) => topic.ownerId.sub.replace("{ownerId}", home.id)),
        ...ids.map(
            (id) => `${topic.devId.sub.replace("{devId}", id)}${numbered.has(id) ? "/pen" : "/sta"}`
        )
    ];
    if (signal.aborted || topics.length === 0) return;
    const client = mqtt.connect({
        protocol: "mqtts",
        host: broker.hostname,
        port: Number(broker.port) || 8883,
        servername: broker.hostname,
        clientId,
        username,
        password,
        clean: true,
        reconnectPeriod: 0,
        connectTimeout: CONNECT_MS
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stop = () => {};
    try {
        await new Promise<void>((resolve, reject) => {
            let open = false;
            const fail = () =>
                open
                    ? resolve()
                    : reject(new TuyaError("Tuya could not be reached. Try again in a moment.", "unreachable"));
            stop = () => resolve();
            signal.addEventListener("abort", stop);
            client.on("error", fail);
            client.on("close", fail);
            client.on("message", (_topic: string, payload: Buffer) => {
                const report = tuyaReportOf(payload.toString("utf8"), codes);
                if (report) hooks.report(report);
            });
            client.once("connect", () =>
                client.subscribe(topics, { qos: 0 }, (error) => {
                    if (error) return fail();
                    open = true;
                    hooks.ready();
                })
            );
            timer = setTimeout(resolve, Math.max(0, expireTime * 1000 - RENEW_MARGIN_MS));
            timer.unref?.();
        });
    } finally {
        clearTimeout(timer);
        signal.removeEventListener("abort", stop);
        client.end(true);
    }
}
