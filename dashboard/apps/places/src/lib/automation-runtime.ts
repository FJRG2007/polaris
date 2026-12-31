/**
 * The automation engine, wired to this Polaris: the database, the devices, the
 * owner's rights and the bell.
 *
 * One engine per process, made on first use. Three ways in:
 *
 * - `observeDevices`, from `devices.ts`, after every sync and every press - the
 *   one place a device's state is learned, so the one place a change can fire
 *   anything;
 * - `tickAutomations`, from the scheduler once a minute: ask the devices when an
 *   automation needs to know, fire what the clock says is due, and work through
 *   every run that is waiting;
 * - `automationEngine()` itself, for Run now.
 *
 * Server-only.
 */

import { causeContext } from "./automation-cause";
import { mayAt } from "./limit";
import { litterView } from "./litter-kinds";
import { profileView } from "./profile-kinds";
import { applianceView } from "./appliance-kinds";
import { reportedStates } from "./reported-states";
import { switchSettingsView } from "./switch-kinds";
import { placesTFor } from "./i18n";
import { prisma } from "@polaris/db";
import { homeInstall } from "./access";
import { host } from "@polaris/app-host";
import { HomeError } from "./home-error";
import { batteryWord, readsDevices } from "./automation-kinds";
import {
    airQuality,
    airQualityRank,
    airSettings,
    climateSettings,
    filterLife,
    isAirKind,
    wornFilter
} from "./device-kinds";
import { prismaAutomationStore } from "./automation-store";
import { targetScope } from "./automation-scope";
import { parseTarget } from "./privacy-kinds";
import {
    createEngine,
    StepRefusal,
    type AutomationEngine,
    type DeviceReadout
} from "./automation-engine";

const { deliverAutomationNotice } = host.automationsNotice;
const { sessionCan } = host.session;
const { recordAudit } = host.auditService;

/** Where an automation's own screen is, for the bell to point at. */
export function automationHref(id: string): string {
    return `/places/devices/automations/${id}`;
}

/** A device row, in whichever of the shapes `devices.ts` reads it. */
export interface ObservedRow {
    readonly id: string;
    readonly kind: string;
    readonly name: string;
    readonly state: string;
    readonly doorState: string;
    readonly value: string | null;
    readonly switchSettings?: unknown;
    readonly online: boolean;
    /** Its battery, where it reports one. Absent reads as none. */
    readonly batteryPercent?: number | null;
    readonly batteryCritical?: boolean;
    /** The line set on it, or null/absent for its kind's. */
    readonly batteryLowPercent?: number | null;
    /** An air conditioner's settings, as stored; anything else for the rest. */
    readonly climate?: unknown;
    /** A purifier's settings and readings, as stored. */
    readonly air?: unknown;
    /** A litter box's, an appliance's and a profiled unit's stored documents. */
    readonly litter?: unknown;
    readonly appliance?: unknown;
    readonly profile?: unknown;
}

/** A purifier's figures as the engine compares them: each measure it reports,
 *  the least filter life left as a share, and how good the air is as a rank. */
function figuresOf(air: ReturnType<typeof airSettings>): Record<string, string> | undefined {
    if (!air) return undefined;
    const figures: Record<string, string> = {};
    for (const [measure, value] of Object.entries(air.readings)) {
        if (typeof value === "number") figures[measure] = String(value);
    }
    const life = filterLife(air);
    if (life !== null) figures.filter = String(life);
    const quality = airQuality(air);
    if (quality) figures.quality = String(airQualityRank(quality.level));
    return figures;
}

function readout(row: ObservedRow): DeviceReadout {
    const air = isAirKind(row.kind) ? airSettings(row.air) : null;
    const mode = isAirKind(row.kind)
        ? (air?.mode ?? "")
        : (climateSettings(row.climate)?.mode ?? "");
    const filter = wornFilter(air)?.state;
    const figures = figuresOf(air);
    // The reading decides a smoke or leak sensor's line, so it goes in too.
    const battery = batteryWord({ ...row, reading: row.value ? { value: row.value } : null });
    const states = reportedStates({
        climate: climateSettings(row.climate),
        air,
        litter: litterView(row.litter),
        appliance: applianceView(row.appliance),
        profile: profileView(row.profile)
    });
    const indicators = switchSettingsView(row.switchSettings)?.indicators;
    return {
        id: row.id,
        kind: row.kind,
        name: row.name,
        state: row.state,
        door: row.doorState,
        reading: row.value ?? "",
        mode: row.state === "on" ? mode : "",
        ...(filter ? { filter } : {}),
        ...(figures ? { figures } : {}),
        ...(battery ? { battery } : {}),
        ...(Object.keys(states).length > 0 ? { states } : {}),
        ...(indicators?.length ? { indicators } : {}),
        online: row.online
    };
}

let engine: AutomationEngine | null = null;

/** Every enabled automation this install decides triggers for: the ones still
 *  here, and the central engine's with Places triggers. */
export async function listeningAutomations(installedAppId: string) {
    const [own, central] = await Promise.all([
        prismaAutomationStore.enabledAutomations(installedAppId),
        import("./automation-central").then((module) => module.centralRecords(installedAppId))
    ]);
    return [...own, ...central];
}

export function automationEngine(): AutomationEngine {
    engine ??= createEngine({
        now: () => new Date(),
        // The automations that moved to the central engine still have their
        // triggers decided here, by the same rules; a firing starts a central run.
        store: {
            ...prismaAutomationStore,
            enabledAutomations: listeningAutomations,
            async wakeWaiting(deviceId, now) {
                await prismaAutomationStore.wakeWaiting(deviceId, now);
                await host.automations.wakeAppWaits("home").catch((error: unknown) => {
                    console.error("places: central automations could not look again:", error);
                });
            }
        },
        central: async (automation, firingKey, cause, depth, burst) =>
            (await import("./automation-central")).fireCentral(
                automation,
                firingKey,
                cause,
                depth,
                burst
            ),
        places: (installedAppId, placeId) => targetScope(installedAppId, placeId),
        devices: {
            async read(installedAppId, deviceId) {
                const row = await prisma.placeDevice.findFirst({
                    // A gone device is no longer this house's to act on or read.
                    where: { id: deviceId, installedAppId, goneAt: null },
                    select: {
                        id: true,
                        kind: true,
                        name: true,
                        state: true,
                        doorState: true,
                        value: true,
                        climate: true,
                        air: true,
                        litter: true,
                        appliance: true,
                        profile: true,
                        switchSettings: true,
                        online: true,
                        batteryPercent: true,
                        batteryCritical: true,
                        batteryLowPercent: true
                    }
                });
                return row ? readout(row) : null;
            },
            async act(installedAppId, deviceId, action, by, setting) {
                // The same service as the button on the screen: the same four
                // refusals, the same history entry, the same state afterwards.
                const devices = await import("./devices");
                try {
                    const device = await devices.actOnDevice(
                        installedAppId,
                        deviceId,
                        action,
                        by.automationName,
                        setting
                    );
                    await recordAudit({
                        actorId: by.ownerId,
                        action: `places.device.${action}`,
                        targetType: "placeDevice",
                        targetId: deviceId,
                        metadata: {
                            name: device.name,
                            automationId: by.automationId,
                            ...(setting ? { setting } : {})
                        }
                    });
                } catch (error) {
                    await recordAudit({
                        actorId: by.ownerId,
                        action: `places.device.${action}.refused`,
                        targetType: "placeDevice",
                        targetId: deviceId,
                        metadata: { automationId: by.automationId }
                    }).catch(() => undefined);
                    if (error instanceof HomeError) throw new StepRefusal(error.message);
                    throw error;
                }
            }
        },
        mayOperate,
        async cameraPrivacy(installedAppId, target, on) {
            const parsed = parseTarget(target);
            if (!parsed) return [];
            const privacy = await import("./privacy");
            return privacy.switchPrivacy(installedAppId, parsed, on);
        },
        async moveCamera(installedAppId, cameraId, preset) {
            const ptz = await import("./ptz");
            await ptz.goTo(installedAppId, cameraId, preset);
        },
        async notify(automation, message, runId, delivery) {
            const t = await placesTFor(automation.ownerId);
            await deliverAutomationNotice({
                userId: automation.ownerId,
                event: "places.automation",
                title: t("automations.notice.title", { name: automation.name }),
                body: message,
                href: automation.central
                    ? `/automations/${automation.central.automationId}`
                    : automationHref(automation.id),
                metadata: { automationId: automation.id, runId },
                delivery
            });
        },
        wake(ms) {
            const timer = causeContext.exit(() =>
                setTimeout(() => {
                    void automationEngine()
                        .drain()
                        .catch((error) =>
                            console.error("places: automations could not run:", error)
                        );
                }, ms)
            );
            timer.unref?.();
        }
    });
    return engine;
}

/**
 * Whether the owner still holds what a run needs: the right to keep automations
 * here at all (`home.manage`, which writing one took), and for a step that
 * operates a device, the right to operate them (`home.control`).
 *
 * Asked with no request around it, so the owner is read from their row rather
 * than from a session. An account that is banned, switched off or on its way
 * out operates nothing, whatever its roles still say.
 */
export async function mayOperate(
    ownerId: string,
    right: "run" | "control",
    /** Where the run acts; its owner's limit is asked about that place. */
    placeId?: string
): Promise<boolean> {
    const user = await prisma.user.findUnique({
        where: { id: ownerId },
        select: {
            id: true,
            email: true,
            name: true,
            isAdmin: true,
            bannedAt: true,
            disabledAt: true,
            deletionRequestedAt: true
        }
    });
    if (!user || user.bannedAt || user.disabledAt || user.deletionRequestedAt) return false;
    if (placeId && !(await mayAt(user.id, right === "control" ? "control" : "edit", { place: placeId })))
        return false;
    return sessionCan(
        {
            id: user.id,
            email: user.email,
            name: user.name ?? "",
            isAdmin: user.isAdmin,
            sessionId: ""
        },
        right === "control" ? "home.control" : "home.manage"
    );
}

/** What devices were just read as. Never a reason for a sync or a press to fail:
 *  the door moved whether or not an automation hears about it. */
export async function observeDevices(
    installedAppId: string,
    rows: readonly ObservedRow[]
): Promise<void> {
    const running = automationEngine();
    for (const row of rows) {
        try {
            await running.observe(installedAppId, readout(row));
        } catch (error) {
            console.error("places: an automation could not read a device change:", error);
        }
    }
}

/** A remote's presses just read for the first time, each one a firing. Never a
 *  reason for a sync to fail, like `observeDevices`. */
export async function observePresses(
    installedAppId: string,
    presses: readonly { deviceId: string; key: string; word: string; at: Date }[]
): Promise<void> {
    if (presses.length === 0) return;
    const running = automationEngine();
    const byDevice = new Map<string, (typeof presses)[number][]>();
    for (const press of presses) {
        byDevice.set(press.deviceId, [...(byDevice.get(press.deviceId) ?? []), press]);
    }
    for (const [deviceId, list] of byDevice) {
        try {
            await running.pressed(installedAppId, deviceId, list);
        } catch (error) {
            console.error("places: an automation could not read a press:", error);
        }
    }
}

/**
 * The minute tick.
 *
 * Asks the devices only when something is listening - an automation that reads
 * a device, or a run waiting on one - since every ask is a call to somebody's
 * account. It is a plain read: nothing is woken, no battery is spent.
 */
export async function tickAutomations(): Promise<void> {
    const install = await homeInstall();
    if (!install) return;
    // Bring what is still on the Places engine over to the central one; a row
    // that cannot move keeps running here.
    await import("./automation-move")
        .then((module) => module.movePlaceAutomations())
        .catch((error) => console.error("places: automations could not be moved yet:", error));
    await import("./scene-tv")
        .then((module) => module.watchSceneTvs(install.id))
        .catch((error) => console.error("places: scenes could not watch their TVs:", error));
    const running = automationEngine();
    // Both homes of an automation: asking the old one alone left every clock
    // and held trigger of the central engine unheard once it had moved.
    const automations = await listeningAutomations(install.id);
    // Central runs waiting on a device read it from its row, which the sync keeps current.
    const centralWaiting = automations.some((automation) => automation.central);
    const pending = await prisma.placeAutomationRun.count({
        where: { status: { in: ["queued", "waiting", "running"] } }
    });
    if (automations.length === 0 && pending === 0) return;
    if (
        automations.some((automation) => readsDevices(automation.definition)) ||
        pending > 0 ||
        centralWaiting
    ) {
        const devices = await import("./devices");
        // What pushes its changes is not asked every minute as well.
        const pushed = (await import("./device-push")).liveAccounts(install.id);
        const only = pushed.size
            ? (await (await import("./device-accounts")).listAccounts(install.id))
                  .map((account) => account.id)
                  .filter((id) => !pushed.has(id))
            : undefined;
        await devices.syncDevices(install.id, only ? { only } : {}).catch((error) => {
            console.error("places: automations could not read the devices:", error);
        });
    }
    await running.evaluateSchedules(install.id);
    await running.drain();
}
