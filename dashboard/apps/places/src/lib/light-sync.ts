/**
 * Lights that copy each other: switch the one in the living room and the one in
 * the kitchen follows, and the other way round.
 *
 * Which lights are tied is a label marked "keep in sync" (`labels`, `light-groups`).
 * A change to one is read from two places - a press made here (`actOnDevice`) and
 * a read of its account that found it different (`syncAccount`), which is how a
 * switch on the wall or the maker's own app is noticed - and both end up in
 * `mirrorChange`.
 *
 * The commands this sends change the other lights, which then report a change of
 * their own and would be copied straight back. Two things stop that, and either
 * would be enough alone: a light is only sent what it does not already match, and
 * what was just sent to a light is remembered for a short while (`EchoLedger`) so
 * the change it causes is recognized as ours.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import * as devices from "./devices";
import { actInOrder } from "./step-batch";
import { acceptsAction, type DeviceView } from "./device-kinds";
import {
    EchoLedger,
    GROUP_MEMBER_LIMIT,
    isEmptyChange,
    lightChange,
    mirrorSteps,
    reachableLights,
    type LightChange,
    type MirrorStep
} from "./light-group-kinds";

/** Who the history says moved a light that followed another. */
const ACTOR = "Keep in sync";

/** What was just sent, shared by every path that sends. */
export const echoes = new EchoLedger();

/** The change a command is expected to cause on a light, for the ledger. */
function expected(step: MirrorStep): LightChange {
    switch (step.action) {
        case "turn-on":
            return { power: "on" };
        case "turn-off":
            return { power: "off" };
        case "set-brightness":
            return step.command?.action === "set-brightness" ? { level: step.command.level } : {};
        case "set-color-temp":
            return step.command?.action === "set-color-temp" ? { kelvin: step.command.kelvin } : {};
        case "set-color":
            return step.command?.action === "set-color"
                ? { color: { hue: step.command.hue, saturation: step.command.saturation } }
                : {};
        default:
            return {};
    }
}

/** The other lights of every sync group this light is in. */
async function followers(installedAppId: string, deviceId: string): Promise<DeviceView[]> {
    const groups = await prisma.placeLabel.findMany({
        where: { installedAppId, keepInSync: true, devices: { some: { deviceId } } },
        select: { devices: { select: { deviceId: true }, take: GROUP_MEMBER_LIMIT } },
        take: 20
    });
    const ids = new Set(groups.flatMap((group) => group.devices.map((member) => member.deviceId)));
    ids.delete(deviceId);
    if (ids.size === 0) return [];
    return reachableLights(await devices.getDevices(installedAppId, [...ids]));
}

/**
 * A light changed from `before` to `after`: copy what changed to the lights kept
 * in sync with it. Returns the lights it sent something to.
 */
export async function mirrorChange(
    installedAppId: string,
    before: DeviceView,
    after: DeviceView,
    now: number = Date.now()
): Promise<string[]> {
    const seen = lightChange(
        { state: before.state, light: before.light ?? null },
        { state: after.state, light: after.light ?? null }
    );
    // What we sent this light a moment ago is not somebody moving it.
    const change = echoes.withoutEcho(after.id, seen, now);
    if (isEmptyChange(change)) return [];
    const others = await followers(installedAppId, after.id);
    const sent: string[] = [];
    for (const other of others) {
        const steps = mirrorSteps(change, { state: other.state, light: other.light ?? null }).filter(
            (step) => acceptsAction(other.kind, step.action)
        );
        if (steps.length === 0) continue;
        for (const step of steps) echoes.expect(other.id, expected(step), now);
        try {
            // Not mirrored again: the copy is the end of the chain, not the
            // start of the next one.
            await actInOrder(steps, async (step) => {
                await devices.actOnDevice(installedAppId, other.id, step.action, ACTOR, step.command, {
                    mirror: false
                });
                if (!sent.includes(other.id)) sent.push(other.id);
            });
        } catch (error) {
            console.error(`places: a light kept in sync did not follow ${after.name}:`, error);
        }
    }
    return sent;
}
