"use client";

/** The advanced editor's conditions, grouped as the firewall's are. */

import { X } from "lucide-react";
import { Field, Ticks } from "./fields";
import { DETECTORS } from "@/lib/polar/rules/detectors";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Button, Input, ListField, SegmentedControl, Select } from "@polaris/ui";
import { isGroup, type Group, type Leaf, type Match } from "@/lib/polar/rules/schema";

const TYPES = ["contains", "regex", "detector", "tool", "target", "size", "cost", "time"] as const;

export function newLeaf(type: Leaf["type"]): Leaf {
    switch (type) {
        case "contains":
            return { type, values: [] };
        case "regex":
            return { type, pattern: "" };
        case "detector":
            return { type, detector: "card" };
        case "tool":
            return { type, names: [] };
        case "target":
            return { type, hosts: [], paths: [] };
        case "size":
            return { type, over: 10_000 };
        case "cost":
            return { type, over: 1 };
        case "time":
            return {
                type,
                from: "22:00",
                to: "06:00",
                days: [],
                zone: Intl.DateTimeFormat().resolvedOptions().timeZone
            };
    }
}

function LeafFields({ leaf, onChange }: { leaf: Leaf; onChange: (next: Leaf) => void }) {
    const t = useTranslations("polar");
    const number = (value: string) => (Number.isFinite(Number(value)) ? Number(value) : 0);
    switch (leaf.type) {
        case "contains":
            return (
                <ListField
                    value={leaf.values}
                    max={100}
                    maxLength={200}
                    aria-label={t("rules.conditions.contains")}
                    placeholder={t("rules.editor.wordsHint")}
                    onChange={(values) => onChange({ ...leaf, values })}
                />
            );
        case "regex":
            return (
                <Input
                    value={leaf.pattern}
                    maxLength={500}
                    className="font-mono"
                    aria-label={t("rules.conditions.regex")}
                    onChange={(event) => onChange({ ...leaf, pattern: event.target.value })}
                />
            );
        case "detector":
            return (
                <Select
                    value={leaf.detector}
                    aria-label={t("rules.conditions.detector")}
                    onValueChange={(detector) =>
                        onChange({ ...leaf, detector: detector as typeof leaf.detector })
                    }
                    options={DETECTORS.map((value) => ({
                        value,
                        label: t(`rules.detectors.${value}`)
                    }))}
                />
            );
        case "tool":
            return (
                <ListField
                    value={leaf.names}
                    maxLength={200}
                    aria-label={t("rules.conditions.tool")}
                    placeholder={t("rules.conditions.toolHint")}
                    onChange={(names) => onChange({ ...leaf, names })}
                />
            );
        case "target":
            return (
                <div className="flex flex-col gap-1.5">
                    <ListField
                        value={leaf.hosts}
                        aria-label={t("rules.conditions.hosts")}
                        placeholder={t("rules.conditions.hosts")}
                        onChange={(hosts) => onChange({ ...leaf, hosts })}
                    />
                    <ListField
                        value={leaf.paths}
                        maxLength={500}
                        aria-label={t("rules.conditions.paths")}
                        placeholder={t("rules.conditions.paths")}
                        onChange={(paths) => onChange({ ...leaf, paths })}
                    />
                </div>
            );
        case "size":
        case "cost":
            return (
                <div className="flex items-center gap-2">
                    <Input
                        type="number"
                        min={0}
                        step={leaf.type === "cost" ? 0.01 : 1}
                        value={leaf.over}
                        aria-label={t(`rules.conditions.${leaf.type}`)}
                        onChange={(event) =>
                            onChange({ ...leaf, over: number(event.target.value) })
                        }
                    />
                    {leaf.type === "size" ? (
                        <span className="text-[0.8125rem] text-muted-foreground">
                            {t("rules.conditions.characters")}
                        </span>
                    ) : null}
                </div>
            );
        case "time":
            return (
                <div className="grid grid-cols-2 gap-2">
                    {(["from", "to"] as const).map((end) => (
                        <Field key={end} label={t(`rules.conditions.${end}`)}>
                            <Input
                                type="time"
                                value={leaf[end]}
                                onChange={(event) =>
                                    onChange({ ...leaf, [end]: event.target.value })
                                }
                            />
                        </Field>
                    ))}
                    <div className="col-span-2">
                        <Field label={t("rules.conditions.zone")}>
                            <Input
                                value={leaf.zone}
                                maxLength={64}
                                onChange={(event) =>
                                    onChange({ ...leaf, zone: event.target.value })
                                }
                            />
                        </Field>
                    </div>
                    <div className="col-span-2">
                        <Ticks
                            value={leaf.days.map(String)}
                            onChange={(days) => onChange({ ...leaf, days: days.map(Number) })}
                            options={[1, 2, 3, 4, 5, 6, 0].map((day) => ({
                                value: String(day),
                                // 4 January 1970 was a Sunday.
                                label: new Intl.DateTimeFormat(
                                    document.documentElement.lang || "en-US",
                                    {
                                        weekday: "short",
                                        timeZone: "UTC"
                                    }
                                ).format(new Date(Date.UTC(1970, 0, 4 + day)))
                            }))}
                        />
                    </div>
                </div>
            );
    }
}

export function Conditions({
    group,
    onChange,
    nested = false
}: {
    group: Group;
    onChange: (next: Group) => void;
    nested?: boolean;
}) {
    const t = useTranslations("polar");
    const set = (index: number, entry: Leaf | Group | null) =>
        onChange({
            ...group,
            conditions: group.conditions.flatMap((old, at) =>
                at === index ? (entry ? [entry] : []) : [old]
            )
        });
    const removeButton = (index: number) => (
        <Button
            type="button"
            variant="ghost"
            size="icon"
            className="shrink-0"
            aria-label={t("rules.editor.removeCondition")}
            onClick={() => set(index, null)}
        >
            <X className="size-4" />
        </Button>
    );
    return (
        <div className="flex min-w-0 flex-col gap-3">
            {group.conditions.length > 1 || nested ? (
                <div className="flex flex-wrap items-center gap-2 text-[0.8125rem]">
                    {t("rules.editor.match")}
                    <SegmentedControl<Match>
                        size="sm"
                        value={group.match}
                        aria-label={t("rules.editor.match")}
                        onValueChange={(match) => onChange({ ...group, match })}
                        options={[
                            { value: "all", label: t("rules.editor.all") },
                            { value: "any", label: t("rules.editor.anyOf") },
                            { value: "none", label: t("rules.editor.none") }
                        ]}
                    />
                </div>
            ) : null}
            {group.conditions.length === 0 ? (
                <p className="text-[0.8125rem] text-muted-foreground">
                    {t("rules.editor.noConditions")}
                </p>
            ) : null}
            {group.conditions.map((entry, index) =>
                isGroup(entry) ? (
                    <div key={index} className="flex min-w-0 items-start gap-2">
                        <div className="min-w-0 flex-1 rounded-md border border-border p-2.5">
                            <Conditions
                                nested
                                group={entry}
                                onChange={(next) =>
                                    set(index, next.conditions.length ? next : null)
                                }
                            />
                        </div>
                        {removeButton(index)}
                    </div>
                ) : (
                    <div
                        key={index}
                        className="flex min-w-0 flex-col gap-1.5 sm:flex-row sm:items-start"
                    >
                        <div className="flex min-w-0 items-start gap-2 sm:contents">
                            <Select
                                className="sm:w-44 sm:shrink-0"
                                value={entry.type}
                                aria-label={t("rules.conditions.type")}
                                onValueChange={(type) => set(index, newLeaf(type as Leaf["type"]))}
                                options={TYPES.map((value) => ({
                                    value,
                                    label: t(`rules.conditions.${value}`)
                                }))}
                            />
                            <span className="sm:order-last">{removeButton(index)}</span>
                        </div>
                        <div className="min-w-0 flex-1">
                            <LeafFields leaf={entry} onChange={(next) => set(index, next)} />
                        </div>
                    </div>
                )
            )}
            <div className="flex flex-wrap gap-2">
                <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() =>
                        onChange({
                            ...group,
                            conditions: [...group.conditions, newLeaf("contains")]
                        })
                    }
                >
                    {t("rules.editor.addCondition")}
                </Button>
                {nested ? null : (
                    <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() =>
                            onChange({
                                ...group,
                                conditions: [
                                    ...group.conditions,
                                    { match: "any", conditions: [newLeaf("contains")] }
                                ]
                            })
                        }
                    >
                        {t("rules.editor.addGroup")}
                    </Button>
                )}
            </div>
        </div>
    );
}
