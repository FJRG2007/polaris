"use client";

/**
 * An app's access, order, model names and limits, inside its dialog. The order
 * of the connections, and of the models checked in one, is the order they are
 * tried; both move by dragging or with the arrow buttons.
 */

import { useState } from "react";
import { ArrowDown, ArrowUp, X } from "lucide-react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Button, Checkbox, Input, Select, Switch, Textarea, cn, settingType } from "@polaris/ui";
import {
    APP_STRATEGIES,
    connectionId,
    type AppAlias,
    type AppConnection,
    type AppConnectionChoice,
    type AppRules,
    type AppStrategy
} from "@/lib/polar/gateway/app-rules";

const FIELD = "flex min-w-0 flex-1 basis-40 flex-col gap-1.5";
/** Most models listed at once; the filter narrows the rest. */
const LISTED_MOST = 60;

function moved<T>(list: readonly T[], from: number, to: number): T[] {
    const next = [...list];
    if (to < 0 || to >= next.length) return next;
    const [item] = next.splice(from, 1);
    next.splice(to, 0, item!);
    return next;
}

function NumberField({
    label,
    value,
    onChange,
    decimal = false
}: {
    label: string;
    value: number | null;
    onChange: (value: number | null) => void;
    decimal?: boolean;
}) {
    const t = useTranslations("account");
    // What is being typed: "0." is on its way to 0.5 and is not a limit yet.
    const [typing, setTyping] = useState<string | null>(null);
    return (
        <label className={cn(settingType.body, FIELD)}>
            <span className="font-medium">{label}</span>
            <Input
                type="number"
                min={decimal ? 0.01 : 1}
                step={decimal ? 0.01 : 1}
                inputMode={decimal ? "decimal" : "numeric"}
                value={typing ?? value ?? ""}
                placeholder={t("apiKeys.polar.profiles.noCap")}
                onBlur={() => setTyping(null)}
                onChange={(event) => {
                    setTyping(event.target.value);
                    const typed = Number(event.target.value);
                    if (!event.target.value || !(typed > 0)) onChange(null);
                    else onChange(decimal ? typed : Math.max(1, Math.floor(typed)));
                }}
            />
        </label>
    );
}

function Models({
    choice,
    picked,
    onChange
}: {
    choice: AppConnectionChoice;
    picked: string[] | null;
    onChange: (models: string[] | null) => void;
}) {
    const t = useTranslations("account");
    const [filter, setFilter] = useState("");
    const wanted = filter.trim().toLowerCase();
    const listed = choice.models
        .filter((model) => `${model.id} ${model.name}`.toLowerCase().includes(wanted))
        .slice(0, LISTED_MOST);
    return (
        <div className="flex flex-col gap-2">
            <label className={cn(settingType.body, "flex min-h-6 items-center gap-2")}>
                <Checkbox
                    checked={picked === null}
                    onChange={() =>
                        onChange(
                            picked === null && choice.models[0] ? [choice.models[0].id] : null
                        )
                    }
                />
                {t("apiKeys.polar.app.allModels")}
            </label>
            {picked === null ? null : (
                <>
                    <Input
                        value={filter}
                        aria-label={t("apiKeys.polar.app.findModel")}
                        placeholder={t("apiKeys.polar.app.findModel")}
                        onChange={(event) => setFilter(event.target.value)}
                    />
                    <div className="flex max-h-40 flex-col gap-1 overflow-y-auto overscroll-contain">
                        {listed.map((model) => (
                            <label
                                key={model.id}
                                className={cn(settingType.body, "flex min-h-6 items-center gap-2")}
                            >
                                <Checkbox
                                    checked={picked.includes(model.id)}
                                    onChange={() => {
                                        const next = picked.includes(model.id)
                                            ? picked.filter((id) => id !== model.id)
                                            : [...picked, model.id];
                                        // None left would mean all: keep one.
                                        if (next.length > 0) onChange(next);
                                    }}
                                />
                                <span className="min-w-0 truncate" title={model.name}>{model.name}</span>
                            </label>
                        ))}
                    </div>
                </>
            )}
        </div>
    );
}

export function AppRulesFields({
    rules,
    choices,
    onChange
}: {
    rules: AppRules;
    choices: AppConnectionChoice[];
    onChange: (rules: AppRules) => void;
}) {
    const t = useTranslations("account");
    const [dragged, setDragged] = useState<number | null>(null);
    const [aliasName, setAliasName] = useState("");
    const set = (patch: Partial<AppRules>) => onChange({ ...rules, ...patch });
    const chosen = rules.access === "chosen";
    const choiceOf = (entry: AppConnection) =>
        choices.find((choice) => connectionId(choice) === connectionId(entry));
    const unused = choices.filter(
        (choice) => !rules.connections.some((e) => connectionId(e) === connectionId(choice))
    );
    const edit = (index: number, patch: Partial<AppConnection>) =>
        set({
            connections: rules.connections.map((entry, at) =>
                at === index ? { ...entry, ...patch } : entry
            )
        });
    // What an alias may point at: the app's own models.
    const targets = (chosen ? rules.connections : choices.map((c) => ({ ...c, models: null })))
        .flatMap((entry) => {
            const choice = choices.find((c) => connectionId(c) === connectionId(entry));
            if (!choice) return [];
            return choice.models
                .filter((model) => !entry.models || entry.models.includes(model.id))
                .map((model) => ({
                    value: `${connectionId(entry)} ${model.id}`,
                    label: `${model.name} (${choice.label})`,
                    target: { provider: entry.provider, keyId: entry.keyId, model: model.id }
                }));
        })
        .slice(0, 500);
    const editAlias = (index: number, alias: AppAlias | null) =>
        set({
            aliases: rules.aliases.flatMap((entry, at) =>
                at !== index ? [entry] : alias ? [alias] : []
            )
        });
    const addAlias = () => {
        const name = aliasName.trim();
        const first = targets[0]?.target;
        const taken = rules.aliases.some((a) => a.name.toLowerCase() === name.toLowerCase());
        if (!first || taken || !/^[a-z0-9][a-z0-9._:-]{0,59}$/i.test(name) || name === "auto")
            return;
        set({ aliases: [...rules.aliases, { name, targets: [first] }] });
        setAliasName("");
    };

    return (
        <div className="flex flex-col gap-3">
            <label className={cn(settingType.body, "flex flex-col gap-1.5")}>
                <span className="font-medium">{t("apiKeys.polar.app.purpose")}</span>
                <Textarea
                    value={rules.purpose}
                    maxLength={500}
                    rows={2}
                    onChange={(event) => set({ purpose: event.target.value })}
                />
            </label>
            <label className={cn(settingType.body, "flex flex-col gap-1.5")}>
                <span className="font-medium">{t("apiKeys.polar.app.access")}</span>
                <Select
                    value={rules.access}
                    options={[
                        { value: "all", label: t("apiKeys.polar.app.accessAll") },
                        { value: "chosen", label: t("apiKeys.polar.app.accessChosen") }
                    ]}
                    onValueChange={(access) => set({ access: access as AppRules["access"] })}
                />
            </label>
            {chosen ? (
                <>
                    <ol className="flex flex-col gap-2">
                        {rules.connections.map((entry, index) => {
                            const choice = choiceOf(entry);
                            return (
                                <li
                                    key={connectionId(entry)}
                                    onDragOver={(event) => event.preventDefault()}
                                    onDrop={() => {
                                        if (dragged !== null)
                                            set({
                                                connections: moved(rules.connections, dragged, index)
                                            });
                                        setDragged(null);
                                    }}
                                    className="flex flex-col gap-2 rounded-md border border-border p-2"
                                >
                                    <div
                                        draggable
                                        onDragStart={() => setDragged(index)}
                                        className="flex cursor-grab items-center gap-1"
                                    >
                                        <span
                                            className={cn(settingType.body, "min-w-0 flex-1 truncate")}
                                        >
                                            {index + 1}.{" "}
                                            {choice?.label ?? t("apiKeys.polar.app.gone")}
                                        </span>
                                        <Button
                                            type="button"
                                            size="sm"
                                            variant="ghost"
                                            disabled={index === 0}
                                            aria-label={t("apiKeys.polar.app.moveUp")}
                                            onClick={() =>
                                                set({
                                                    connections: moved(
                                                        rules.connections,
                                                        index,
                                                        index - 1
                                                    )
                                                })
                                            }
                                        >
                                            <ArrowUp className="size-4" />
                                        </Button>
                                        <Button
                                            type="button"
                                            size="sm"
                                            variant="ghost"
                                            disabled={index === rules.connections.length - 1}
                                            aria-label={t("apiKeys.polar.app.moveDown")}
                                            onClick={() =>
                                                set({
                                                    connections: moved(
                                                        rules.connections,
                                                        index,
                                                        index + 1
                                                    )
                                                })
                                            }
                                        >
                                            <ArrowDown className="size-4" />
                                        </Button>
                                        <Button
                                            type="button"
                                            size="sm"
                                            variant="ghost"
                                            aria-label={t("apiKeys.polar.app.remove")}
                                            onClick={() =>
                                                set({
                                                    connections: rules.connections.filter(
                                                        (_, at) => at !== index
                                                    )
                                                })
                                            }
                                        >
                                            <X className="size-4" />
                                        </Button>
                                    </div>
                                    {choice?.plan ? (
                                        <p className={settingType.hint}>
                                            {t(
                                                choice.plan === "chatgpt"
                                                    ? "apiKeys.polar.app.planChatgpt"
                                                    : "apiKeys.polar.app.planClaude"
                                            )}
                                        </p>
                                    ) : null}
                                    {choice ? (
                                        <Models
                                            choice={choice}
                                            picked={entry.models}
                                            onChange={(models) => edit(index, { models })}
                                        />
                                    ) : null}
                                    <div className="flex flex-wrap gap-2">
                                        <NumberField
                                            label={t("apiKeys.polar.app.callsADay")}
                                            value={entry.dayRequests}
                                            onChange={(dayRequests) => edit(index, { dayRequests })}
                                        />
                                        <NumberField
                                            label={t("apiKeys.polar.app.maxPercent")}
                                            value={entry.maxPercent}
                                            onChange={(value) =>
                                                edit(index, {
                                                    maxPercent:
                                                        value === null ? null : Math.min(100, value)
                                                })
                                            }
                                        />
                                        {rules.strategy === "share" ? (
                                            <NumberField
                                                label={t("apiKeys.polar.app.share")}
                                                value={entry.share}
                                                onChange={(value) =>
                                                    edit(index, {
                                                        share:
                                                            value === null
                                                                ? null
                                                                : Math.min(100, value)
                                                    })
                                                }
                                            />
                                        ) : null}
                                    </div>
                                </li>
                            );
                        })}
                    </ol>
                    {unused.length > 0 ? (
                        <Select
                            value=""
                            placeholder={t("apiKeys.polar.app.addConnection")}
                            options={[
                                ...unused.map((c) => ({ value: connectionId(c), label: c.label }))
                            ]}
                            onValueChange={(id) => {
                                const choice = unused.find((c) => connectionId(c) === id);
                                if (!choice) return;
                                set({
                                    connections: [
                                        ...rules.connections,
                                        {
                                            provider: choice.provider,
                                            keyId: choice.keyId,
                                            models: null,
                                            share: null,
                                            dayRequests: null,
                                            maxPercent: null
                                        }
                                    ]
                                });
                            }}
                        />
                    ) : null}
                </>
            ) : null}
            <label className={cn(settingType.body, "flex flex-col gap-1.5")}>
                <span className="font-medium">{t("apiKeys.polar.app.strategy")}</span>
                <Select
                    value={rules.strategy}
                    options={APP_STRATEGIES.map((strategy) => ({
                        value: strategy,
                        label: t(`apiKeys.polar.app.strategies.${strategy}`)
                    }))}
                    onValueChange={(strategy) => set({ strategy: strategy as AppStrategy })}
                />
            </label>
            <label className={cn(settingType.body, "flex min-h-6 items-center gap-2")}>
                <Switch
                    checked={rules.codeChooses}
                    aria-label={t("apiKeys.polar.app.codeChooses")}
                    onChange={(codeChooses) => set({ codeChooses })}
                />
                {t("apiKeys.polar.app.codeChooses")}
            </label>

            <div className="flex flex-col gap-2">
                <span className={cn(settingType.body, "font-medium")}>
                    {t("apiKeys.polar.app.aliases")}
                </span>
                <span className={settingType.hint}>{t("apiKeys.polar.app.aliasesHint")}</span>
                {rules.aliases.map((alias, index) => (
                    <div
                        key={alias.name}
                        className="flex flex-col gap-1 rounded-md border border-border p-2"
                    >
                        <div className="flex items-center gap-1">
                            <code className="min-w-0 flex-1 truncate" title={alias.name}>{alias.name}</code>
                            <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                aria-label={t("apiKeys.polar.app.remove")}
                                onClick={() => editAlias(index, null)}
                            >
                                <X className="size-4" />
                            </Button>
                        </div>
                        {alias.targets.map((target, at) => (
                            <div key={`${target.provider} ${target.model}`} className="flex gap-1">
                                <span className={cn(settingType.body, "min-w-0 flex-1 truncate")}>
                                    {at + 1}. {target.model}
                                </span>
                                <Button
                                    type="button"
                                    size="sm"
                                    variant="ghost"
                                    disabled={at === 0}
                                    aria-label={t("apiKeys.polar.app.moveUp")}
                                    onClick={() =>
                                        editAlias(index, {
                                            ...alias,
                                            targets: moved(alias.targets, at, at - 1)
                                        })
                                    }
                                >
                                    <ArrowUp className="size-4" />
                                </Button>
                                <Button
                                    type="button"
                                    size="sm"
                                    variant="ghost"
                                    disabled={alias.targets.length === 1}
                                    aria-label={t("apiKeys.polar.app.remove")}
                                    onClick={() =>
                                        editAlias(index, {
                                            ...alias,
                                            targets: alias.targets.filter((_, i) => i !== at)
                                        })
                                    }
                                >
                                    <X className="size-4" />
                                </Button>
                            </div>
                        ))}
                        <Select
                            value=""
                            placeholder={t("apiKeys.polar.app.addModel")}
                            options={[
                                ...targets
                            ]}
                            onValueChange={(value) => {
                                const found = targets.find((entry) => entry.value === value);
                                const has = alias.targets.some(
                                    (x) =>
                                        x.model === found?.target.model &&
                                        x.provider === found?.target.provider
                                );
                                if (found && !has && alias.targets.length < 20)
                                    editAlias(index, {
                                        ...alias,
                                        targets: [...alias.targets, found.target]
                                    });
                            }}
                        />
                    </div>
                ))}
                <div className="flex gap-2">
                    <Input
                        value={aliasName}
                        maxLength={60}
                        aria-label={t("apiKeys.polar.app.aliasName")}
                        placeholder={t("apiKeys.polar.app.aliasName")}
                        onChange={(event) => setAliasName(event.target.value)}
                    />
                    <Button
                        type="button"
                        variant="outline"
                        disabled={!aliasName.trim() || targets.length === 0}
                        onClick={addAlias}
                    >
                        {t("apiKeys.polar.app.addAlias")}
                    </Button>
                </div>
            </div>

            <div className="flex flex-wrap gap-3">
                {(
                    [
                        "dayTokens",
                        "dayRequests",
                        "minuteRequests",
                        "minuteTokens",
                        "maxOutputTokens"
                    ] as const
                ).map((key) => (
                    <NumberField
                        key={key}
                        label={t(`apiKeys.polar.app.limits.${key}`)}
                        value={rules[key]}
                        onChange={(value) => set({ [key]: value })}
                    />
                ))}
                <NumberField
                    decimal
                    label={t("apiKeys.polar.app.limits.dayUsd")}
                    value={rules.dayUsd}
                    onChange={(dayUsd) => set({ dayUsd })}
                />
            </div>
            <label className={cn(settingType.body, "flex flex-col gap-1.5")}>
                <span className="font-medium">{t("apiKeys.polar.app.atLimit")}</span>
                <Select
                    value={rules.atLimit}
                    options={[
                        { value: "next", label: t("apiKeys.polar.app.atLimitNext") },
                        { value: "stop", label: t("apiKeys.polar.app.atLimitStop") }
                    ]}
                    onValueChange={(atLimit) => set({ atLimit: atLimit as AppRules["atLimit"] })}
                />
            </label>
        </div>
    );
}
