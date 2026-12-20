/**
 * Lights controlled as one: what a group can be told, what it reads as, and
 * what one light changing means for the others it is kept in sync with.
 *
 * A group is a label at a place (see `labels`): the lights that carry it. A
 * label that is marked "keep in sync" also mirrors - turn one light of it on and
 * the rest follow, in either direction. Everything here is pure and client-safe:
 * the screen, the assistant tool and the service read the same rules, so a
 * slider is drawn only when every light of the group has it and the service
 * refuses what a light cannot do.
 */

import { z } from "zod";
import { deviceKind, type DeviceAction, type DeviceCommand, type DeviceView } from "./device-kinds";
import {
    lightCommandIssue,
    lightCommandSchema,
    type LightCommand,
    type LightSettings
} from "./light-kinds";

/** The most lights one group holds. */
export const GROUP_MEMBER_LIMIT = 50;

/** A group at a place: the label, and which lights carry it. */
export interface LightGroupView {
    readonly id: string;
    readonly placeId: string;
    readonly name: string;
    /** Whether a change to one light is copied to the others. */
    readonly keepInSync: boolean;
    readonly memberIds: readonly string[];
}

/** The input a group is saved from, as both sides of the wire check it. */
export const lightGroupInputSchema = z.object({
    name: z.string().trim().min(1, "Give it a name").max(40),
    keepInSync: z.boolean().default(false),
    deviceIds: z.array(z.string().uuid()).min(1, "Choose at least one light").max(GROUP_MEMBER_LIMIT)
});

export const lightGroupCreateSchema = lightGroupInputSchema.extend({
    placeId: z.string().trim().min(1).max(64)
});

export type LightGroupInput = z.infer<typeof lightGroupInputSchema>;

/** What a group can be told: the two switches and the three light settings. */
export const GROUP_ACTIONS = [
    "turn-on",
    "turn-off",
    "set-brightness",
    "set-color-temp",
    "set-color"
] as const;

export type GroupAction = (typeof GROUP_ACTIONS)[number];

/** Whether a device is a light, the only kind a group holds. */
export function isLight(device: Pick<DeviceView, "kind">): boolean {
    return deviceKind(device.kind) === "light";
}

/** Why a light cannot be told anything now, or null when it can. */
function unreachable(device: DeviceView): string | null {
    if (device.gone) return "gone";
    if (!device.controllable) return "watch-only";
    if (!device.online) return "offline";
    if (!device.accountId) return "unconnected";
    return null;
}

/** The lights of a group that can be told something now. */
export function reachableLights(members: readonly DeviceView[]): DeviceView[] {
    return members.filter((member) => isLight(member) && unreachable(member) === null);
}

/** A group as it reads: lit, dark or mixed, and how many lights answer. */
export interface GroupReading {
    readonly state: "on" | "off" | "mixed";
    readonly total: number;
    readonly reachable: number;
    /** What every reachable light can be set to, or null when they share nothing. */
    readonly light: LightSettings | null;
}

const average = (values: readonly number[]): number =>
    Math.round(values.reduce((sum, value) => sum + value, 0) / values.length);

/**
 * What the lights of a group have in common. A part (brightness, a color
 * temperature range, a color) is offered only when every reachable light has it,
 * so a slider never promises what one of them cannot do. The temperature range
 * is the one every light accepts.
 */
export function readGroup(members: readonly DeviceView[]): GroupReading {
    const lights = members.filter(isLight);
    const live = reachableLights(lights);
    const lit = live.filter((member) => member.state === "on");
    const state = live.length === 0 || lit.length === 0 ? "off" : lit.length === live.length ? "on" : "mixed";
    const settings = live.map((member) => member.light ?? null);
    if (live.length === 0 || settings.some((each) => each === null)) {
        return { state, total: lights.length, reachable: live.length, light: null };
    }
    const all = settings as LightSettings[];
    const levels = all
        .filter((each, index) => each.brightness && live[index]!.state === "on")
        .map((each) => each.brightness!.level)
        .filter((level): level is number => level !== null);
    const brightness = all.every((each) => each.brightness)
        ? { level: levels.length > 0 ? average(levels) : null }
        : null;
    let temperature: LightSettings["temperature"] = null;
    if (all.every((each) => each.temperature)) {
        const min = Math.max(...all.map((each) => each.temperature!.min));
        const max = Math.min(...all.map((each) => each.temperature!.max));
        const kelvins = new Set(all.map((each) => each.temperature!.kelvin));
        const only = kelvins.size === 1 ? [...kelvins][0]! : null;
        if (min < max) temperature = { kelvin: only, min, max };
    }
    let color: LightSettings["color"] = null;
    if (all.every((each) => each.color)) {
        const first = all[0]!.color!;
        const same = all.every(
            (each) => each.color!.hue === first.hue && each.color!.saturation === first.saturation
        );
        color = same ? { hue: first.hue, saturation: first.saturation } : { hue: null, saturation: null };
    }
    const light = brightness || temperature || color ? { brightness, temperature, color } : null;
    return { state, total: lights.length, reachable: live.length, light };
}

/** One light a group command did not go to, and why. */
export interface GroupSkip {
    readonly id: string;
    readonly name: string;
    readonly reason: string;
}

export interface GroupPlan {
    /** The lights the command goes to. */
    readonly targets: readonly DeviceView[];
    readonly skipped: readonly GroupSkip[];
}

/** The word a skipped light is given, in the English the refusals carry. */
const SKIP_WORDS: Readonly<Record<string, string>> = {
    gone: "is no longer connected",
    "watch-only": "is set to be watched, not operated",
    offline: "was not answering when it was last checked",
    unconnected: "is not connected to anything"
};

/**
 * Which lights of a group a command goes to. A light that cannot take it - off
 * the network, watch-only, without a color, a temperature outside its range - is
 * left out and named, so one stubborn bulb never stops the rest of the room.
 */
export function planGroupCommand(
    members: readonly DeviceView[],
    action: GroupAction,
    command?: DeviceCommand
): GroupPlan {
    const targets: DeviceView[] = [];
    const skipped: GroupSkip[] = [];
    for (const member of members) {
        if (!isLight(member)) continue;
        const blocked = unreachable(member);
        if (blocked) {
            skipped.push({ id: member.id, name: member.name, reason: SKIP_WORDS[blocked]! });
            continue;
        }
        if (action !== "turn-on" && action !== "turn-off") {
            const parsed = lightCommandSchema.safeParse(command);
            if (!parsed.success || parsed.data.action !== action) {
                skipped.push({ id: member.id, name: member.name, reason: "was not given a value" });
                continue;
            }
            const issue = lightCommandIssue(member.light ?? null, parsed.data);
            if (issue) {
                skipped.push({ id: member.id, name: member.name, reason: issue });
                continue;
            }
        }
        targets.push(member);
    }
    return { targets, skipped };
}

// --- keeping lights in sync -----------------------------------------------------

/** What of a light is compared and mirrored. */
export interface LightSnapshot {
    readonly state: string;
    readonly light: LightSettings | null;
}

/** Steps of brightness and kelvin a light is allowed to disagree by: bulbs round. */
export const LEVEL_TOLERANCE = 3;
export const KELVIN_TOLERANCE = 100;
const HUE_TOLERANCE = 8;
const SATURATION_TOLERANCE = 6;

/** What changed on a light, and only that. */
export interface LightChange {
    readonly power?: "on" | "off";
    readonly level?: number;
    readonly kelvin?: number;
    readonly color?: { readonly hue: number; readonly saturation: number };
}

export function isEmptyChange(change: LightChange): boolean {
    return (
        change.power === undefined &&
        change.level === undefined &&
        change.kelvin === undefined &&
        change.color === undefined
    );
}

const differs = (a: number | null | undefined, b: number | null | undefined, within: number) =>
    a !== null && a !== undefined && b !== null && b !== undefined && Math.abs(a - b) > within;

/**
 * What a light did between two readings: switched, dimmed, warmed or colored.
 * A light that went off is only `power: off`: its brightness going to nothing is
 * not a dimming to copy. A reading that only wobbled within what bulbs round by
 * is no change.
 */
export function lightChange(before: LightSnapshot, after: LightSnapshot): LightChange {
    const wasOn = before.state === "on";
    const isOn = after.state === "on";
    if (wasOn !== isOn && (after.state === "on" || after.state === "off")) {
        const power = isOn ? "on" : "off";
        if (power === "off") return { power };
        return { power, ...attributes(before, after, true) };
    }
    if (!isOn) return {};
    return attributes(before, after, false);
}

function attributes(before: LightSnapshot, after: LightSnapshot, justSwitched: boolean): LightChange {
    const level = after.light?.brightness?.level ?? null;
    const kelvin = after.light?.temperature?.kelvin ?? null;
    const color = after.light?.color ?? null;
    // A light that just came on is carried to wherever it came on at, so the
    // others are not left lit at some other brightness.
    const moved = (now: number | null, was: number | null | undefined, within: number) =>
        now !== null && (justSwitched || differs(now, was, within));
    return {
        ...(moved(level, before.light?.brightness?.level, LEVEL_TOLERANCE) ? { level: level! } : {}),
        ...(moved(kelvin, before.light?.temperature?.kelvin, KELVIN_TOLERANCE)
            ? { kelvin: kelvin! }
            : {}),
        ...(color &&
        color.hue !== null &&
        color.saturation !== null &&
        (justSwitched ||
            differs(color.hue, before.light?.color?.hue, HUE_TOLERANCE) ||
            differs(color.saturation, before.light?.color?.saturation, SATURATION_TOLERANCE))
            ? { color: { hue: color.hue, saturation: color.saturation } }
            : {})
    };
}

/** One command to send a light to bring it in line. */
export interface MirrorStep {
    readonly action: DeviceAction;
    readonly command?: LightCommand;
}

/**
 * What to send a light so it matches a change made to another - and nothing it
 * already matches. Compared to the light's own state before anything is sent: a
 * light already on is not told to turn on, one already at the brightness is not
 * told again, which is the half of loop suppression that needs no memory.
 * Brightness and color only go to a light that is, or is being turned, on.
 */
export function mirrorSteps(change: LightChange, target: LightSnapshot): MirrorStep[] {
    const steps: MirrorStep[] = [];
    const settings = target.light;
    const willBeOn = change.power ? change.power === "on" : target.state === "on";
    if (change.power && (target.state === "on") !== (change.power === "on")) {
        steps.push({ action: change.power === "on" ? "turn-on" : "turn-off" });
    }
    if (change.power === "off" || !willBeOn) return steps;
    if (
        change.level !== undefined &&
        settings?.brightness &&
        (settings.brightness.level === null ||
            differs(change.level, settings.brightness.level, LEVEL_TOLERANCE))
    ) {
        steps.push({
            action: "set-brightness",
            command: { action: "set-brightness", level: Math.max(1, Math.round(change.level)) }
        });
    }
    const range = settings?.temperature;
    if (change.kelvin !== undefined && range) {
        const kelvin = Math.min(range.max, Math.max(range.min, change.kelvin));
        if (range.kelvin === null || differs(kelvin, range.kelvin, KELVIN_TOLERANCE)) {
            steps.push({
                action: "set-color-temp",
                command: { action: "set-color-temp", kelvin }
            });
        }
    } else if (change.color && settings?.color) {
        const now = settings.color;
        if (
            now.hue === null ||
            now.saturation === null ||
            differs(change.color.hue, now.hue, HUE_TOLERANCE) ||
            differs(change.color.saturation, now.saturation, SATURATION_TOLERANCE)
        ) {
            steps.push({
                action: "set-color",
                command: { action: "set-color", ...change.color }
            });
        }
    }
    return steps;
}

// --- loop suppression -----------------------------------------------------------

/** How long a light's change is assumed to be the echo of a command we sent it. */
export const ECHO_WINDOW_MS = 20_000;

/**
 * What was just sent to lights to keep them in sync, so the change those
 * commands cause is not copied back. A light that A told B to match would
 * otherwise report its new state and tell A to match *that*: forever.
 *
 * Per light, per setting, with an expiry: a person who really changes the light
 * inside the window changes it to something else and is still heard.
 */
export class EchoLedger {
    private readonly sent = new Map<string, { change: LightChange; until: number }>();

    /** A change is about to be sent to a light. */
    expect(deviceId: string, change: LightChange, now: number): void {
        const held = this.sent.get(deviceId);
        const live = held && held.until > now ? held.change : {};
        this.sent.set(deviceId, { change: { ...live, ...change }, until: now + ECHO_WINDOW_MS });
    }

    /** What is left of an observed change once what we sent is taken out. */
    withoutEcho(deviceId: string, change: LightChange, now: number): LightChange {
        const held = this.sent.get(deviceId);
        if (!held) return change;
        if (held.until <= now) {
            this.sent.delete(deviceId);
            return change;
        }
        const sent = held.change;
        // A light that came on because we told it to reports wherever it came on
        // at as well; that is not somebody dimming it.
        if (change.power !== undefined && change.power === sent.power) return {};
        const rest: { -readonly [K in keyof LightChange]: LightChange[K] } = {};
        if (change.power !== undefined && change.power !== sent.power) rest.power = change.power;
        if (change.level !== undefined && !(sent.level !== undefined && !differs(change.level, sent.level, LEVEL_TOLERANCE)))
            rest.level = change.level;
        if (change.kelvin !== undefined && !(sent.kelvin !== undefined && !differs(change.kelvin, sent.kelvin, KELVIN_TOLERANCE)))
            rest.kelvin = change.kelvin;
        if (
            change.color !== undefined &&
            !(
                sent.color !== undefined &&
                !differs(change.color.hue, sent.color.hue, HUE_TOLERANCE) &&
                !differs(change.color.saturation, sent.color.saturation, SATURATION_TOLERANCE)
            )
        )
            rest.color = change.color;
        return rest;
    }

    clear(): void {
        this.sent.clear();
    }
}
