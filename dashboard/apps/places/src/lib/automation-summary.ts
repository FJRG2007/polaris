/**
 * The one line that opens a step's settings, said the way a person would:
 * "When the Dehumidifier's water tank becomes full". The common device blocks
 * get their own sentence; everything else reuses the automation's words.
 */

import * as kinds from "./device-kinds";
import * as auto from "./automation-kinds";
import * as words from "./automation-words";
import * as reported from "./reported-states";
import type { PlacesTranslator } from "./i18n";

type Devices = readonly {
    readonly id: string;
    readonly name: string;
    readonly reading?: { readonly unit?: string } | null;
}[];

/** Lowercased to sit inside a sentence; an acronym ("PM2.5") keeps its capitals. */
function inSentence(text: string): string {
    return /^\p{Lu}(\p{Ll}|\s)/u.test(text) ? text[0]!.toLowerCase() + text.slice(1) : text;
}

/** Whether a block names a device it needs and has none yet. */
function lacksDevice(block: object): boolean {
    return (
        "deviceId" in block &&
        !block.deviceId &&
        auto.placeTargets(block as Parameters<typeof auto.placeTargets>[0]).length === 0
    );
}

export function triggerSummary(
    trigger: auto.Trigger,
    lookup: words.DeviceLookup,
    devices: Devices,
    t: PlacesTranslator
): string {
    if (lacksDevice(trigger)) return t("automations.summary.pickDevice");
    const plain = () => words.describeTrigger(trigger, lookup, t);
    if (!("deviceId" in trigger)) return plain();
    const device = devices.find((entry) => entry.id === trigger.deviceId);
    // A set or an area has no one name to own the figure.
    const one =
        device &&
        auto.placeTargets(trigger).length === 0 &&
        auto.deviceTargets(trigger).length === 1;
    const held = "forMinutes" in trigger && trigger.forMinutes ? trigger.forMinutes : 0;
    const span = {
        hasFor: held ? "yes" : "no",
        span: held ? words.durationText(held * 60, t) : ""
    };
    if (one && trigger.kind === "threshold" && trigger.measure !== "quality") {
        const unit = !trigger.measure
            ? device.reading?.unit
            : trigger.measure === "filter"
              ? "%"
              : kinds.MEASURE_UNITS[trigger.measure];
        const amount = (value: number | undefined) => {
            const text = words.figureValueText(trigger.measure, value ?? Number.NaN, t);
            return unit ? `${text} ${unit}` : text;
        };
        return t("automations.summary.threshold", {
            device: device.name,
            what: trigger.measure
                ? inSentence(words.measureText(trigger.measure, t))
                : t("automations.summary.reading"),
            direction: trigger.direction,
            value: amount(trigger.value),
            upper: auto.isRange(trigger.direction) ? amount(trigger.upper) : "",
            ...span
        });
    }
    if (one && trigger.kind === "change" && trigger.to && !trigger.from) {
        const { attribute, to } = trigger;
        if (reported.isFlag(attribute) && (to === "yes" || to === "no"))
            return t(`automations.summary.flags.${attribute}.${to}`, {
                device: device.name,
                ...span
            });
        if (attribute === "state")
            return t("automations.summary.state", {
                device: device.name,
                value: inSentence(
                    words.valueText(attribute, lookup(trigger.deviceId)?.kind ?? "", to, t)
                ),
                ...span
            });
    }
    return t("automations.summary.when", { sentence: plain() });
}

export function conditionSummary(
    match: "all" | "any",
    groups: readonly auto.ConditionGroup[],
    lookup: words.DeviceLookup,
    t: PlacesTranslator
): string {
    if (groups.some((group) => group.items.some(lacksDevice)))
        return t("automations.summary.pickDevice");
    const join = (parts: string[], by: "all" | "any") =>
        parts.join(` ${t(by === "all" ? "automations.summary.and" : "automations.summary.or")} `);
    const said = groups.map((group) => {
        const text = join(
            group.items.map((item) => words.describeCondition(item, lookup, t)),
            group.match
        );
        return groups.length > 1 && group.items.length > 1 ? `(${text})` : text;
    });
    return t("automations.summary.onlyIf", { sentence: join(said, match) });
}

export function stepSummary(
    step: auto.Step,
    lookup: words.DeviceLookup,
    automationName: (id: string) => string | undefined,
    t: PlacesTranslator
): string {
    if (lacksDevice(step)) return t("automations.summary.pickDevice");
    return words.describeStep(step, lookup, automationName, t);
}
