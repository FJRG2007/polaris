/**
 * Every action an `action` setting can pick, sorted into the categories the
 * picker and the device's action list draw: Polaris calls, the device's own,
 * the apps its own actions reach (Discord, media, streaming), the person's
 * custom actions, Polaris pages and system commands. Each one gets an icon.
 *
 * A plugin's own action lands under an app by its value, `device:<app>.<name>`
 * (`device:discord.mute`), so any plugin that names its actions that way is
 * sorted with no field of its own; one whose app is not known here stays with
 * the device's own.
 */

import type { DeviceActionOption } from "./plugin-actions";
import {
    actionStepsOf,
    PLUGIN_ACTIONS,
    type PluginSettingValue
} from "@polaris/core/device-plugins";
import {
    Ban,
    ChevronsLeft,
    ChevronsRight,
    CircleDot,
    CircleHelp,
    Clapperboard,
    Gauge,
    Hand,
    HeadphoneOff,
    Headphones,
    Layers,
    LayoutGrid,
    Lock,
    Mic,
    MicOff,
    MonitorUp,
    PhoneOff,
    Play,
    Power,
    Puzzle,
    Radio,
    SkipBack,
    SkipForward,
    Video,
    Volume1,
    VolumeX,
    Zap,
    type LucideIcon
} from "lucide-react";

export const NO_ACTION = "none";

/** The picker's list: `call.leave` reads as hang up, so it is offered once, as `call.hangup`. */
export const PICKABLE_ACTIONS = PLUGIN_ACTIONS.filter((action) => action !== "call.leave");

/** What one action is shown as in a picker: `call.leave` as hang up. */
export function actionPick(action: string): string {
    return action === "call.leave" ? "call.hangup" : action;
}

/** What an `action` setting's value is shown as in its picker: its first action, `call.leave` as hang up, nothing as "none". */
export function actionPickValue(value: PluginSettingValue): string {
    const first = actionStepsOf(value)[0];
    return first ? actionPick(first.action) : NO_ACTION;
}

/** The value an `action` setting keeps for what its picker shows. */
export function actionStoreValue(picked: string): string | null {
    return picked === NO_ACTION ? null : picked;
}

/** The categories, in the order they are drawn. */
export const ACTION_CATEGORIES = [
    "calls",
    "device",
    "discord",
    "media",
    "stream",
    "custom",
    "pages",
    "system",
    "missing"
] as const;

export type ActionCategoryId = (typeof ACTION_CATEGORIES)[number];

export interface ActionChoice {
    readonly value: string;
    readonly label: string;
    readonly category: ActionCategoryId;
    readonly icon: LucideIcon;
}

export interface ActionCategory {
    readonly id: ActionCategoryId;
    readonly items: readonly ActionChoice[];
}

/** The app a plugin's own action reaches, by the first part of its name. */
const APP_OF_DEVICE_ACTION: Readonly<Record<string, ActionCategoryId>> = {
    discord: "discord",
    media: "media",
    spotify: "media",
    stream: "stream",
    obs: "stream",
    streamlabs: "stream"
};

/** Where a plugin's own action (`device:...`) is listed. */
export function deviceActionCategory(value: string): ActionCategoryId {
    const name = value.includes(":") ? value.slice(value.indexOf(":") + 1) : value;
    const app = name.includes(".") ? name.slice(0, name.indexOf(".")).toLowerCase() : "";
    return APP_OF_DEVICE_ACTION[app] ?? "device";
}

const CALL_ICONS: Readonly<Record<string, LucideIcon>> = {
    "call.mic": Mic,
    "call.deafen": HeadphoneOff,
    "call.camera": Video,
    "call.share": MonitorUp,
    "call.hangup": PhoneOff,
    "call.leave": PhoneOff
};

/** Read in order: the first whose words are in the action's name gives its icon. */
const NAMED_ICONS: readonly [RegExp, LucideIcon][] = [
    [/(^|[.:])none$|nothing/, Ban],
    [/deafen/, HeadphoneOff],
    [/hold/, Hand],
    [/solo/, Headphones],
    [/preset/, Gauge],
    [/next.?scene|scene.?next/, ChevronsRight],
    [/previous.?scene|prev.?scene|scene.?prev/, ChevronsLeft],
    [/scene/, Clapperboard],
    [/page/, Layers],
    [/record/, CircleDot],
    [/play|pause/, Play],
    [/next/, SkipForward],
    [/previous|prev/, SkipBack],
    [/stream|live/, Radio],
    [/selected/, Volume1],
    [/lock/, Lock],
    [/sleep|shutdown|restart|power|sign.?out/, Power]
];

const CATEGORY_ICONS: Readonly<Record<ActionCategoryId, LucideIcon>> = {
    calls: Mic,
    device: Puzzle,
    discord: Zap,
    media: Play,
    stream: Radio,
    custom: Zap,
    pages: LayoutGrid,
    system: Power,
    missing: CircleHelp
};

/** The icon one action is drawn with, by what it does. */
export function actionIcon(value: string, category: ActionCategoryId): LucideIcon {
    const call = CALL_ICONS[value];
    if (call) return call;
    if (category === "custom") return Zap;
    if (category === "missing") return CircleHelp;
    const name = value.toLowerCase();
    // Muting in Discord is the microphone; muting anywhere else is a sound.
    if (/mute/.test(name) && !/selected/.test(name))
        return category === "discord" && !/source/.test(name) ? MicOff : VolumeX;
    return NAMED_ICONS.find(([pattern]) => pattern.test(name))?.[1] ?? CATEGORY_ICONS[category];
}

/** Where an option the desktop or the plugin offers is listed. */
function categoryOf(option: DeviceActionOption): ActionCategoryId {
    if (option.source === "custom") return "custom";
    if (option.source === "launcher")
        return option.value.startsWith("launcher:system:") ? "system" : "pages";
    return deviceActionCategory(option.value);
}

/**
 * Every pickable action, in categories, with the one the setting holds kept in
 * a category of its own when nothing offers it any more (a custom action
 * deleted since), so it is shown rather than silently swapped. `words` names
 * no action, the call actions and the missing one.
 */
export function actionCatalog(
    words: { none: string; call: (action: string) => string; missing: string },
    extra: readonly DeviceActionOption[],
    value: PluginSettingValue
): { none: ActionChoice; categories: ActionCategory[] } {
    const calls: ActionChoice[] = PICKABLE_ACTIONS.map((action) => ({
        value: action,
        label: words.call(action.slice("call.".length)),
        category: "calls",
        icon: actionIcon(action, "calls")
    }));
    const offered: ActionChoice[] = extra.map((option) => {
        const category = categoryOf(option);
        return {
            value: option.value,
            label: option.label,
            category,
            icon: actionIcon(option.value, category)
        };
    });
    const all = [...calls, ...offered];
    // Every step the setting runs is kept, even when nothing offers it any more.
    for (const step of actionStepsOf(value)) {
        const held = actionPick(step.action);
        if (!all.some((choice) => choice.value === held))
            all.push({ value: held, label: words.missing, category: "missing", icon: CircleHelp });
    }
    const categories = ACTION_CATEGORIES.map((id) => ({
        id,
        items: all.filter((choice) => choice.category === id)
    })).filter((category) => category.items.length > 0);
    return {
        none: { value: NO_ACTION, label: words.none, category: "device", icon: Ban },
        categories
    };
}
