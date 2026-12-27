/**
 * Scenes turned on and off by a TV: playing turns one on, pause or stop puts
 * everything back. It acts as whoever set it, checked every time, and only
 * turns off what it turned on. Server-only.
 */

import { scenes } from "./scenes";
import { prisma } from "@polaris/db";
import { listDevices } from "./devices";
import { HomeError } from "./home-error";
import { readAccounts } from "./device-watch";
import type { DeviceView } from "./device-kinds";
import { mayOperate } from "./automation-runtime";
import { DEFAULT_PLAYBACK_APPS, isPlaying, tvState } from "./tv-playback";

export interface SceneTvRow {
    readonly automationId: string;
    readonly deviceId: string;
    readonly apps: readonly string[];
    readonly userId: string;
    readonly playing: boolean | null;
    readonly started: boolean;
}

export interface SceneTvPorts {
    rows(installedAppId: string): Promise<readonly SceneTvRow[]>;
    devices(installedAppId: string): Promise<DeviceView[]>;
    /** Move `playing` from what was read; false when another pass did first. */
    claim(row: SceneTvRow, playing: boolean): Promise<boolean>;
    started(automationId: string, started: boolean): Promise<void>;
    isOn(installedAppId: string, userId: string, automationId: string): Promise<boolean>;
    allowed(userId: string): Promise<boolean>;
    activate(installedAppId: string, userId: string, automationId: string): Promise<void>;
    deactivate(installedAppId: string, userId: string, automationId: string): Promise<void>;
}

export async function followTvs(ports: SceneTvPorts, installedAppId: string): Promise<void> {
    const rows = await ports.rows(installedAppId);
    if (rows.length === 0) return;
    const devices = new Map(
        (await ports.devices(installedAppId)).map((device) => [device.id, device])
    );
    for (const row of rows) {
        const playing = isPlaying(devices.get(row.deviceId), row.apps);
        // Only a change acts, so a scene turned off by hand stays off.
        if (playing === null || playing === row.playing) continue;
        if (!(await ports.claim(row, playing))) continue;
        try {
            if (!(await ports.allowed(row.userId))) continue;
            if (playing) {
                if (await ports.isOn(installedAppId, row.userId, row.automationId)) continue;
                await ports.activate(installedAppId, row.userId, row.automationId);
                await ports.started(row.automationId, true);
            } else if (row.started) {
                await ports.deactivate(installedAppId, row.userId, row.automationId);
                await ports.started(row.automationId, false);
            }
        } catch (error) {
            console.error("places: a scene could not follow its TV:", error);
        }
    }
}

const actor = (userId: string) => ({ id: userId, name: "TV" });

const ports: SceneTvPorts = {
    rows: (installedAppId) => prisma.placeSceneTv.findMany({ where: { installedAppId } }),
    devices: (installedAppId) => listDevices(installedAppId),
    async claim(row, playing) {
        const moved = await prisma.placeSceneTv.updateMany({
            where: { automationId: row.automationId, playing: row.playing },
            data: { playing }
        });
        return moved.count === 1;
    },
    async started(automationId, started) {
        await prisma.placeSceneTv.updateMany({ where: { automationId }, data: { started } });
    },
    async isOn(installedAppId, userId, automationId) {
        const list = await scenes.list(installedAppId, userId, null);
        return list.some((scene) => scene.id === automationId && scene.active);
    },
    allowed: (userId) => mayOperate(userId, "control"),
    activate: (installedAppId, userId, id) =>
        scenes.activate(installedAppId, actor(userId), id),
    async deactivate(installedAppId, userId, id) {
        await scenes.deactivate(installedAppId, actor(userId), id);
    }
};

/** The minute tick's share is split into looks this far apart. */
const LOOK_EVERY_MS = 10_000;
const LOOKS = 6;
let watching = false;

async function look(installedAppId: string): Promise<void> {
    const rows = await prisma.placeSceneTv.findMany({
        where: { installedAppId },
        select: { deviceId: true }
    });
    if (rows.length === 0) return;
    const accounts = await prisma.placeDevice.findMany({
        where: { installedAppId, id: { in: rows.map((row) => row.deviceId) } },
        select: { accountId: true }
    });
    // Only the TVs' own connections are asked, and shared with any other reader.
    await readAccounts(
        installedAppId,
        accounts.flatMap((row) => (row.accountId ? [row.accountId] : []))
    );
    await followTvs(ports, installedAppId);
}

/** Look now and keep looking until the next tick, without holding this one. */
export async function watchSceneTvs(installedAppId: string): Promise<void> {
    if (watching) return;
    if ((await prisma.placeSceneTv.count({ where: { installedAppId } })) === 0) return;
    watching = true;
    let left = LOOKS;
    const next = (): void => {
        void look(installedAppId)
            .catch((error) => console.error("places: a TV could not be looked at:", error))
            .finally(() => {
                left -= 1;
                if (left > 0) setTimeout(next, LOOK_EVERY_MS).unref?.();
                else watching = false;
            });
    };
    next();
}

export interface SceneTvSetup {
    readonly tvs: readonly {
        readonly id: string;
        readonly name: string;
        readonly reportsPlayback: boolean;
        readonly openApp: string;
    }[];
    readonly link: { readonly deviceId: string; readonly apps: readonly string[] } | null;
    readonly defaults: readonly string[];
}

async function requireScene(installedAppId: string, userId: string, id: string): Promise<void> {
    const list = await scenes.list(installedAppId, userId, null);
    if (!list.some((scene) => scene.id === id))
        throw new HomeError("That automation is not here");
}

export async function sceneTvSetup(
    installedAppId: string,
    userId: string,
    automationId: string
): Promise<SceneTvSetup> {
    await requireScene(installedAppId, userId, automationId);
    const [devices, row] = await Promise.all([
        listDevices(installedAppId),
        prisma.placeSceneTv.findFirst({ where: { installedAppId, automationId } })
    ]);
    return {
        tvs: devices
            .filter((device) => device.kind === "tv" && !device.gone)
            .map((device) => {
                const read = tvState(device);
                return {
                    id: device.id,
                    name: device.name,
                    reportsPlayback: read.reportsPlayback,
                    openApp: read.app
                };
            }),
        link: row ? { deviceId: row.deviceId, apps: row.apps } : null,
        defaults: DEFAULT_PLAYBACK_APPS
    };
}

export async function saveSceneTv(
    installedAppId: string,
    userId: string,
    automationId: string,
    link: { deviceId: string; apps: string[] } | null
): Promise<void> {
    await requireScene(installedAppId, userId, automationId);
    if (!link) {
        await prisma.placeSceneTv.deleteMany({ where: { installedAppId, automationId } });
        return;
    }
    const tv = await prisma.placeDevice.findFirst({
        where: { id: link.deviceId, installedAppId, kind: "tv" },
        select: { id: true }
    });
    if (!tv) throw new HomeError("That automation is not here");
    const data = { ...link, userId, playing: null };
    await prisma.placeSceneTv.upsert({
        where: { automationId },
        update: data,
        create: { ...data, installedAppId, automationId }
    });
}
