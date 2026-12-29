/**
 * A sensor that has just started saying something is wrong: smoke, carbon
 * monoxide, gas or water where it should not be.
 *
 * Read off two successive readings of the same sensor, whoever's it is (a
 * broker, Matter, Home Assistant), so it is said once when it begins rather than
 * on every read while it lasts. Written into the device's history and rung as an
 * alert that reaches the bell through quiet hours, in the owner's language.
 *
 * Server-only. Never throws: a sync must not fail because a bell could not ring.
 */

import { mayAt } from "./limit";
import { placesTFor } from "./i18n";
import { prisma } from "@polaris/db";
import { isMuted } from "@polaris/core";
import * as kinds from "./device-kinds";
import { host } from "@polaris/app-host";

export const HAZARD_EVENT = "security.hazardAlarm";

export async function tellHazard(
    installedAppId: string,
    device: {
        readonly id: string;
        readonly name: string;
        readonly kind: string;
        readonly value: string | null;
    },
    before: string | null
): Promise<void> {
    if (kinds.deviceKind(device.kind) !== "sensor") return;
    const hazard = kinds.hazardOf(device.value);
    if (!hazard || kinds.hazardOf(before) === hazard) return;
    try {
        await prisma.placeDeviceEvent.create({
            data: {
                deviceId: device.id,
                action: `hazard-${hazard}`,
                via: "device",
                outcome: "ok",
                at: new Date()
            }
        });
        const install = await prisma.installedApp.findFirst({
            where: { id: installedAppId },
            select: { ownerId: true }
        });
        if (!install) return;
        // Reached here rather than at load: every sync loads this module, and
        // only an alarm needs the bell.
        const { notify } = host.notificationsDispatch;
        const { ruleFor } = host.notificationsPreferences;
        const rule = await ruleFor(install.ownerId, HAZARD_EVENT);
        if (isMuted(rule)) return;
        if (!(await mayAt(install.ownerId, "view", { device: device.id }))) return;
        const t = await placesTFor(install.ownerId);
        await notify({
            userId: install.ownerId,
            event: HAZARD_EVENT,
            title: t(`hazardAlerts.${hazard}.title`, { name: device.name }),
            body: t(`hazardAlerts.${hazard}.body`),
            href: "/places/devices",
            metadata: { deviceId: device.id }
        });
    } catch (error) {
        console.error("places: a sensor's alarm could not be raised:", error);
    }
}
