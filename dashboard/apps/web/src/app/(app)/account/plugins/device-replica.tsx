"use client";

/**
 * A device's knobs and buttons drawn where they sit on the device, with the
 * actions beside it, the way Stream Deck and controller vendors edit a
 * controller: drag an action onto a knob's turn or press or onto a button,
 * drag one control onto another to swap them, or select a control and assign
 * from its picker or the list - drag is never the only way. The layout comes
 * from the manifest's groups (`dials`, `buttons`), so any plugin that declares
 * them gets it. Saving is the settings section's own: this only says what
 * changed.
 */

import { useCustomActions, useDeviceActionOptions, useStepRules } from "./plugin-actions";
import { actionGroups, IntegrationRow } from "./plugin-integrations";
import { actionPickValue, actionStoreValue, NO_ACTION, PICKABLE_ACTIONS } from "./action-catalog";
import { useActionCatalog } from "./action-picker";
import { appendBlock, appendStep, OPEN_STEP_RULES, type StepRules } from "./action-steps";
import { ActionCategoryMark } from "./action-marks";
import { Settings2, Volume2, type LucideIcon } from "lucide-react";
import { KnobPrograms } from "./knob-programs";
import * as programRules from "./device-programs";
import { declaresLook, ScreenPreview } from "./plugin-look";
import { Button, cn, Input, Select, settingType } from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { PluginLevels, PluginLive } from "@/lib/device-plugins-client";
import { useMemo, useState, type DragEvent, type ReactNode } from "react";
import {
    actionStepsOf,
    pluginGroupAnchor,
    pluginSettingAnchor,
    pluginText,
    type PluginManifest,
    type PluginSetting,
    type PluginSettingGroup,
    type PluginSettingValue
} from "@polaris/core/device-plugins";

type Words = ReturnType<typeof useTranslations<"account">>;
type PluginNote = NonNullable<PluginLive["notes"]>[number];
type Values = Record<string, PluginSettingValue>;
type Option = { value: string; label: string };

export { PICKABLE_ACTIONS, actionPickValue, actionStoreValue } from "./action-catalog";
const NONE = NO_ACTION;

function say(t: Words, key: string, values?: Record<string, string | number>): string {
    return (t as unknown as (key: string, values?: Record<string, string | number>) => string)(
        `plugins.${key}`,
        values
    );
}

/** Every action an `action` setting may pick, with the one it holds kept even when nothing knows it any more. */
export function actionOptions(
    t: Words,
    extra: readonly Option[],
    value: PluginSettingValue
): Option[] {
    const known: Option[] = [
        { value: NONE, label: say(t, "action.none") },
        ...PICKABLE_ACTIONS.map((action) => ({
            value: action,
            label: say(t, `action.${action.slice("call.".length)}`)
        })),
        ...extra
    ];
    const held = actionPickValue(value);
    // A custom action deleted since, or one this page has not heard of yet: shown, not silently swapped.
    return known.some((option) => option.value === held)
        ? known
        : [...known, { value: held, label: say(t, "action.missing") }];
}

type ChoiceSetting = Extract<PluginSetting, { kind: "choice" }>;
type ActionSetting = Extract<PluginSetting, { kind: "action" }>;
/** A control's part that holds a setting: a knob's turn or press, or a button. */
export type ReplicaSlot = ChoiceSetting | ActionSetting;

export interface ReplicaKnob {
    readonly turn: ChoiceSetting | null;
    readonly press: ActionSetting | null;
}

export interface ReplicaLayout {
    readonly dials: PluginSettingGroup | null;
    readonly buttonsGroup: PluginSettingGroup | null;
    readonly knobs: readonly ReplicaKnob[];
    readonly buttons: readonly ActionSetting[];
    /** What holding each button runs, beside it in order; null for a button that cannot be held. */
    readonly holds: readonly (ActionSetting | null)[];
}

/** A `buttons` group's action that runs when its button is held (`hold1`), not a button of its own. */
function isHold(setting: ActionSetting): boolean {
    return /^hold\d*$/i.test(setting.key);
}

/**
 * The device as the manifest declares it: each `dials` group's choices are
 * the knobs' turns and its actions their presses, paired in order (knob 1
 * turns with the first choice and is pressed with the first action), and a
 * `buttons` group's actions are the buttons, and its `hold<n>` actions what
 * holding each one runs, paired in order. Null when it declares neither,
 * so the page keeps its rows.
 */
export function replicaLayout(
    manifest: Pick<PluginManifest, "settings" | "groups">
): ReplicaLayout | null {
    const dials = manifest.groups.find((group) => group.look === "dials") ?? null;
    const buttonsGroup = manifest.groups.find((group) => group.look === "buttons") ?? null;
    if (!dials && !buttonsGroup) return null;
    const inGroup = (group: PluginSettingGroup | null) =>
        group ? manifest.settings.filter((setting) => setting.group === group.key) : [];
    const turns = inGroup(dials).filter(
        (setting): setting is ChoiceSetting => setting.kind === "choice"
    );
    const presses = inGroup(dials).filter(
        (setting): setting is ActionSetting => setting.kind === "action"
    );
    const knobs = Array.from({ length: Math.max(turns.length, presses.length) }, (_, index) => ({
        turn: turns[index] ?? null,
        press: presses[index] ?? null
    }));
    const actions = inGroup(buttonsGroup).filter(
        (setting): setting is ActionSetting => setting.kind === "action"
    );
    const buttons = actions.filter((setting) => !isHold(setting));
    const held = actions.filter(isHold);
    return {
        dials,
        buttonsGroup,
        knobs,
        buttons,
        holds: buttons.map((_, index) => held[index] ?? null)
    };
}

/** What is being dragged: an action from the list, or what a control holds. */
export type ReplicaDrag =
    | { readonly from: "library"; readonly kind: "choice" | "action"; readonly value: string }
    | { readonly from: "slot"; readonly key: string };

function fits(slot: ReplicaSlot, kind: "choice" | "action", value: string): boolean {
    if (slot.kind !== kind) return false;
    return slot.kind === "action" || slot.options.some((option) => option.value === value);
}

/**
 * The settings a drop changes, or null when it cannot land there: an action
 * from the list is added after what the control already runs (a control runs
 * a list of actions), or takes the place of all of it in `replace` mode, for
 * "Nothing", and where `rules` keep it from joining a single action (an action
 * that lasts while held, an app that keeps one action per control) - a list of
 * several it cannot join refuses the drop instead; a control dropped on
 * another of its kind swaps the two.
 */
export function replicaDrop(
    drag: ReplicaDrag,
    target: ReplicaSlot,
    slots: ReadonlyMap<string, ReplicaSlot>,
    values: Values,
    mode: "append" | "replace" = "append",
    rules: StepRules = OPEN_STEP_RULES
): Values | null {
    if (drag.from === "library") {
        if (!fits(target, drag.kind, drag.value)) return null;
        if (target.kind !== "action") return { [target.key]: drag.value };
        const held = values[target.key] ?? null;
        if (mode === "append" && drag.value !== NONE && actionStepsOf(held).length > 0) {
            if (appendBlock(held, rules) === "full") return null;
            const next = appendStep(held, drag.value, rules);
            if (next !== null) return { [target.key]: next };
            // A list the action cannot join is not thrown away by a drop meant to add to it.
            if (actionStepsOf(held).length > 1) return null;
        }
        return { [target.key]: actionStoreValue(drag.value) };
    }
    const source = slots.get(drag.key);
    if (!source || source.key === target.key || source.kind !== target.kind) return null;
    const mine = values[source.key] ?? null;
    const theirs = values[target.key] ?? null;
    if (source.kind === "choice" && target.kind === "choice") {
        const a = typeof mine === "string" ? mine : source.default;
        const b = typeof theirs === "string" ? theirs : target.default;
        if (!fits(target, "choice", a) || !fits(source, "choice", b)) return null;
        return { [source.key]: b, [target.key]: a };
    }
    return { [source.key]: theirs, [target.key]: mine };
}

const DRAG_TYPE = "application/x-polaris-device-action";

/** What `selected` holds while the screen is the part picked. */
const SCREEN = "@screen";
/** The groups that say how the screen looks and when it sleeps: edited by picking the screen. */
const SCREEN_GROUPS: readonly string[] = ["screen", "look"];
/** The groups that hold for every knob: edited from any knob's panel too. */
const KNOB_GROUPS: readonly string[] = ["turning"];

/** The settings an assigned device action reads: `device:preset2` reads `presetVolume`. */
function readBy(actions: readonly string[], settings: readonly PluginSetting[]): PluginSetting[] {
    const stems = actions.filter((action) => action.startsWith("device:")).map((action) => action.slice("device:".length).replace(/\d+$/, ""));
    return settings.filter((setting) => stems.some((stem) => stem.length > 3 && setting.key.startsWith(stem)));
}

/**
 * The layout with each control the device's current page moves elsewhere
 * (`slots`: `button1` -> `page2Button1`) swapped for that setting, when the
 * manifest has it and it is of the same kind; anything else stays.
 */
export function pagedLayout(
    layout: ReplicaLayout,
    manifest: Pick<PluginManifest, "settings">,
    slots: Readonly<Record<string, string>> | null
): ReplicaLayout {
    if (!slots || Object.keys(slots).length === 0) return layout;
    const swap = <T extends ReplicaSlot>(setting: T | null): T | null => {
        if (!setting || !Object.hasOwn(slots, setting.key)) return setting;
        const other = manifest.settings.find((candidate) => candidate.key === slots[setting.key]);
        return other && other.kind === setting.kind ? (other as T) : setting;
    };
    return {
        ...layout,
        knobs: layout.knobs.map((knob) => ({ turn: swap(knob.turn), press: swap(knob.press) })),
        buttons: layout.buttons.map((button) => swap(button) ?? button),
        holds: layout.holds.map((hold) => swap(hold))
    };
}

interface ReplicaProps {
    readonly manifest: PluginManifest;
    readonly layout: ReplicaLayout;
    readonly values: Values;
    /** What the device shows now, followed live; null before it shows anything. */
    readonly live?: PluginLive | null;
    /** What each channel plays now, while the page is seen. */
    readonly levels?: PluginLevels | null;
    /** The device's screen as the device draws it, while it runs. */
    readonly frame?: string | null;
    readonly locale: string;
    /** Several settings at once, saved together (a swap is two). */
    readonly onChange: (patch: Values) => void;
    /** The setting's own picker, as the settings section draws it (a knob's icon too). */
    readonly control: (setting: PluginSetting) => ReactNode;
    /** The group asked for by address: its first control, or the device's own panel, starts selected. */
    readonly focus?: string;
    /** Every stored value, all pages included: which apps the device's actions reach. */
    readonly stored: Values;
    /** What the running plugin says about a group now. */
    readonly note: (group: string) => PluginNote | null;
    /** The connection to Discord, drawn only where `used` or already connected. */
    readonly discord?: (used: boolean) => ReactNode;
}

/** The device with its controls in place, the actions to drag onto them, and the selected control's pickers. */
export function DeviceReplica({
    manifest,
    layout: declared,
    values,
    live = null,
    levels = null,
    frame = null,
    locale,
    onChange,
    control,
    focus,
    stored,
    note,
    discord
}: ReplicaProps) {
    const t = useTranslations("account");
    const page = live?.page ?? null;
    // The controls as the page the device is on has them: on the second, a button reads from its page-2 setting.
    const layout = useMemo(
        () => pagedLayout(declared, manifest, page?.slots ?? null),
        [declared, manifest, page?.slots]
    );
    const extra = useDeviceActionOptions();
    const custom = useCustomActions();
    const rules = useStepRules();
    const catalog = useActionCatalog(extra, null);
    const slots = useMemo(() => {
        const all = new Map<string, ReplicaSlot>();
        for (const knob of layout.knobs) {
            if (knob.turn) all.set(knob.turn.key, knob.turn);
            if (knob.press) all.set(knob.press.key, knob.press);
        }
        for (const button of layout.buttons) all.set(button.key, button);
        for (const hold of layout.holds) if (hold) all.set(hold.key, hold);
        return all;
    }, [layout]);
    // A search result that names one control (`#setting-<key>`) opens with it selected, so its pickers are the ones shown.
    // The group or setting the address names (`#group-<key>`, `#setting-<key>`): its panel opens.
    const [asked] = useState(() => {
        const id = typeof window === "undefined" ? "" : decodeURIComponent(window.location.hash.slice(1));
        const setting = manifest.settings.find((item) => pluginSettingAnchor(item.key) === id) ?? null;
        const group = setting?.group ?? manifest.groups.find((item) => pluginGroupAnchor(item.key) === id)?.key ?? focus ?? null;
        return { setting, group };
    });
    const [selected, setSelected] = useState<string | null>(() => {
        const { setting, group } = asked;
        const all = [...slots.values()];
        if (setting) {
            if (slots.has(setting.key)) return setting.key;
            const knob = /^(?:knob|dial)(\d)/.exec(setting.key);
            const turn = knob ? layout.knobs[Number(knob[1]) - 1]?.turn : null;
            if (turn) return turn.key;
        }
        const first = group ? all.find((slot) => slot.group === group)?.key : undefined;
        if (first) return first;
        return group ? SCREEN : (all[0]?.key ?? null);
    });
    const [drag, setDrag] = useState<ReplicaDrag | null>(null);
    const [over, setOver] = useState<string | null>(null);
    const [find, setFind] = useState("");

    // A control selected on the other page stays selected as this page's same control.
    const [moved, setMoved] = useState<Readonly<Record<string, string>>>({});
    if (page?.slots && Object.keys(page.slots).length > 0 && page.slots !== moved)
        setMoved(page.slots);
    const sameControl = (key: string) => {
        if (Object.hasOwn(moved, key)) return moved[key] ?? key;
        return Object.keys(moved).find((from) => moved[from] === key) ?? key;
    };
    const current = selected
        ? (slots.get(selected) ?? slots.get(sameControl(selected)) ?? null)
        : null;
    const labelOf = (setting: ReplicaSlot) => pluginText(setting.label, locale);
    /** One action's name, as the pickers list it. */
    const nameOf = (action: string): string => {
        const held = actionPickValue(action);
        return (
            actionOptions(t, extra, action).find((option) => option.value === held)?.label ?? held
        );
    };
    /** What a part holds, short: an action list as its first action and how many follow; `all` names every one. */
    const valueLabel = (setting: ReplicaSlot, all = false): string => {
        const value = values[setting.key] ?? null;
        if (setting.kind === "choice") {
            const held = typeof value === "string" ? value : setting.default;
            const option = setting.options.find((item) => item.value === held);
            return option ? pluginText(option.label, locale) : held;
        }
        const steps = actionStepsOf(value);
        if (steps.length === 0) return nameOf(NONE);
        if (all) return steps.map((step) => nameOf(step.action)).join(", ");
        const first = nameOf(steps[0]!.action);
        return steps.length > 1 ? `${first} +${steps.length - 1}` : first;
    };

    // What the device's action zone shows under each knob: a lit button's action, by name; nothing for one with none or one nobody knows.
    // A button that runs several actions shows the first one and how many follow.
    const actionNames = layout.buttons.map((button) => {
        const value = Object.hasOwn(values, button.key)
            ? (values[button.key] ?? null)
            : button.default;
        const steps = actionStepsOf(value);
        const held = actionPickValue(value);
        if (held === NONE) return "";
        const first =
            actionOptions(t, extra, held).find(
                (option) => option.value === held && option.label !== say(t, "action.missing")
            )?.label ?? "";
        return first && steps.length > 1 ? `${first} +${steps.length - 1}` : first;
    });

    const turnOptions = layout.knobs.find((knob) => knob.turn)?.turn?.options ?? [];
    const query = find.trim().toLowerCase();
    const matches = (label: string) => !query || label.toLowerCase().includes(query);
    // The same categories, logos and icons as every action picker on the page; Nothing first, on its own.
    const shelves: {
        key: string;
        title: string;
        mark: ReactNode;
        kind: "choice" | "action";
        items: { value: string; label: string; icon: LucideIcon }[];
    }[] = [
        {
            key: "volume",
            title: say(t, "replica.volume"),
            mark: <Volume2 aria-hidden className="size-4 shrink-0 text-muted-foreground" />,
            kind: "choice" as const,
            items: turnOptions.map((option) => ({
                value: option.value,
                label: pluginText(option.label, locale),
                icon: Volume2
            }))
        },
        { key: "none", title: "", mark: null, kind: "action" as const, items: [catalog.none] },
        ...catalog.categories
            .filter((category) => category.id !== "missing")
            .map((category) => ({
                key: category.id,
                title: catalog.title(category.id),
                mark: <ActionCategoryMark id={category.id} />,
                kind: "action" as const,
                items: [...category.items]
            }))
    ]
        .map((shelf) => ({
            ...shelf,
            items: shelf.items.filter((item) => matches(`${item.label} ${shelf.title}`))
        }))
        .filter((shelf) => shelf.items.length > 0);

    // The last action added after others, so the editor can offer to use it instead of them.
    const [added, setAdded] = useState<{ key: string; action: string } | null>(null);
    const [refused, setRefused] = useState<{ key: string; action: string } | null>(null);
    const land = (
        target: ReplicaSlot,
        what: ReplicaDrag | null,
        mode: "append" | "replace" = "append"
    ) => {
        if (!what) return false;
        const patch = replicaDrop(what, target, slots, values, mode, rules);
        if (!patch) {
            const replaceable =
                what.from === "library" &&
                mode === "append" &&
                replicaDrop(what, target, slots, values, "replace", rules) !== null;
            if (replaceable) setSelected(target.key);
            setRefused(replaceable ? { key: target.key, action: what.value } : null);
            return false;
        }
        onChange(patch);
        setRefused(null);
        setSelected(target.key);
        const before = actionStepsOf(values[target.key] ?? null).length;
        const appended =
            what.from === "library" &&
            target.kind === "action" &&
            before > 0 &&
            actionStepsOf(patch[target.key] ?? null).length > before;
        setAdded(appended ? { key: target.key, action: what.value } : null);
        return true;
    };
    const targetProps = (slot: ReplicaSlot) => {
        const can =
            drag !== null &&
            (replicaDrop(drag, slot, slots, values, "append", rules) !== null ||
                replicaDrop(drag, slot, slots, values, "replace", rules) !== null);
        return {
            can,
            onDragOver: (event: DragEvent) => {
                if (!can) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = drag?.from === "slot" ? "move" : "copy";
                setOver(slot.key);
            },
            onDragLeave: () => setOver((key) => (key === slot.key ? null : key)),
            onDrop: (event: DragEvent) => {
                event.preventDefault();
                // Alt takes the place of what the control ran, for somebody who wants that.
                land(slot, drag, event.altKey ? "replace" : "append");
                setDrag(null);
                setOver(null);
            }
        };
    };
    const startDrag = (what: ReplicaDrag) => (event: DragEvent) => {
        event.dataTransfer.effectAllowed = what.from === "slot" ? "move" : "copy";
        // Firefox starts a drag only once something is set.
        event.dataTransfer.setData(DRAG_TYPE, JSON.stringify(what));
        setDrag(what);
    };
    const endDrag = () => {
        setDrag(null);
        setOver(null);
    };

    const slotButton = (
        slot: ReplicaSlot,
        shape: "ring" | "cap" | "key",
        caption: string,
        hold: ActionSetting | null = null
    ) => {
        const target = targetProps(slot);
        const value = values[slot.key] ?? null;
        const lit = slot.kind === "action" ? value !== null && value !== NONE : true;
        const holding =
            hold && actionPickValue(values[hold.key] ?? null) !== NONE ? valueLabel(hold) : null;
        const said = say(t, "replica.holds", {
            name: labelOf(slot),
            value: valueLabel(slot, true)
        });
        const selectedHere =
            current?.key === slot.key || (hold !== null && current?.key === hold.key);
        return (
            <button
                key={slot.key}
                id={pluginSettingAnchor(slot.key)}
                type="button"
                draggable
                aria-pressed={current?.key === slot.key}
                aria-label={said}
                title={
                    holding ? `${said}\n${say(t, "replica.whenHeld", { value: holding })}` : said
                }
                onClick={() => setSelected(slot.key)}
                onDragStart={startDrag({ from: "slot", key: slot.key })}
                onDragEnd={endDrag}
                onDragOver={target.onDragOver}
                onDragLeave={target.onDragLeave}
                onDrop={target.onDrop}
                className={cn(
                    "relative flex min-w-0 scroll-mt-24 cursor-grab flex-col items-center justify-center gap-0.5 border-2 text-center outline-none transition-[color,background-color,border-color,box-shadow,transform] focus-visible:ring-2 focus-visible:ring-ring active:translate-y-px",
                    // Drawn like the hardware: a raised knob with its pointer mark, a rubber cap, a key with depth.
                    shape === "ring" &&
                        "aspect-square w-full max-w-24 rounded-full bg-gradient-to-b from-background to-muted p-2 shadow-[inset_0_-4px_8px_rgba(0,0,0,0.18),0_3px_6px_rgba(0,0,0,0.25)]",
                    shape === "cap" &&
                        "w-full max-w-24 rounded-full px-2 py-1 shadow-[0_2px_3px_rgba(0,0,0,0.2)]",
                    shape === "key" &&
                        "aspect-[4/3] w-full max-w-24 rounded-lg p-2 shadow-[0_4px_0_0_rgba(0,0,0,0.22)]",
                    shape !== "ring" &&
                        (lit ? "border-primary bg-primary/15" : "border-border bg-background"),
                    shape === "ring" && "border-border",
                    selectedHere && "border-foreground ring-2 ring-primary",
                    target.can && "border-dashed border-primary",
                    over === slot.key && "bg-primary/25"
                )}
            >
                {shape === "ring" ? (
                    <span
                        aria-hidden
                        className="absolute top-1 h-2 w-0.5 rounded-full bg-foreground/50"
                    />
                ) : null}
                <span
                    className={cn(settingType.small, "max-w-full truncate text-foreground-subtle")}
                    title={caption}
                >
                    {caption}
                </span>
                <span className={cn(settingType.small, "max-w-full truncate font-medium")}>
                    {valueLabel(slot)}
                </span>
                {/* What holding it runs, also where a search for it lands. */}
                {hold ? (
                    <span
                        id={pluginSettingAnchor(hold.key)}
                        className={cn(
                            settingType.small,
                            "max-w-full scroll-mt-24 truncate text-foreground-subtle",
                            !holding && "sr-only"
                        )}
                    >
                        {holding ? say(t, "replica.whenHeld", { value: holding }) : labelOf(hold)}
                    </span>
                ) : null}
            </button>
        );
    };

    // The control the selected part belongs to: every setting of it is edited together, beside the device.
    const knobIndex = current
        ? layout.knobs.findIndex(
              (item) => item.turn?.key === current.key || item.press?.key === current.key
          )
        : -1;
    const buttonIndex = current
        ? layout.buttons.findIndex(
              (button, index) =>
                  button.key === current.key || layout.holds[index]?.key === current.key
          )
        : -1;
    const knobOwn = (index: number) => [
        `knob${index + 1}Image`,
        `knob${index + 1}OffImage`,
        `knob${index + 1}Name`
    ];
    const knob = knobIndex === -1 ? null : (layout.knobs[knobIndex] ?? null);
    const button = buttonIndex === -1 ? null : (layout.buttons[buttonIndex] ?? null);
    const parts: ReplicaSlot[] = knob
        ? [knob.turn, knob.press].filter((part): part is ReplicaSlot => part !== null)
        : button
          ? [button, layout.holds[buttonIndex] ?? null].filter(
                (part): part is ActionSetting => part !== null
            )
          : [];
    const extras =
        knobIndex === -1
            ? []
            : knobOwn(knobIndex).flatMap(
                  (key) => manifest.settings.find((setting) => setting.key === key) ?? []
              );
    const controlTitle = knob ? labelOf((knob.turn ?? knob.press)!) : button ? labelOf(button) : "";

    // The device's own panel: every setting that belongs to no one control, by group, the screen's first.
    const everyKnobOwn = new Set(layout.knobs.flatMap((_, index) => knobOwn(index)));
    const appGroups = new Set((manifest.actions ?? []).flatMap((action) => action.group ?? []));
    const onControls = [layout.dials?.key, layout.buttonsGroup?.key];
    const rows = manifest.groups.filter((group) => !onControls.includes(group.key));
    const inGroup = (key: string) => manifest.settings.filter((setting) => setting.group === key && !everyKnobOwn.has(setting.key));
    const screenFirst = (key: string) => (SCREEN_GROUPS.includes(key) ? 0 : 1);
    const deviceSections = rows
        .filter((group) => !appGroups.has(group.key))
        .map((group) => ({ group, settings: inGroup(group.key) }))
        .filter((section) => section.settings.length > 0)
        .sort((a, b) => screenFirst(a.group.key) - screenFirst(b.group.key));
    const pickable = deviceSections.length > 0 || rows.some((group) => appGroups.has(group.key));
    const onScreen = selected === SCREEN && pickable;

    // Games, a category or "Programs I pick" on a knob's turn: the programs it controls are listed and edited right here.
    const knobAction = knob?.turn
        ? typeof values[knob.turn.key] === "string"
            ? String(values[knob.turn.key])
            : String(knob.turn.default ?? "")
        : "";
    const programScope = knob?.turn ? programRules.scopeFor(knobAction, knobIndex) : null;
    // A knob on a Polaris device: which one, picked right under what the knob turns.
    const dialSetting =
        knobAction === "polaris"
            ? (manifest.settings.find((setting) => setting.key === `dial${knobIndex + 1}`) ?? null)
            : null;
    const programsSetting =
        manifest.settings.find(
            (setting) => setting.key === "programs" && setting.kind === "text"
        ) ?? null;

    const swapWith = current
        ? [...slots.values()].filter(
              (other) =>
                  replicaDrop({ from: "slot", key: current.key }, other, slots, values) !== null
          )
        : [];
    const libraryTarget = onScreen ? null : current;

    /** One setting of the picked control, named above its picker; a part the list can fill is picked by its name. */
    const field = (setting: PluginSetting, body: ReactNode, pick?: () => void, picked = false) => (
        <div key={setting.key} id={slots.has(setting.key) ? undefined : pluginSettingAnchor(setting.key)} className="flex min-w-0 scroll-mt-24 flex-col gap-1.5">
            {pick ? (
                <button
                    type="button"
                    aria-pressed={picked}
                    onClick={pick}
                    title={say(t, "replica.target")}
                    className={cn(
                        settingType.small,
                        "flex min-w-0 items-center gap-1.5 self-start rounded-sm text-start outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        picked
                            ? "font-medium text-foreground"
                            : "text-foreground-subtle hover:text-foreground"
                    )}
                >
                    <span
                        aria-hidden
                        className={cn(
                            "size-2 shrink-0 rounded-full border",
                            picked ? "border-primary bg-primary" : "border-border"
                        )}
                    />
                    <span className="min-w-0 truncate" title={pluginText(setting.label, locale)}>
                        {pluginText(setting.label, locale)}
                    </span>
                </button>
            ) : (
                <p
                    className={cn(settingType.small, "truncate text-foreground-subtle")}
                    title={pluginText(setting.label, locale)}
                >
                    {pluginText(setting.label, locale)}
                </p>
            )}
            {body}
            {setting.hint && !slots.has(setting.key) ? <p className={settingType.hint}>{pluginText(setting.hint, locale)}</p> : null}
        </div>
    );

    // The apps the assigned actions reach: all of them on the device's panel, the picked control's own on its panel.
    const actionSettings = manifest.settings.filter((setting) => setting.kind === "action");
    const assigned = Object.entries({ ...Object.fromEntries(actionSettings.map((setting) => [setting.key, setting.default as PluginSettingValue])), ...stored })
        .filter(([key]) => actionSettings.some((setting) => setting.key === key.split("@")[0]))
        .map(([, value]) => value);
    const own = parts.filter((part) => part.kind === "action").map((part) => values[part.key] ?? null);
    const usedHere = actionGroups(manifest, own, custom);
    const usedAnywhere = actionGroups(manifest, assigned, custom);

    /** An app's line: drawn when an action needs it, when something is already set, or when asked for. */
    const app = (key: string, used: boolean) => {
        const group = rows.find((item) => item.key === key);
        if (!group) return null;
        const settings = inGroup(key);
        const set = settings.some((setting) => (values[setting.key] ?? setting.default) !== setting.default);
        const wanted = asked.group === key;
        if (!used && !set && !wanted) return null;
        const picker = settings.find((setting): setting is ChoiceSetting => setting.kind === "choice");
        const picked = picker ? (typeof values[picker.key] === "string" ? String(values[picker.key]) : picker.default) : null;
        const option = picker?.options.find((item) => item.value === picked);
        const said = note(key);
        return (
            <IntegrationRow
                key={key}
                anchor={pluginGroupAnchor(key)}
                name={option ? pluginText(option.label, locale) : pluginText(group.label, locale)}
                status={said ? said.text : say(t, set ? "apps.set" : "apps.notSet")}
                action={say(t, set ? "apps.manage" : "apps.connect")}
                startOpen={wanted}
            >
                {settings.map((setting) => field(setting, control(setting)))}
            </IntegrationRow>
        );
    };
    // Device-wide settings that change what this control does.
    const shared = knob ? deviceSections.filter((section) => KNOB_GROUPS.includes(section.group.key)).flatMap((section) => section.settings) : [];
    const read = readBy(
        own.flatMap((value) => actionStepsOf(value).map((step) => step.action)),
        deviceSections.filter((section) => !SCREEN_GROUPS.includes(section.group.key)).flatMap((section) => section.settings)
    ).filter((setting) => !shared.includes(setting));

    return (
        <section className="flex min-w-0 flex-col gap-3" aria-label={manifest.name}>
            <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1fr)_16rem]">
                <div className="flex min-w-0 flex-col gap-4">
                    <div className="mx-auto flex w-full min-w-0 max-w-xl flex-col items-center gap-4 rounded-[2rem] border-2 border-border bg-gradient-to-b from-muted to-muted/70 p-4 shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_10px_24px_rgba(0,0,0,0.18)] sm:p-6">
                        <div
                            role={pickable ? "button" : undefined}
                            tabIndex={pickable ? 0 : undefined}
                            aria-pressed={pickable ? onScreen : undefined}
                            aria-label={pickable ? say(t, "replica.screen") : undefined}
                            title={pickable ? say(t, "replica.screen") : undefined}
                            onClick={pickable ? () => setSelected(SCREEN) : undefined}
                            onKeyDown={(event) => {
                                if (!pickable || (event.key !== "Enter" && event.key !== " "))
                                    return;
                                event.preventDefault();
                                setSelected(SCREEN);
                            }}
                            className={cn(
                                "flex w-full min-w-0 justify-center rounded-lg outline-none ring-offset-2 ring-offset-muted focus-visible:ring-2 focus-visible:ring-ring",
                                pickable && "cursor-pointer",
                                onScreen && "ring-2 ring-foreground"
                            )}
                        >
                            {declaresLook(manifest) ? (
                                <ScreenPreview
                                    manifest={manifest}
                                    values={values}
                                    names={layout.knobs.map((item) =>
                                        item.turn ? valueLabel(item.turn) : ""
                                    )}
                                    actions={actionNames}
                                    live={live}
                                    levels={levels}
                                    frame={frame}
                                />
                            ) : (
                                <div
                                    aria-hidden
                                    className="aspect-[480/272] w-3/5 max-w-64 rounded-md border-2 border-border bg-foreground/85"
                                />
                            )}
                        </div>
                        {pickable ? (
                            <Button type="button" size="sm" variant="secondary" aria-pressed={onScreen} onClick={() => setSelected(SCREEN)}>
                                <Settings2 aria-hidden className="size-4 shrink-0" />
                                {say(t, "replica.device")}
                            </Button>
                        ) : null}
                        {page ? (
                            <p
                                className={cn(settingType.small, "text-foreground-subtle")}
                                aria-live="polite"
                            >
                                {say(t, "replica.page", {
                                    index: page.index + 1,
                                    count: page.count
                                })}
                            </p>
                        ) : null}
                        {layout.knobs.length > 0 && layout.dials ? (
                            <div
                                id={pluginGroupAnchor(layout.dials.key)}
                                role="region"
                                aria-label={pluginText(layout.dials.label, locale)}
                                className="grid w-full min-w-0 scroll-mt-24 grid-cols-4 gap-2 sm:gap-4"
                            >
                                {layout.knobs.map((item, index) => (
                                    <div
                                        key={index}
                                        className="flex min-w-0 flex-col items-center gap-2"
                                    >
                                        {item.turn
                                            ? slotButton(item.turn, "ring", labelOf(item.turn))
                                            : null}
                                        {item.press
                                            ? slotButton(item.press, "cap", say(t, "replica.press"))
                                            : null}
                                    </div>
                                ))}
                            </div>
                        ) : null}
                        {layout.buttons.length > 0 && layout.buttonsGroup ? (
                            <div
                                id={pluginGroupAnchor(layout.buttonsGroup.key)}
                                role="region"
                                aria-label={pluginText(layout.buttonsGroup.label, locale)}
                                className="grid w-full min-w-0 scroll-mt-24 grid-cols-4 gap-2 sm:gap-4"
                            >
                                {layout.buttons.map((item, index) => (
                                    <div key={item.key} className="flex min-w-0 justify-center">
                                        {slotButton(
                                            item,
                                            "key",
                                            labelOf(item),
                                            layout.holds[index] ?? null
                                        )}
                                    </div>
                                ))}
                            </div>
                        ) : null}
                    </div>
                    {onScreen ? (
                        <div className="flex min-w-0 flex-col gap-4 rounded-md border border-border p-3">
                            <div className="min-w-0">
                                <p className={cn(settingType.title, "truncate font-medium")}>{say(t, "replica.device")}</p>
                                <p className={settingType.hint}>{say(t, "replica.about.device")}</p>
                            </div>
                            {deviceSections.map(({ group, settings }) => {
                                const said = note(group.key);
                                return (
                                    <section key={group.key} id={pluginGroupAnchor(group.key)} aria-label={pluginText(group.label, locale)} className="flex min-w-0 scroll-mt-24 flex-col gap-2 border-t border-border pt-3">
                                        <h4 className="truncate text-sm font-medium">{pluginText(group.label, locale)}</h4>
                                        {said ? <p role="status" className={settingType.hint}>{said.text}</p> : null}
                                        <div className="grid min-w-0 items-start gap-3 sm:grid-cols-2">{settings.map((setting) => field(setting, control(setting)))}</div>
                                    </section>
                                );
                            })}
                            {rows.filter((group) => appGroups.has(group.key)).map((group) => app(group.key, usedAnywhere.has(group.key)))}
                            {discord?.(usedAnywhere.has("discord"))}
                        </div>
                    ) : current ? (
                        <div
                            className="flex min-w-0 flex-col gap-3 rounded-md border border-border p-3"
                            aria-live="polite"
                        >
                            <div className="min-w-0">
                                <p
                                    className={cn(settingType.title, "truncate font-medium")}
                                    title={controlTitle || labelOf(current)}
                                >
                                    {controlTitle || labelOf(current)}
                                </p>
                                <p className={settingType.hint}>{say(t, knob ? "replica.about.knob" : "replica.about.button")}</p>
                                {current.hint ? (
                                    <p className={settingType.hint}>
                                        {pluginText(current.hint, locale)}
                                    </p>
                                ) : null}
                            </div>
                            {(parts.length > 0 ? parts : [current]).map((part) =>
                                field(
                                    part,
                                    <div className="flex min-w-0 flex-wrap items-center gap-3">
                                        <div className="min-w-0 flex-1 basis-48">
                                            {control(part)}
                                        </div>
                                        {part.key === current.key && swapWith.length > 0 ? (
                                            <Select
                                                value=""
                                                placeholder={say(t, "replica.swap")}
                                                aria-label={say(t, "replica.swap")}
                                                className="w-full sm:w-48"
                                                onValueChange={(key) => {
                                                    const other = slots.get(key);
                                                    if (other)
                                                        land(other, {
                                                            from: "slot",
                                                            key: current.key
                                                        });
                                                }}
                                                options={swapWith.map((other) => ({
                                                    value: other.key,
                                                    label: labelOf(other)
                                                }))}
                                            />
                                        ) : null}
                                    </div>,
                                    parts.length > 1 ? () => setSelected(part.key) : undefined,
                                    part.key === current.key
                                )
                            )}
                            {added &&
                            current.kind === "action" &&
                            added.key === current.key &&
                            actionStepsOf(values[current.key] ?? null).at(-1)?.action ===
                                added.action ? (
                                <p
                                    role="status"
                                    className={cn(
                                        settingType.small,
                                        "flex min-w-0 flex-wrap items-center gap-x-2 text-foreground-subtle"
                                    )}
                                >
                                    <span className="min-w-0">
                                        {say(t, "replica.added", {
                                            name: nameOf(added.action),
                                            control: labelOf(current)
                                        })}
                                    </span>
                                    <button
                                        type="button"
                                        onClick={() => {
                                            onChange({
                                                [current.key]: actionStoreValue(added.action)
                                            });
                                            setAdded(null);
                                        }}
                                        className="rounded-sm text-foreground underline outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                    >
                                        {say(t, "replica.replaceInstead")}
                                    </button>
                                </p>
                            ) : null}
                            {refused && current.kind === "action" && refused.key === current.key ? (
                                <p
                                    role="status"
                                    className={cn(
                                        settingType.small,
                                        "flex min-w-0 flex-wrap items-center gap-x-2 text-foreground-subtle"
                                    )}
                                >
                                    <span className="min-w-0">
                                        {say(t, "replica.refused", {
                                            name: nameOf(refused.action),
                                            control: labelOf(current)
                                        })}
                                    </span>
                                    <button
                                        type="button"
                                        onClick={() =>
                                            land(
                                                current,
                                                {
                                                    from: "library",
                                                    kind: "action",
                                                    value: refused.action
                                                },
                                                "replace"
                                            )
                                        }
                                        className="rounded-sm text-foreground underline outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                    >
                                        {say(t, "replica.replaceInstead")}
                                    </button>
                                </p>
                            ) : null}
                            {extras.length > 0 ? (
                                <div className="grid min-w-0 gap-3 sm:grid-cols-2">
                                    {extras.map((setting) => field(setting, control(setting)))}
                                </div>
                            ) : null}
                            {dialSetting ? field(dialSetting, control(dialSetting)) : null}
                            {programScope && programsSetting ? (
                                <KnobPrograms
                                    scope={programScope}
                                    text={
                                        typeof values.programs === "string"
                                            ? values.programs
                                            : String(programsSetting.default ?? "")
                                    }
                                    live={live}
                                    limit={
                                        programsSetting.kind === "text"
                                            ? programsSetting.maxLength
                                            : undefined
                                    }
                                    onChange={(text) => onChange({ programs: text })}
                                />
                            ) : null}
                            {read.map((setting) => field(setting, control(setting)))}
                            {shared.length > 0 ? (
                                <section aria-label={say(t, "replica.allKnobs")} className="flex min-w-0 flex-col gap-2 border-t border-border pt-3">
                                    <h4 className="truncate text-sm font-medium">{say(t, "replica.allKnobs")}</h4>
                                    <div className="grid min-w-0 items-start gap-3 sm:grid-cols-2">{shared.map((setting) => field(setting, control(setting)))}</div>
                                </section>
                            ) : null}
                            {[...usedHere].map((key) => app(key, true))}
                            {usedHere.has("discord") ? discord?.(true) : null}
                        </div>
                    ) : null}
                </div>
                <aside
                    className="flex min-w-0 flex-col gap-2"
                    aria-label={say(t, "replica.library")}
                >
                    <div className="min-w-0">
                        <h3 className="truncate text-sm font-medium">
                            {say(t, "replica.library")}
                        </h3>
                        <p className={settingType.hint}>{say(t, "replica.libraryHint")}</p>
                    </div>
                    <Input
                        value={find}
                        onChange={(event) => setFind(event.target.value)}
                        placeholder={say(t, "replica.find")}
                        aria-label={say(t, "replica.find")}
                    />
                    <div className="flex max-h-96 min-w-0 flex-col gap-3 overflow-y-auto overscroll-contain">
                        {shelves.length === 0 ? (
                            <p className={cn(settingType.body, "text-muted-foreground")}>
                                {say(t, "replica.noMatch")}
                            </p>
                        ) : null}
                        {shelves.map((shelf) => (
                            <div
                                key={shelf.key}
                                role="group"
                                aria-label={shelf.title || undefined}
                                className="flex min-w-0 flex-col gap-1"
                            >
                                {shelf.title ? (
                                    <p
                                        aria-hidden
                                        className={cn(
                                            settingType.small,
                                            "flex min-w-0 items-center gap-2 text-foreground-subtle"
                                        )}
                                    >
                                        {shelf.mark}
                                        <span className="min-w-0 truncate" title={shelf.title}>
                                            {shelf.title}
                                        </span>
                                    </p>
                                ) : null}
                                <ul className="flex min-w-0 flex-col gap-1">
                                    {shelf.items.map((item) => {
                                        const usable =
                                            libraryTarget !== null &&
                                            fits(libraryTarget, shelf.kind, item.value);
                                        return (
                                            <li key={item.value} className="min-w-0">
                                                <button
                                                    type="button"
                                                    draggable
                                                    aria-disabled={!usable}
                                                    title={item.label}
                                                    onClick={(event) => {
                                                        if (usable && libraryTarget)
                                                            land(
                                                                libraryTarget,
                                                                {
                                                                    from: "library",
                                                                    kind: shelf.kind,
                                                                    value: item.value
                                                                },
                                                                event.altKey ? "replace" : "append"
                                                            );
                                                    }}
                                                    onDragStart={startDrag({
                                                        from: "library",
                                                        kind: shelf.kind,
                                                        value: item.value
                                                    })}
                                                    onDragEnd={endDrag}
                                                    className={cn(
                                                        settingType.body,
                                                        "flex w-full min-w-0 cursor-grab items-center gap-2 rounded-md border border-border bg-background px-2 py-1.5 text-start outline-none transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring",
                                                        !usable && "text-muted-foreground"
                                                    )}
                                                >
                                                    <item.icon
                                                        aria-hidden
                                                        className="size-4 shrink-0 text-muted-foreground"
                                                    />
                                                    <span className="min-w-0 truncate">
                                                        {item.label}
                                                    </span>
                                                </button>
                                            </li>
                                        );
                                    })}
                                </ul>
                            </div>
                        ))}
                    </div>
                </aside>
            </div>
        </section>
    );
}
