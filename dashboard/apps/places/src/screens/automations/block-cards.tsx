"use client";

/**
 * The cards of a Places block - a trigger, a group of conditions, a step - that
 * the central automation editor draws for a Places node (see `node-fields.tsx`):
 * target pickers with sets, rooms and floors, the setting picker, sun, "for at
 * least" (`HeldFor`), ranges and "Triggered by".
 *
 * Checked as it is typed, against the same schema and the same device checks
 * the server runs, so a problem is said under the field it is about.
 */

import { useCameraPositions } from "../use-camera-positions";
import { AsyncSelect, Button, Select, Textarea, cn } from "@polaris/ui";
import type { AutomationOption } from "./actions";
import { loadOptions, useDevices } from "./device-select";
import * as flow from "@polaris/ui/automation";
import { usePlacesT } from "../use-places-t";
import { hostUi } from "@polaris/app-host/client";
import * as reported from "../../lib/reported-states";
import * as auto from "../../lib/automation-kinds";
import * as purposes from "../../lib/automation-purposes";
import * as words from "../../lib/automation-words";
import type { DeviceView } from "../../lib/device-kinds";
import * as fields from "./flow-fields";
import * as sun from "./sun-fields";
import { AddBlockButton } from "./add-block";
import { prefilledDefinition } from "../../lib/automation-prefill";
import { swap } from "@polaris/ui/automation-graph";

const { NoticeDeliveryFields } = hostUi.automationsNotice;

/** An automation while it is being edited: the input the server takes. */
export type Draft = auto.AutomationInput;

/** The three lists a block can be in. */
export type BlockRole = "trigger" | "group" | "step";
function conditionFor(kind: string, target?: DeviceView): auto.Condition {
    const purpose = kind.startsWith(purposes.PURPOSE_PREFIX)
        ? kind.slice(purposes.PURPOSE_PREFIX.length)
        : null;
    if (purpose !== null) {
        const made =
            target && purposes.isConditionPurpose(purpose)
                ? purposes.purposeCondition(purpose, target)
                : null;
        return made ?? auto.blankCondition("device");
    }
    const blank = auto.blankCondition(kind as auto.ConditionKind);
    return target ? auto.conditionOn(blank, target) : blank;
}

/** A block with its set changed: its devices, and how they count - which goes
 *  with the set when it is down to one device again. */
function setOf<T extends auto.Trigger | auto.Condition | auto.Step>(
    block: T,
    ids: readonly string[],
    count: auto.Behaviour | auto.Quantifier | undefined
): T {
    if (!("deviceId" in block)) return block;
    const next = { ...auto.withTargets(block, ids) } as Record<string, unknown>;
    // A device step tells every device, so it has nothing to count by.
    if ("do" in block) return next as T;
    const field =
        block.kind === "device" || block.kind === "reading" || block.kind === "wait"
            ? "quantifier"
            : "behaviour";
    delete next[field];
    if (ids.length > 1 && count) next[field] = count;
    return next as T;
}

/** A block's own name, note and switch, kept when the Watch picker turns it into
 *  the other kind - picking the temperature is not starting the block over. */
function baseOf(block: { alias?: string; note?: string; enabled?: boolean }) {
    return {
        ...(block.alias !== undefined ? { alias: block.alias } : {}),
        ...(block.note !== undefined ? { note: block.note } : {}),
        ...(block.enabled !== undefined ? { enabled: block.enabled } : {})
    };
}

/** The engine's comparison: a sensor's words come in whatever case it sends. */
function sameWord(a: string, b: string): boolean {
    return a !== "" && a.trim().toLowerCase() === b.trim().toLowerCase();
}

/** A new automation as a template starts it. */
export function startingDraft(
    template: string | null,
    device: DeviceView | undefined,
    placeId: string,
    timeZone: string,
    t: ReturnType<typeof usePlacesT>,
    /** A camera it was started from, where it was. */
    cameraId: string | null = null
): Draft {
    const base = { enabled: true, placeId };
    if (template === "autoOff") {
        const planned = device ? auto.autoOffDefinition(device, 30, timeZone) : null;
        return {
            ...base,
            name: device
                ? words.autoOffName(device, 30, t)
                : t("automations.templates.autoOff.title"),
            definition: planned ?? {
                timeZone,
                triggers: [
                    {
                        ...(auto.blankTrigger("stays") as Extract<auto.Trigger, { kind: "stays" }>),
                        is: "on"
                    }
                ],
                conditions: { match: "all", groups: [] },
                actions: [auto.blankStep("device")]
            }
        };
    }
    if (template === "schedule") {
        return {
            ...base,
            name: t("automations.templates.schedule.title"),
            definition: auto.scheduleDefinition(
                device?.id ?? "",
                "07:00",
                "23:00",
                [...auto.WEEKDAYS],
                timeZone
            )
        };
    }
    if (template === "mirror") {
        return {
            ...base,
            name: t("automations.templates.mirror.title"),
            definition: auto.mirrorDefinition(device ? [device.id] : [], timeZone)
        };
    }
    if (template === "follow") {
        return {
            ...base,
            name: t("automations.templates.follow.title"),
            definition: auto.followDefinition(timeZone)
        };
    }
    // Started from one device or camera: that thing is already in it.
    return {
        ...base,
        name: device?.name ?? "",
        definition: prefilledDefinition({ deviceId: device?.id, cameraId }, timeZone)
    };
}

export function TriggerCard({
    trigger,
    number,
    path,
    byId,
    disabled,
    plain,
    onChange,
    onRemove,
    onUp,
    onDown
}: {
    trigger: auto.Trigger;
    /** Its position, shown while a "Triggered by" condition names triggers. */
    number?: number;
    path: (string | number)[];
    byId: ReadonlyMap<string, DeviceView>;
    disabled: boolean;
    plain?: boolean;
    onChange: (trigger: auto.Trigger) => void;
    onRemove: () => void;
    onUp?: () => void;
    onDown?: () => void;
}) {
    const t = usePlacesT();
    const device = "deviceId" in trigger ? byId.get(trigger.deviceId) : undefined;
    const pickDevice = (next: DeviceView) => {
        if (!("deviceId" in trigger)) return;
        onChange(auto.triggerOn(trigger, next));
    };
    return (
        <flow.NodeCard
            plain={plain}
            number={number}
            numberLabel={
                number !== undefined
                    ? t("automations.fields.triggerPosition", { number })
                    : undefined
            }
            kind={
                <flow.KindPicker
                    value={trigger.kind}
                    kinds={auto.TRIGGER_KINDS}
                    label={t("automations.editor.triggerKind")}
                    text={(kind) => words.triggerKindText(kind, t)}
                    disabled={disabled}
                    onChange={(kind) => onChange({ ...auto.blankTrigger(kind), id: trigger.id })}
                />
            }
            disabled={disabled}
            onRemove={onRemove}
            onUp={onUp}
            onDown={onDown}
            removeLabel={t("automations.editor.remove")}
            upLabel={t("automations.editor.up")}
            downLabel={t("automations.editor.down")}
        >
            {trigger.kind === "time" && (
                <>
                    <fields.ClockField
                        label={t("automations.fields.at")}
                        path={path}
                        field="at"
                        value={trigger.at}
                        disabled={disabled}
                        onChange={(at) => onChange({ ...trigger, at })}
                    />
                    <fields.DaysPicker
                        path={path}
                        days={trigger.days}
                        disabled={disabled}
                        onChange={(days) => onChange({ ...trigger, days })}
                    />
                </>
            )}
            {trigger.kind === "interval" && (
                <fields.DurationField
                    label={t("automations.fields.every")}
                    path={path}
                    field="minutes"
                    stored="minutes"
                    value={trigger.minutes}
                    disabled={disabled}
                    onChange={(minutes) => onChange({ ...trigger, minutes })}
                />
            )}
            {trigger.kind === "sun" && (
                <sun.SunTriggerFields
                    trigger={trigger}
                    path={path}
                    disabled={disabled}
                    onChange={onChange}
                />
            )}
            {trigger.kind === "manual" && (
                <p className="text-xs text-muted-foreground sm:col-span-2">
                    {t("automations.fields.manualHint")}
                </p>
            )}
            {(trigger.kind === "change" || trigger.kind === "stays") && (
                <>
                    <fields.DevicePicker
                        label={t("automations.fields.device")}
                        filter="watchable"
                        value={trigger.deviceId}
                        path={path}
                        disabled={disabled}
                        empty={t("automations.fields.noDevices")}
                        onChange={pickDevice}
                    />
                    <fields.PlaceTargetField
                        block={trigger}
                        role="trigger"
                        path={path}
                        disabled={disabled}
                        onChange={onChange}
                    />
                    {!fields.placeValue(trigger) && (
                        <fields.TargetSetField
                            ids={auto.deviceTargets(trigger)}
                            filter="watchable"
                            first={device}
                            role="trigger"
                            count={trigger.behaviour}
                            path={path}
                            disabled={disabled}
                            onChange={(ids, count) => onChange(setOf(trigger, ids, count))}
                        />
                    )}
                    {device && trigger.kind === "change" && (
                        <fields.WatchPicker
                            device={device}
                            value={{ attribute: trigger.attribute }}
                            path={path}
                            disabled={disabled}
                            onChange={(choice) =>
                                onChange(
                                    "figure" in choice
                                        ? {
                                              ...baseOf(trigger),
                                              id: trigger.id,
                                              kind: "threshold",
                                              deviceId: trigger.deviceId,
                                              direction: "above",
                                              value: Number.NaN,
                                              ...(choice.figure ? { measure: choice.figure } : {})
                                          }
                                        : {
                                              ...trigger,
                                              attribute: choice.attribute,
                                              from: "",
                                              // A yes-or-no state is watched
                                              // for turning on unless said.
                                              to: reported.isFlag(choice.attribute) ? "yes" : ""
                                          }
                                )
                            }
                        />
                    )}
                    {device && trigger.kind === "stays" && (
                        <fields.AttributePicker
                            kind={device.kind}
                            device={device}
                            value={trigger.attribute}
                            path={path}
                            disabled={disabled}
                            onChange={(attribute) => onChange({ ...trigger, attribute, is: "" })}
                        />
                    )}
                </>
            )}
            {trigger.kind === "change" && (
                <>
                    <fields.ValuePicker
                        device={device}
                        attribute={trigger.attribute}
                        value={sameWord(trigger.from, trigger.to) ? "" : trigger.from}
                        field="from"
                        path={path}
                        label={t("automations.fields.from")}
                        allowAny
                        except={trigger.to}
                        disabled={disabled}
                        onChange={(from) => onChange({ ...trigger, from })}
                    />
                    <fields.ValuePicker
                        device={device}
                        attribute={trigger.attribute}
                        value={trigger.to}
                        field="to"
                        path={path}
                        label={t("automations.fields.to")}
                        allowAny
                        disabled={disabled}
                        // Picking the state it was coming from as where it goes
                        // leaves "from" at any other value: never from X to X.
                        onChange={(to) =>
                            onChange({ ...trigger, to, from: sameWord(trigger.from, to) ? "" : trigger.from })
                        }
                    />
                    {device &&
                        trigger.to &&
                        sameWord(fields.currentValue(device, trigger.attribute), trigger.to) && (
                            <p className="text-xs text-muted-foreground sm:col-span-2">
                                {t("automations.fields.alreadyThere", {
                                    value: words.valueText(
                                        trigger.attribute,
                                        device.kind,
                                        trigger.to,
                                        t
                                    )
                                })}
                            </p>
                        )}
                    <HeldFor node={trigger} path={path} disabled={disabled} onChange={onChange} />
                </>
            )}
            {trigger.kind === "stays" && (
                <>
                    <fields.ValuePicker
                        device={device}
                        attribute={trigger.attribute}
                        value={trigger.is}
                        field="is"
                        path={path}
                        label={t("automations.fields.is")}
                        disabled={disabled}
                        onChange={(is) => onChange({ ...trigger, is })}
                    />
                    <fields.DurationField
                        label={t("automations.fields.for")}
                        path={path}
                        field="minutes"
                        stored="minutes"
                        value={trigger.minutes}
                        disabled={disabled}
                        onChange={(minutes) => onChange({ ...trigger, minutes })}
                    />
                </>
            )}
            {trigger.kind === "threshold" && (
                <>
                    <fields.DevicePicker
                        label={t("automations.fields.sensor")}
                        filter="sensor"
                        value={trigger.deviceId}
                        path={path}
                        disabled={disabled}
                        empty={t("automations.fields.noSensors")}
                        onChange={(next) => onChange(auto.triggerOn(trigger, next))}
                    />
                    <fields.PlaceTargetField
                        block={trigger}
                        role="trigger"
                        path={path}
                        disabled={disabled}
                        onChange={onChange}
                    />
                    {!fields.placeValue(trigger) && (
                        <fields.TargetSetField
                            ids={auto.deviceTargets(trigger)}
                            filter="sensor"
                            first={device}
                            role="trigger"
                            count={trigger.behaviour}
                            path={path}
                            disabled={disabled}
                            onChange={(ids, count) => onChange(setOf(trigger, ids, count))}
                        />
                    )}
                    {device && (
                        <fields.WatchPicker
                            device={device}
                            value={{ figure: trigger.measure }}
                            path={path}
                            disabled={disabled}
                            onChange={(choice) => {
                                if ("attribute" in choice) {
                                    onChange({
                                        ...baseOf(trigger),
                                        id: trigger.id,
                                        kind: "change",
                                        deviceId: trigger.deviceId,
                                        attribute: choice.attribute,
                                        from: "",
                                        to: reported.isFlag(choice.attribute) ? "yes" : ""
                                    });
                                    return;
                                }
                                const { measure: _was, ...rest } = trigger;
                                onChange(
                                    choice.figure ? { ...rest, measure: choice.figure } : rest
                                );
                            }}
                        />
                    )}
                    <flow.Field
                        label={t("automations.fields.direction")}
                        path={[...path, "direction"]}
                    >
                        {(id) => (
                            <Select
                                id={id}
                                value={trigger.direction}
                                disabled={disabled}
                                options={
                                    trigger.measure === "quality"
                                        ? [
                                              {
                                                  value: "above",
                                                  label: t("automations.fields.worse")
                                              },
                                              {
                                                  value: "below",
                                                  label: t("automations.fields.better")
                                              }
                                          ]
                                        : auto.THRESHOLD_DIRECTIONS.map((value) => ({
                                              value,
                                              label: t(`automations.fields.${value}`)
                                          }))
                                }
                                onValueChange={(next) => {
                                    const direction = next as auto.ThresholdDirection;
                                    const { upper, ...rest } = trigger;
                                    onChange(
                                        auto.isRange(direction)
                                            ? { ...rest, direction, upper: upper ?? Number.NaN }
                                            : { ...rest, direction }
                                    );
                                }}
                            />
                        )}
                    </flow.Field>
                    <fields.FigureField
                        measure={trigger.measure}
                        label={t("automations.fields.value")}
                        path={path}
                        value={trigger.value}
                        suffix={fields.measureSuffix(trigger.measure, device?.reading?.unit)}
                        disabled={disabled}
                        onChange={(value) => onChange({ ...trigger, value })}
                    />
                    {auto.isRange(trigger.direction) && (
                        <fields.FigureField
                            measure={trigger.measure}
                            label={t("automations.fields.upper")}
                            path={path}
                            field="upper"
                            value={trigger.upper ?? Number.NaN}
                            suffix={fields.measureSuffix(trigger.measure, device?.reading?.unit)}
                            disabled={disabled}
                            onChange={(upper) => onChange({ ...trigger, upper })}
                        />
                    )}
                    <HeldFor node={trigger} path={path} disabled={disabled} onChange={onChange} />
                </>
            )}
        </flow.NodeCard>
    );
}

export function ConditionGroupCard({
    group,
    path,
    byId,
    disabled,
    plain,
    attempted,
    onChange,
    onRemove
}: {
    group: auto.ConditionGroup;
    path: (string | number)[];
    byId: ReadonlyMap<string, DeviceView>;
    disabled: boolean;
    plain?: boolean;
    attempted: boolean;
    onChange: (group: auto.ConditionGroup) => void;
    onRemove: () => void;
}) {
    const t = usePlacesT();
    const setItem = (index: number, item: auto.Condition) =>
        onChange({
            ...group,
            items: group.items.map((entry, at) => (at === index ? item : entry))
        });
    return (
        <div
            className={cn(
                "flex flex-col gap-2",
                !plain && "rounded-lg border border-dashed border-border p-2"
            )}
        >
            <div className="flex items-center gap-2">
                {group.items.length > 1 ? (
                    <flow.MatchPicker
                        value={group.match}
                        disabled={disabled}
                        label={t("automations.editor.groupMatch")}
                        allLabel={t("automations.editor.allOf")}
                        anyLabel={t("automations.editor.anyOf")}
                        onChange={(match) => onChange({ ...group, match })}
                    />
                ) : (
                    <span className="text-xs text-muted-foreground">
                        {t("automations.editor.group")}
                    </span>
                )}
                <span className="flex-1" />
                {!disabled && (
                    <Button
                        size="sm"
                        variant="ghost"
                        className="h-7 px-2 text-xs"
                        onClick={onRemove}
                    >
                        {t("automations.editor.removeGroup")}
                    </Button>
                )}
            </div>
            {group.items.map((condition, index) => (
                <ConditionCard
                    key={condition.id}
                    condition={condition}
                    path={[...path, "items", index]}
                    byId={byId}
                    disabled={disabled}
                    onChange={(next) => setItem(index, next)}
                    onRemove={() =>
                        onChange({ ...group, items: group.items.filter((_, at) => at !== index) })
                    }
                    onUp={
                        index > 0
                            ? () => onChange({ ...group, items: swap(group.items, index, -1) })
                            : undefined
                    }
                    onDown={
                        index < group.items.length - 1
                            ? () => onChange({ ...group, items: swap(group.items, index, 1) })
                            : undefined
                    }
                />
            ))}
            {group.items.length === 0 && attempted && (
                <p className="text-xs text-danger">{t("automations.errors.emptyGroup")}</p>
            )}
            {!disabled && group.items.length < auto.LIMITS.conditionsPerGroup && (
                <AddBlockButton
                    role="condition"
                    label={t("automations.editor.addToGroup")}
                    byTarget
                    onPick={(kind, target) =>
                        onChange({
                            ...group,
                            items: [...group.items, conditionFor(kind, target)]
                        })
                    }
                />
            )}
        </div>
    );
}

function ConditionCard({
    condition,
    path,
    byId,
    disabled,
    onChange,
    onRemove,
    onUp,
    onDown
}: {
    condition: auto.Condition;
    path: (string | number)[];
    byId: ReadonlyMap<string, DeviceView>;
    disabled: boolean;
    onChange: (condition: auto.Condition) => void;
    onRemove: () => void;
    onUp?: () => void;
    onDown?: () => void;
}) {
    const t = usePlacesT();
    const device = "deviceId" in condition ? byId.get(condition.deviceId) : undefined;
    return (
        <flow.NodeCard
            kind={
                <flow.KindPicker
                    value={condition.kind}
                    kinds={auto.CONDITION_KINDS}
                    label={t("automations.editor.conditionKind")}
                    text={(kind) => words.conditionKindText(kind, t)}
                    disabled={disabled}
                    onChange={(kind) =>
                        onChange({ ...auto.blankCondition(kind), id: condition.id })
                    }
                />
            }
            disabled={disabled}
            onRemove={onRemove}
            onUp={onUp}
            onDown={onDown}
            removeLabel={t("automations.editor.remove")}
            upLabel={t("automations.editor.up")}
            downLabel={t("automations.editor.down")}
        >
            {condition.kind === "device" && (
                <>
                    <fields.DevicePicker
                        label={t("automations.fields.device")}
                        filter="watchable"
                        value={condition.deviceId}
                        path={path}
                        disabled={disabled}
                        empty={t("automations.fields.noDevices")}
                        onChange={(next) => onChange(auto.conditionOn(condition, next))}
                    />
                    <fields.PlaceTargetField
                        block={condition}
                        role="condition"
                        path={path}
                        disabled={disabled}
                        onChange={onChange}
                    />
                    {!fields.placeValue(condition) && (
                        <fields.TargetSetField
                            ids={auto.deviceTargets(condition)}
                            filter="watchable"
                            first={device}
                            role="condition"
                            count={condition.quantifier}
                            path={path}
                            disabled={disabled}
                            onChange={(ids, count) => onChange(setOf(condition, ids, count))}
                        />
                    )}
                    {device && (
                        <fields.WatchPicker
                            device={device}
                            value={{ attribute: condition.attribute }}
                            path={path}
                            disabled={disabled}
                            onChange={(choice) =>
                                onChange(
                                    "figure" in choice
                                        ? {
                                              ...baseOf(condition),
                                              id: condition.id,
                                              kind: "reading",
                                              deviceId: condition.deviceId,
                                              op: "gt",
                                              value: Number.NaN,
                                              ...(choice.figure ? { measure: choice.figure } : {})
                                          }
                                        : { ...condition, attribute: choice.attribute, is: "" }
                                )
                            }
                        />
                    )}
                    <flow.Field label={t("automations.fields.test")} path={[...path, "negate"]}>
                        {(id) => (
                            <Select
                                id={id}
                                value={condition.negate ? "not" : "is"}
                                disabled={disabled}
                                options={[
                                    { value: "is", label: t("automations.fields.isOption") },
                                    { value: "not", label: t("automations.fields.isNotOption") }
                                ]}
                                onValueChange={(next) =>
                                    onChange({ ...condition, negate: next === "not" })
                                }
                            />
                        )}
                    </flow.Field>
                    <fields.ValuePicker
                        device={device}
                        attribute={condition.attribute}
                        value={condition.is}
                        field="is"
                        path={path}
                        label={t("automations.fields.value")}
                        disabled={disabled}
                        onChange={(is) => onChange({ ...condition, is })}
                    />
                    <HeldFor node={condition} path={path} disabled={disabled} onChange={onChange} />
                </>
            )}
            {condition.kind === "reading" && (
                <>
                    <fields.DevicePicker
                        label={t("automations.fields.sensor")}
                        filter="sensor"
                        value={condition.deviceId}
                        path={path}
                        disabled={disabled}
                        empty={t("automations.fields.noSensors")}
                        onChange={(next) => onChange(auto.conditionOn(condition, next))}
                    />
                    <fields.PlaceTargetField
                        block={condition}
                        role="condition"
                        path={path}
                        disabled={disabled}
                        onChange={onChange}
                    />
                    {!fields.placeValue(condition) && (
                        <fields.TargetSetField
                            ids={auto.deviceTargets(condition)}
                            filter="sensor"
                            first={device}
                            role="condition"
                            count={condition.quantifier}
                            path={path}
                            disabled={disabled}
                            onChange={(ids, count) => onChange(setOf(condition, ids, count))}
                        />
                    )}
                    {device && (
                        <fields.WatchPicker
                            device={device}
                            value={{ figure: condition.measure }}
                            path={path}
                            disabled={disabled}
                            onChange={(choice) => {
                                if ("attribute" in choice) {
                                    onChange({
                                        ...baseOf(condition),
                                        id: condition.id,
                                        kind: "device",
                                        deviceId: condition.deviceId,
                                        attribute: choice.attribute,
                                        is: "",
                                        negate: false
                                    });
                                    return;
                                }
                                const { measure: _was, ...rest } = condition;
                                onChange(
                                    choice.figure ? { ...rest, measure: choice.figure } : rest
                                );
                            }}
                        />
                    )}
                    <flow.Field label={t("automations.fields.compare")} path={[...path, "op"]}>
                        {(id) => (
                            <Select
                                id={id}
                                value={condition.op}
                                disabled={disabled}
                                options={auto.COMPARISONS.map((op) => ({
                                    value: op,
                                    label: words.comparisonText(op, t, condition.measure)
                                }))}
                                onValueChange={(next) => {
                                    const op = next as auto.Comparison;
                                    // A line has no top: one left over from a range
                                    // would be saved and never read.
                                    const { upper, ...rest } = condition;
                                    onChange(
                                        auto.isRangeTest(op)
                                            ? { ...rest, op, upper: upper ?? Number.NaN }
                                            : { ...rest, op }
                                    );
                                }}
                            />
                        )}
                    </flow.Field>
                    <fields.FigureField
                        measure={condition.measure}
                        label={t("automations.fields.value")}
                        path={path}
                        value={condition.value}
                        suffix={fields.measureSuffix(condition.measure, device?.reading?.unit)}
                        disabled={disabled}
                        onChange={(value) => onChange({ ...condition, value })}
                    />
                    {auto.isRangeTest(condition.op) && (
                        <fields.FigureField
                            measure={condition.measure}
                            label={t("automations.fields.upper")}
                            path={path}
                            field="upper"
                            value={condition.upper ?? Number.NaN}
                            suffix={fields.measureSuffix(condition.measure, device?.reading?.unit)}
                            disabled={disabled}
                            onChange={(upper) => onChange({ ...condition, upper })}
                        />
                    )}
                    <HeldFor node={condition} path={path} disabled={disabled} onChange={onChange} />
                </>
            )}
            {condition.kind === "time" && (
                <>
                    <fields.ClockField
                        label={t("automations.fields.from")}
                        path={path}
                        field="from"
                        value={condition.from}
                        disabled={disabled}
                        onChange={(from) => onChange({ ...condition, from })}
                    />
                    <fields.ClockField
                        label={t("automations.fields.to")}
                        path={path}
                        field="to"
                        value={condition.to}
                        disabled={disabled}
                        onChange={(to) => onChange({ ...condition, to })}
                    />
                </>
            )}
            {condition.kind === "sun" && (
                <sun.SunConditionFields
                    condition={condition}
                    path={path}
                    disabled={disabled}
                    onChange={onChange}
                />
            )}
            {condition.kind === "triggeredBy" && (
                <sun.TriggeredByFields
                    condition={condition}
                    path={path}
                    disabled={disabled}
                    onChange={onChange}
                />
            )}
            {condition.kind === "weekday" && (
                <fields.DaysPicker
                    path={path}
                    days={condition.days}
                    disabled={disabled}
                    onChange={(days) => onChange({ ...condition, days })}
                />
            )}
        </flow.NodeCard>
    );
}

export function StepCard({
    number,
    step,
    path,
    canControl,
    byId,
    siblings,
    privacyTargets = [],
    disabled,
    plain,
    onChange,
    onRemove,
    onUp,
    onDown
}: {
    number: number;
    step: auto.Step;
    path: (string | number)[];
    canControl: boolean;
    byId: ReadonlyMap<string, DeviceView>;
    siblings: readonly { id: string; name: string }[];
    /** The place's camera privacy targets, for a privacy step. */
    privacyTargets?: readonly { target: string; label: string }[];
    disabled: boolean;
    plain?: boolean;
    onChange: (step: auto.Step) => void;
    onRemove: () => void;
    onUp?: () => void;
    onDown?: () => void;
}) {
    const t = usePlacesT();
    const device = "deviceId" in step ? byId.get(step.deviceId) : undefined;
    const { placeId } = useDevices();
    return (
        <flow.NodeCard
            plain={plain}
            number={number}
            kind={
                <flow.KindPicker
                    value={step.kind}
                    kinds={auto.STEP_KINDS}
                    label={t("automations.editor.stepKind")}
                    text={(kind) => words.stepKindText(kind, t)}
                    disabled={disabled}
                    onChange={(kind) => onChange({ ...auto.blankStep(kind), id: step.id })}
                />
            }
            disabled={disabled}
            onRemove={onRemove}
            onUp={onUp}
            onDown={onDown}
            removeLabel={t("automations.editor.remove")}
            upLabel={t("automations.editor.up")}
            downLabel={t("automations.editor.down")}
        >
            {step.kind === "device" && (
                <>
                    <fields.DevicePicker
                        label={t("automations.fields.device")}
                        filter="operable"
                        value={step.deviceId}
                        path={path}
                        disabled={disabled}
                        empty={
                            canControl
                                ? t("automations.fields.noOperable")
                                : t("automations.fields.noControl")
                        }
                        onChange={(next) => onChange(auto.stepOn(step, next))}
                    />
                    <fields.PlaceTargetField
                        block={step}
                        path={path}
                        disabled={disabled}
                        onChange={onChange}
                    />
                    {!fields.placeValue(step) && (
                        <fields.TargetSetField
                            ids={auto.deviceTargets(step)}
                            filter="operable"
                            first={device}
                            role="step"
                            count={undefined}
                            path={path}
                            disabled={disabled}
                            onChange={(ids) => onChange(setOf(step, ids, undefined))}
                        />
                    )}
                    {step.do === auto.MIRROR ? (
                        <p className="text-xs text-muted-foreground sm:col-span-2">
                            {t("automations.mirror.note")}
                        </p>
                    ) : (
                        <flow.Field label={t("automations.fields.do")} path={[...path, "do"]}>
                            {(id, invalid) => (
                                <Select
                                    id={id}
                                    value={step.do}
                                    disabled={disabled || !device}
                                    className={invalid ? "border-danger-edge" : undefined}
                                    options={(device
                                        ? auto.stepActionsFor(
                                              device.kind,
                                              // Over a room, the set keeps only those with one.
                                              auto.placeTargets(step).length > 0
                                                  ? auto.ANY_BACKLIGHT
                                                  : device.switchSettings
                                          )
                                        : [step.do]
                                    ).map((action) => ({
                                        value: action,
                                        label: words.stepActionText(action, t)
                                    }))}
                                    onValueChange={(next) => {
                                        const action = next as auto.StepDeviceAction;
                                        onChange({
                                            ...step,
                                            do: action,
                                            setting: auto.blankSetting(action, device?.climate, {
                                                kind: device?.kind ?? "",
                                                settings: device?.air
                                            })
                                        });
                                    }}
                                />
                            )}
                        </flow.Field>
                    )}
                    {step.setting && (
                        <fields.SettingFields
                            device={device}
                            setting={step.setting}
                            path={path}
                            disabled={disabled}
                            onChange={(setting) => onChange({ ...step, setting })}
                        />
                    )}
                </>
            )}
            {step.kind === "delay" && (
                <fields.DurationField
                    label={t("automations.fields.wait")}
                    path={path}
                    field="seconds"
                    value={step.seconds}
                    disabled={disabled}
                    onChange={(seconds) => onChange({ ...step, seconds })}
                />
            )}
            {step.kind === "wait" && (
                <>
                    <fields.DevicePicker
                        label={t("automations.fields.device")}
                        filter="watchable"
                        value={step.deviceId}
                        path={path}
                        disabled={disabled}
                        empty={t("automations.fields.noDevices")}
                        onChange={(next) => onChange(auto.stepOn(step, next))}
                    />
                    <fields.PlaceTargetField
                        block={step}
                        role="condition"
                        path={path}
                        disabled={disabled}
                        onChange={onChange}
                    />
                    {!fields.placeValue(step) && (
                        <fields.TargetSetField
                            ids={auto.deviceTargets(step)}
                            filter="watchable"
                            first={device}
                            role="condition"
                            count={step.quantifier}
                            path={path}
                            disabled={disabled}
                            onChange={(ids, count) => onChange(setOf(step, ids, count))}
                        />
                    )}
                    {device && (
                        <fields.AttributePicker
                            kind={device.kind}
                            device={device}
                            value={step.attribute}
                            path={path}
                            disabled={disabled}
                            onChange={(attribute) => onChange({ ...step, attribute, is: "" })}
                        />
                    )}
                    <fields.ValuePicker
                        device={device}
                        attribute={step.attribute}
                        value={step.is}
                        field="is"
                        path={path}
                        label={t("automations.fields.until")}
                        disabled={disabled}
                        onChange={(is) => onChange({ ...step, is })}
                    />
                    <fields.DurationField
                        label={t("automations.fields.giveUp")}
                        path={path}
                        field="timeoutMinutes"
                        stored="minutes"
                        value={step.timeoutMinutes}
                        disabled={disabled}
                        onChange={(timeoutMinutes) => onChange({ ...step, timeoutMinutes })}
                    />
                    <flow.Field
                        label={t("automations.fields.onTimeout")}
                        path={[...path, "onTimeout"]}
                        className="sm:col-span-2"
                    >
                        {(id) => (
                            <Select
                                id={id}
                                value={step.onTimeout}
                                disabled={disabled}
                                options={[
                                    { value: "stop", label: t("automations.fields.timeoutStop") },
                                    {
                                        value: "continue",
                                        label: t("automations.fields.timeoutContinue")
                                    }
                                ]}
                                onValueChange={(next) =>
                                    onChange({ ...step, onTimeout: next as "stop" | "continue" })
                                }
                            />
                        )}
                    </flow.Field>
                </>
            )}
            {step.kind === "notify" && (
                <flow.Field
                    label={t("automations.fields.message")}
                    path={[...path, "message"]}
                    required
                    className="sm:col-span-2"
                >
                    {(id, invalid) => (
                        <Textarea
                            id={id}
                            rows={2}
                            value={step.message}
                            maxLength={auto.LIMITS.message}
                            disabled={disabled}
                            placeholder={t("automations.fields.messagePlaceholder")}
                            aria-invalid={invalid || undefined}
                            onChange={(event) => onChange({ ...step, message: event.target.value })}
                        />
                    )}
                </flow.Field>
            )}
            {step.kind === "notify" && (
                <div className="min-w-0 sm:col-span-2">
                    <NoticeDeliveryFields
                        value={step.delivery}
                        disabled={disabled}
                        onChange={(delivery) => onChange({ ...step, delivery })}
                    />
                </div>
            )}
            {step.kind === "privacy" && (
                <>
                    <flow.Field
                        label={t("automations.fields.privacyCameras")}
                        path={[...path, "target"]}
                        required
                    >
                        {(id, invalid) =>
                            privacyTargets.length === 0 && !step.target ? (
                                <p id={id} className="text-xs text-muted-foreground">
                                    {t("automations.fields.noCameras")}
                                </p>
                            ) : (
                                <AsyncSelect<AutomationOption>
                                    id={id}
                                    value={step.target}
                                    disabled={disabled}
                                    placeholder={t("automations.fields.chooseCameras")}
                                    className={invalid ? "border-danger-edge" : undefined}
                                    // One that is gone stays visible as gone,
                                    // rather than the field silently emptying.
                                    selectedLabel={
                                        step.target
                                            ? (privacyTargets.find(
                                                  (row) => row.target === step.target
                                              )?.label ?? t("automations.say.someCameras"))
                                            : undefined
                                    }
                                    cacheKey={`places-privacy:${placeId}`}
                                    load={({ query, cursor }) =>
                                        loadOptions(placeId, "privacy", query, cursor)
                                    }
                                    itemValue={(item) => item.value}
                                    itemLabel={(item) => item.label}
                                    onValueChange={(next) => onChange({ ...step, target: next })}
                                />
                            )
                        }
                    </flow.Field>
                    <flow.Field label={t("automations.fields.privacyState")} path={[...path, "on"]}>
                        {(id) => (
                            <Select
                                id={id}
                                value={step.on ? "on" : "off"}
                                disabled={disabled}
                                options={[
                                    { value: "on", label: t("automations.fields.privacyOn") },
                                    { value: "off", label: t("automations.fields.privacyOff") }
                                ]}
                                onValueChange={(next) => onChange({ ...step, on: next === "on" })}
                            />
                        )}
                    </flow.Field>
                </>
            )}
            {step.kind === "move" && (
                <MoveFields
                    step={step}
                    path={path}
                    cameras={privacyTargets.filter((row) => row.target.startsWith("camera:"))}
                    disabled={disabled}
                    onChange={onChange}
                />
            )}
            {step.kind === "run" && (
                <flow.Field
                    label={t("automations.fields.automation")}
                    path={[...path, "automationId"]}
                    required
                    className="sm:col-span-2"
                >
                    {(id, invalid) =>
                        siblings.length === 0 ? (
                            <p id={id} className="text-xs text-muted-foreground">
                                {t("automations.fields.noOthers")}
                            </p>
                        ) : (
                            <AsyncSelect<AutomationOption>
                                id={id}
                                value={step.automationId}
                                disabled={disabled}
                                placeholder={t("automations.fields.chooseAutomation")}
                                className={invalid ? "border-danger-edge" : undefined}
                                selectedLabel={
                                    siblings.find((one) => one.id === step.automationId)?.name
                                }
                                cacheKey={`places-run:${placeId}`}
                                load={({ query, cursor }) =>
                                    loadOptions(placeId, "automation", query, cursor)
                                }
                                itemValue={(item) => item.value}
                                itemLabel={(item) => item.label}
                                onValueChange={(automationId) =>
                                    onChange({ ...step, automationId })
                                }
                            />
                        )
                    }
                </flow.Field>
            )}
        </flow.NodeCard>
    );
}

/** The optional "for at least" a block can carry: emptied, the block has none
 *  and happens - or passes - the moment it is so. */
function HeldFor<T extends { forMinutes?: number }>({
    node,
    path,
    disabled,
    onChange
}: {
    node: T;
    path: readonly (string | number)[];
    disabled: boolean;
    onChange: (node: T) => void;
}) {
    const t = usePlacesT();
    return (
        <fields.DurationField
            label={t("automations.fields.forMinutes")}
            path={path}
            field="forMinutes"
            stored="minutes"
            required={false}
            value={node.forMinutes ?? Number.NaN}
            disabled={disabled}
            onChange={(minutes) => {
                const { forMinutes: _was, ...rest } = node;
                onChange((Number.isNaN(minutes) ? rest : { ...rest, forMinutes: minutes }) as T);
            }}
        />
    );
}

/** Which camera a move step turns, and to which of the positions saved on it.
 *  The positions are asked of the camera once it is chosen. */
function MoveFields({
    step,
    path,
    cameras,
    disabled,
    onChange
}: {
    step: Extract<auto.Step, { kind: "move" }>;
    path: (string | number)[];
    cameras: readonly { target: string; label: string }[];
    disabled: boolean;
    onChange: (step: auto.Step) => void;
}) {
    const t = usePlacesT();
    const { placeId } = useDevices();
    const positions = useCameraPositions(step.cameraId);
    const saved = positions ?? [];
    return (
        <>
            <flow.Field
                label={t("automations.fields.moveCamera")}
                path={[...path, "cameraId"]}
                required
            >
                {(id, invalid) => (
                    <AsyncSelect<AutomationOption>
                        id={id}
                        value={step.cameraId}
                        disabled={disabled}
                        placeholder={t("automations.fields.chooseCamera")}
                        className={invalid ? "border-danger-edge" : undefined}
                        selectedLabel={
                            cameras.find((row) => row.target === `camera:${step.cameraId}`)?.label
                        }
                        cacheKey={`places-move:${placeId}`}
                        load={({ query, cursor }) =>
                            loadOptions(placeId, "camera", query, cursor)
                        }
                        itemValue={(item) => item.value}
                        itemLabel={(item) => item.label}
                        onValueChange={(cameraId) =>
                            onChange({ ...step, cameraId, preset: "", presetName: undefined })
                        }
                    />
                )}
            </flow.Field>
            <flow.Field
                label={t("automations.fields.movePosition")}
                path={[...path, "preset"]}
                required
            >
                {(id, invalid) =>
                    step.cameraId && positions?.length === 0 && !step.preset ? (
                        <p id={id} className="text-xs text-muted-foreground">
                            {t("positions.none")}
                        </p>
                    ) : (
                        <Select
                            id={id}
                            value={step.preset}
                            disabled={disabled || !step.cameraId || positions === null}
                            placeholder={t("positions.choose")}
                            className={invalid ? "border-danger-edge" : undefined}
                            options={[
                                ...saved.map((row) => ({ value: row.token, label: row.name })),
                                ...(step.preset && !saved.some((row) => row.token === step.preset)
                                    ? [
                                          {
                                              value: step.preset,
                                              label: step.presetName || step.preset
                                          }
                                      ]
                                    : [])
                            ]}
                            onValueChange={(preset) =>
                                onChange({
                                    ...step,
                                    preset,
                                    presetName: saved.find((row) => row.token === preset)?.name
                                })
                            }
                        />
                    )
                }
            </flow.Field>
        </>
    );
}
