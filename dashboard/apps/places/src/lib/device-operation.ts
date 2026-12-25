/**
 * Operating one device for one person: the check, the act and the record,
 * once.
 *
 * Shared by the device panel's action and the assistant tool, so a door an
 * assistant opens is opened by exactly the rule, the count and the audit line
 * a press of the button would have used - never a second, weaker copy.
 *
 * Server-only.
 */

import * as devices from "./devices";
import { host } from "@polaris/app-host";
import type { AppHostTypes } from "@polaris/app-host";
import type * as core from "@polaris/core";
import { guard } from "./action-guard";
import { placesT } from "./i18n";
import { NearbyRefusal, reportedLocation, requireNearby, type NearbyRefused } from "./nearby";
import { countDeviceUse, requireDeviceControl } from "./sharing";
import { DEVICE_ACTIONS, deviceCommandSchema } from "./device-kinds";
import type { DeviceAction, DeviceCommand, DeviceView } from "./device-kinds";

type SessionUser = AppHostTypes["SessionUser"];

/**
 * Operate a device as `user`, who must hold `home.control` or a live grant to
 * control this one. Throws a `HomeError` the person can read when they may
 * not, or when the device will not do it; the attempt is recorded either way
 * once it got as far as the device.
 */
export async function operateDevice(
    user: SessionUser,
    installedAppId: string,
    deviceId: string,
    action: DeviceAction,
    setting: DeviceCommand | undefined,
    /** Where the browser says it is, for a grant fenced to the place. The
     *  assistant has none, so a fenced grant is refused there. */
    where: core.ReportedLocation | null = null,
    /** Beyond the device: whether lights kept in sync with it follow (the
     *  default). Off when the caller already sent to the whole group. */
    options: devices.ActOptions = {}
): Promise<DeviceView> {
    const lent = await requireDeviceControl(user, deviceId, action);
    const near = lent?.nearbyMeters
        ? await requireNearby(
              lent.nearbyMeters,
              (await devices.getDevice(installedAppId, deviceId)).placeId,
              where
          )
        : false;
    let device: DeviceView;
    try {
        device = await devices.actOnDevice(
            installedAppId,
            deviceId,
            action,
            user.name,
            setting,
            options
        );
    } catch (caught) {
        if (lent) {
            await host.accessGrants.recordGrantUse({
                grantId: lent.id,
                subjectType: lent.subjectType,
                subjectId: lent.subjectId,
                targetType: "device",
                targetId: deviceId,
                userId: user.id,
                action,
                outcome: "refused",
                reason: "failed"
            });
        }
        // Recorded refused as well as done. An attempt that was turned down is
        // the half of this log that says somebody tried.
        await host.auditService.recordAudit({
            actorId: user.id,
            action: `places.device.${action}.refused`,
            targetType: "placeDevice",
            targetId: deviceId
        });
        throw caught;
    }
    // Talking to a TV is one use: opening its voice search. The audio after it
    // and the close are the same request, not more of the grant spent.
    if (voiceTail(setting)) return device;
    await countDeviceUse(lent);
    if (lent) {
        await host.accessGrants.recordGrantUse({
            grantId: lent.id,
            subjectType: lent.subjectType,
            subjectId: lent.subjectId,
            targetType: "device",
            targetId: deviceId,
            userId: user.id,
            action,
            outcome: "done"
        });
    }
    // A resident's remote presses are not audit lines: a volume held down is
    // thirty of them. A visitor's are, since each spends their grant.
    if (action === "press" && !lent) return device;
    await host.auditService.recordAudit({
        actorId: user.id,
        action: `places.device.${action}`,
        targetType: "placeDevice",
        targetId: deviceId,
        // Which of the two rights was used, so the log tells a resident opening
        // their own door apart from a visitor spending one of four.
        metadata: {
            name: device.name,
            lent: Boolean(lent),
            // Whether a fenced grant was checked and found near - never where.
            ...(near ? { nearby: true } : {}),
            // What was typed into a TV may be a password, and what was said to
            // it is somebody's voice: neither is written down.
            ...(setting
                ? {
                      setting:
                          "text" in setting || "voice" in setting
                              ? { action: setting.action }
                              : setting
                  }
                : {})
        }
    });
    return device;
}

/** Audio spoken to a TV, or the close of that voice search. */
function voiceTail(setting: unknown): boolean {
    if (!setting || typeof setting !== "object") return false;
    return "audio" in setting || ("voice" in setting && setting.voice === "end");
}

/** What a screen that pressed something is told. */
export interface OperateAnswer {
    device?: DeviceView;
    error?: string;
    nearby?: NearbyRefused;
}

/**
 * The same for a press off the wire, answered in words for the screen: the
 * action every device list uses and the remote's own route are both this.
 */
export async function operateFromBrowser(
    user: SessionUser,
    installedAppId: string,
    deviceId: string,
    action: unknown,
    command: unknown,
    where: unknown
): Promise<OperateAnswer> {
    // Both arrive from the browser, so neither is taken on trust: an action this
    // app does not have, or a setting in the wrong shape, stops here.
    const known = DEVICE_ACTIONS.find((entry) => entry === action);
    const setting =
        command === undefined || command === null ? null : deviceCommandSchema.safeParse(command);
    if (!known || (setting !== null && !setting.success)) {
        return { error: (await placesT())("refusals.deviceCannot") };
    }
    // A grant fenced to the place says why it refused, so the screen can ask
    // the browser where it is and try once more rather than only showing it.
    let near: NearbyRefused | undefined;
    const result = await guard(async () => {
        try {
            return await operateDevice(
                user,
                installedAppId,
                deviceId,
                known,
                setting?.data,
                reportedLocation(where)
            );
        } catch (caught) {
            if (caught instanceof NearbyRefusal) near = caught.verdict;
            throw caught;
        }
    });
    if (result.error) return { error: result.error, ...(near ? { nearby: near } : {}) };
    return { device: result.value };
}
