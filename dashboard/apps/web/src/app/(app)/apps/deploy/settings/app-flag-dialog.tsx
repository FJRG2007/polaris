"use client";

/**
 * One feature flag: its values, and who gets which. Set once for every
 * environment, and apart for the ones that need something else.
 */

import * as core from "@polaris/core";
import * as drafts from "./app-flag-draft";
import { useState, useTransition } from "react";
import { saveAppFlagAction } from "../app-flag-actions";
import { Loader2, Plus, Trash2, X } from "lucide-react";
import type { AppFlagView } from "@/lib/deploy/app-flags";
import { JsonEditor } from "@/components/json-view";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { ProjectSettingsView } from "@/lib/deploy-project-service";
import {
    Button,
    cn,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    Input,
    SegmentedControl,
    Select,
    settingType,
    Switch,
    useResetOnOpen
} from "@polaris/ui";

type SettingsT = ReturnType<typeof useTranslations<"deploySettings">>;
const EVERYWHERE = "everywhere";
const SPLIT = "split";

const label = cn(settingType.hint, "font-medium");

/** A value by its name, or "yes" and "no" where that is all there is. */
function variantLabel(draft: drafts.FlagDraft, one: drafts.VariantDraft, t: SettingsT): string {
    if (draft.type === "boolean")
        return one.text === "true" ? t("appFlags.true") : t("appFlags.false");
    return one.name.trim() || t("appFlags.unnamed");
}

function ServeFields({
    draft,
    serve,
    onChange,
    name
}: {
    draft: drafts.FlagDraft;
    serve: drafts.ServeDraft;
    onChange: (serve: drafts.ServeDraft) => void;
    name: string;
}) {
    const t = useTranslations("deploySettings");
    const total = drafts.percentTotal(serve, draft.variants);
    return (
        <div className="flex flex-col gap-2">
            <Select
                value={serve.one ?? SPLIT}
                onValueChange={(value) =>
                    onChange({ ...serve, one: value === SPLIT ? null : value })
                }
                options={[
                    ...draft.variants.map((one) => ({
                        value: one.id,
                        label: variantLabel(draft, one, t)
                    })),
                    { value: SPLIT, label: t("appFlags.split") }
                ]}
                aria-label={name}
            />
            {serve.one === null && (
                <>
                    <div className="grid gap-x-8 gap-y-2 sm:grid-cols-2">
                        {draft.variants.map((one) => (
                            <label key={one.id} className="flex min-w-0 items-center gap-2">
                                <span className={cn(settingType.body, "min-w-0 flex-1 truncate")}>
                                    {variantLabel(draft, one, t)}
                                </span>
                                <Input
                                    className="w-20 shrink-0 text-end"
                                    inputMode="decimal"
                                    value={serve.percent[one.id] ?? ""}
                                    placeholder="0"
                                    aria-label={t("appFlags.percentOf", {
                                        name: variantLabel(draft, one, t)
                                    })}
                                    onChange={(event) =>
                                        onChange({
                                            ...serve,
                                            percent: {
                                                ...serve.percent,
                                                [one.id]: event.target.value.replace(",", ".")
                                            }
                                        })
                                    }
                                />
                                <span className={settingType.hint}>%</span>
                            </label>
                        ))}
                    </div>
                    <p className={total === 100 ? settingType.hint : settingType.error}>
                        {total === 100
                            ? t("appFlags.splitHint")
                            : t("appFlags.splitTotal", { total })}
                    </p>
                </>
            )}
        </div>
    );
}

function RuleFields({
    draft,
    rule,
    number,
    onChange,
    onRemove
}: {
    draft: drafts.FlagDraft;
    rule: drafts.RuleDraft;
    number: number;
    onChange: (rule: drafts.RuleDraft) => void;
    onRemove: () => void;
}) {
    const t = useTranslations("deploySettings");
    const change = (index: number, part: Partial<drafts.ConditionDraft>) =>
        onChange({
            ...rule,
            conditions: rule.conditions.map((one, at) => (at === index ? { ...one, ...part } : one))
        });
    return (
        <div className="flex flex-col gap-2 rounded-md border border-border/60 p-3">
            <div className="flex items-center justify-between gap-2">
                <span className={label}>{t("appFlags.rule", { number })}</span>
                <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    onClick={onRemove}
                    aria-label={t("appFlags.removeRule", { number })}
                    title={t("appFlags.removeRule", { number })}
                >
                    <Trash2 className="size-4" />
                </Button>
            </div>
            {rule.conditions.map((condition, index) => (
                <div key={index} className="flex flex-wrap items-center gap-2">
                    <Input
                        className="min-w-0 flex-[1_1_8rem]"
                        value={condition.attribute}
                        spellCheck={false}
                        autoCapitalize="none"
                        placeholder="plan"
                        aria-label={t("appFlags.attribute")}
                        onChange={(event) => change(index, { attribute: event.target.value })}
                    />
                    <div className="min-w-0 flex-[1_1_9rem]">
                        <Select
                            value={condition.operator}
                            onValueChange={(value) =>
                                change(index, { operator: value as core.FlagOperator })
                            }
                            options={core.FLAG_OPERATORS.map((operator) => ({
                                value: operator,
                                label: t(`appFlags.operators.${operator}`)
                            }))}
                            aria-label={t("appFlags.operator")}
                        />
                    </div>
                    {!core.VALUELESS_OPERATORS.includes(condition.operator) && (
                        <Input
                            className="min-w-0 flex-[1_1_9rem]"
                            value={condition.values}
                            spellCheck={false}
                            autoCapitalize="none"
                            placeholder="pro, team"
                            aria-label={t("appFlags.values")}
                            onChange={(event) => change(index, { values: event.target.value })}
                        />
                    )}
                    {rule.conditions.length > 1 && (
                        <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            onClick={() =>
                                onChange({
                                    ...rule,
                                    conditions: rule.conditions.filter((_, at) => at !== index)
                                })
                            }
                            aria-label={t("appFlags.removeCondition")}
                            title={t("appFlags.removeCondition")}
                        >
                            <X className="size-4" />
                        </Button>
                    )}
                </div>
            ))}
            {rule.conditions.length < core.MAX_FLAG_CONDITIONS && (
                <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="w-fit"
                    onClick={() =>
                        onChange({
                            ...rule,
                            conditions: [...rule.conditions, drafts.EMPTY_CONDITION]
                        })
                    }
                >
                    <Plus className="size-4" /> {t("appFlags.addCondition")}
                </Button>
            )}
            <span className={label}>{t("appFlags.thenServe")}</span>
            <ServeFields
                draft={draft}
                serve={rule.serve}
                onChange={(serve) => onChange({ ...rule, serve })}
                name={t("appFlags.thenServe")}
            />
        </div>
    );
}

function StateFields({
    draft,
    state,
    onChange
}: {
    draft: drafts.FlagDraft;
    state: drafts.StateDraft;
    onChange: (state: drafts.StateDraft) => void;
}) {
    const t = useTranslations("deploySettings");
    const options = draft.variants.map((one) => ({
        value: one.id,
        label: variantLabel(draft, one, t)
    }));
    const addRule = () =>
        onChange({
            ...state,
            rules: [
                ...state.rules,
                {
                    id: drafts.newId(),
                    conditions: [drafts.EMPTY_CONDITION],
                    serve: { one: draft.variants[0]!.id, percent: {} }
                }
            ]
        });
    return (
        <div className="flex flex-col gap-3">
            <label className="flex items-center justify-between gap-3">
                <span className={settingType.body}>{t("appFlags.on")}</span>
                <Switch
                    checked={state.enabled}
                    onChange={(enabled) => onChange({ ...state, enabled })}
                    aria-label={t("appFlags.on")}
                />
            </label>
            {state.rules.map((rule, index) => (
                <RuleFields
                    key={rule.id}
                    draft={draft}
                    rule={rule}
                    number={index + 1}
                    onChange={(next) =>
                        onChange({
                            ...state,
                            rules: state.rules.map((one) => (one.id === rule.id ? next : one))
                        })
                    }
                    onRemove={() =>
                        onChange({
                            ...state,
                            rules: state.rules.filter((one) => one.id !== rule.id)
                        })
                    }
                />
            ))}
            {state.rules.length < core.MAX_FLAG_RULES && (
                <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    className="w-fit"
                    onClick={addRule}
                >
                    <Plus className="size-4" /> {t("appFlags.addRule")}
                </Button>
            )}
            <div className="flex flex-col gap-1.5">
                <span className={label}>
                    {state.rules.length > 0 ? t("appFlags.otherwise") : t("appFlags.everybody")}
                </span>
                <ServeFields
                    draft={draft}
                    serve={state.serve}
                    onChange={(serve) => onChange({ ...state, serve })}
                    name={
                        state.rules.length > 0 ? t("appFlags.otherwise") : t("appFlags.everybody")
                    }
                />
            </div>
            <label className="flex flex-col gap-1.5">
                <span className={label}>{t("appFlags.whileOff")}</span>
                <Select
                    value={state.off}
                    onValueChange={(off) => onChange({ ...state, off })}
                    options={options}
                    aria-label={t("appFlags.whileOff")}
                />
            </label>
        </div>
    );
}

function VariantFields({
    draft,
    onChange
}: {
    draft: drafts.FlagDraft;
    onChange: (draft: drafts.FlagDraft) => void;
}) {
    const t = useTranslations("deploySettings");
    const change = (id: string, part: Partial<drafts.VariantDraft>) =>
        onChange({
            ...draft,
            variants: draft.variants.map((one) => (one.id === id ? { ...one, ...part } : one))
        });
    return (
        <div className="flex flex-col gap-2">
            <span className={label}>{t("appFlags.variants")}</span>
            {draft.variants.map((one) => {
                const wrong =
                    one.text.trim() !== "" && drafts.valueOf(draft.type, one.text) === undefined;
                const value = {
                    value: one.text,
                    spellCheck: false,
                    "aria-invalid": wrong || undefined,
                    "aria-label": t("appFlags.variantValue", {
                        name: one.name || t("appFlags.unnamed")
                    }),
                    onChange: (event: { target: { value: string } }) =>
                        change(one.id, { text: event.target.value })
                };
                return (
                    <div key={one.id} className="flex flex-wrap items-start gap-2">
                        <Input
                            className="min-w-0 flex-[1_1_8rem]"
                            value={one.name}
                            spellCheck={false}
                            autoCapitalize="none"
                            aria-label={t("appFlags.variantName")}
                            onChange={(event) => change(one.id, { name: event.target.value })}
                        />
                        <div className="min-w-0 flex-[2_1_12rem]">
                            {draft.type === "json" ? (
                                <JsonEditor
                                    value={one.text}
                                    label={value["aria-label"]}
                                    className="max-h-60"
                                    onChange={(text) => change(one.id, { text })}
                                />
                            ) : (
                                <Input
                                    inputMode={draft.type === "number" ? "decimal" : undefined}
                                    {...value}
                                />
                            )}
                        </div>
                        {draft.variants.length > 1 && (
                            <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                onClick={() => onChange(drafts.withoutVariant(draft, one.id))}
                                aria-label={t("appFlags.removeVariant", {
                                    name: one.name || t("appFlags.unnamed")
                                })}
                                title={t("appFlags.removeVariant", {
                                    name: one.name || t("appFlags.unnamed")
                                })}
                            >
                                <X className="size-4" />
                            </Button>
                        )}
                    </div>
                );
            })}
            {draft.variants.length < core.MAX_FLAG_VARIANTS && (
                <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="w-fit"
                    onClick={() =>
                        onChange({
                            ...draft,
                            variants: [
                                ...draft.variants,
                                {
                                    id: drafts.newId(),
                                    name: "",
                                    text: draft.type === "json" ? "{}" : ""
                                }
                            ]
                        })
                    }
                >
                    <Plus className="size-4" /> {t("appFlags.addVariant")}
                </Button>
            )}
        </div>
    );
}

export function AppFlagDialog({
    settings,
    flag,
    environmentId,
    open,
    onClose,
    onSaved
}: {
    settings: ProjectSettingsView;
    /** Null on a new one. */
    flag: AppFlagView | null;
    /** The environment the list was showing, where the form opens. */
    environmentId: string | null;
    open: boolean;
    onClose: () => void;
    onSaved: (flag: AppFlagView) => void;
}) {
    const t = useTranslations("deploySettings");
    const [draft, setDraft] = useState<drafts.FlagDraft>(() => drafts.emptyDraft());
    const [place, setPlace] = useState<string>(EVERYWHERE);
    const [error, setError] = useState<string | null>(null);
    const [pending, startTransition] = useTransition();
    useResetOnOpen(open, () => {
        setDraft(flag ? drafts.draftOf(flag) : drafts.emptyDraft());
        setPlace(environmentId ?? EVERYWHERE);
        setError(null);
    });
    const edit = (next: drafts.FlagDraft) => {
        setError(null);
        setDraft(next);
    };

    const parsed = core.appFlagInputSchema.safeParse(
        drafts.inputOf(draft, {
            projectId: settings.id,
            ...(flag ? { id: flag.id, revision: flag.revision } : {})
        })
    );
    const keyWrong =
        draft.key.trim() !== "" && !core.appFlagKeySchema.safeParse(draft.key).success;
    const named = draft.variants.map((one) => one.name.trim());
    const variantTwice = new Set(named).size !== named.length;
    const own = place === EVERYWHERE ? draft.everywhere : draft.environments[place];

    function setState(state: drafts.StateDraft) {
        edit(
            place === EVERYWHERE
                ? { ...draft, everywhere: state }
                : { ...draft, environments: { ...draft.environments, [place]: state } }
        );
    }
    function follow() {
        const { [place]: _own, ...environments } = draft.environments;
        edit({ ...draft, environments });
    }

    function submit() {
        if (!parsed.success || pending) return;
        setError(null);
        startTransition(async () => {
            const result = await saveAppFlagAction(parsed.data).catch(() => ({
                error: t("appFlags.failed"),
                flag: undefined
            }));
            if (result.flag) onSaved(result.flag);
            else setError(result.error ?? t("appFlags.failed"));
        });
    }

    return (
        <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
            <DialogContent className="max-w-2xl">
                <DialogHeader>
                    <DialogTitle>{flag ? flag.key : t("appFlags.addTitle")}</DialogTitle>
                    <DialogDescription>{t("appFlags.formHint")}</DialogDescription>
                </DialogHeader>
                <form
                    className="flex flex-col gap-4"
                    onSubmit={(event) => {
                        event.preventDefault();
                        submit();
                    }}
                >
                    {!flag && (
                        <>
                            <label className="flex flex-col gap-1.5">
                                <span className={label}>
                                    {t("appFlags.key")}
                                    <span aria-hidden="true"> *</span>
                                </span>
                                <Input
                                    value={draft.key}
                                    spellCheck={false}
                                    autoCapitalize="none"
                                    autoComplete="off"
                                    placeholder="new-checkout"
                                    aria-invalid={keyWrong || undefined}
                                    onChange={(event) =>
                                        edit({ ...draft, key: event.target.value })
                                    }
                                />
                                <span className={keyWrong ? settingType.error : settingType.hint}>
                                    {keyWrong ? t("appFlags.keyWrong") : t("appFlags.keyHint")}
                                </span>
                            </label>
                            <div className="flex flex-col gap-1.5">
                                <span className={label}>{t("appFlags.type")}</span>
                                <SegmentedControl
                                    size="sm"
                                    value={draft.type}
                                    onValueChange={(type) =>
                                        edit({
                                            ...drafts.emptyDraft(type),
                                            key: draft.key,
                                            description: draft.description,
                                            clientVisible: draft.clientVisible
                                        })
                                    }
                                    options={core.APP_FLAG_TYPES.map((type) => ({
                                        value: type,
                                        label: t(`appFlags.types.${type}`)
                                    }))}
                                    aria-label={t("appFlags.type")}
                                />
                            </div>
                        </>
                    )}
                    <label className="flex flex-col gap-1.5">
                        <span className={label}>{t("appFlags.description")}</span>
                        <Input
                            value={draft.description}
                            maxLength={300}
                            onChange={(event) =>
                                edit({ ...draft, description: event.target.value })
                            }
                        />
                    </label>
                    {draft.type !== "boolean" && (
                        <VariantFields draft={draft} onChange={edit} />
                    )}
                    {variantTwice && (
                        <p className={settingType.error}>{t("appFlags.variantTwice")}</p>
                    )}

                    <div className="flex flex-col gap-1.5">
                        <span className={label}>{t("appFlags.where")}</span>
                        <Select
                            value={place}
                            onValueChange={setPlace}
                            options={[
                                { value: EVERYWHERE, label: t("appFlags.everywhere") },
                                ...settings.environments.map((environment) => ({
                                    value: environment.id,
                                    label: draft.environments[environment.id]
                                        ? t("appFlags.setApart", { name: environment.name })
                                        : environment.name
                                }))
                            ]}
                            aria-label={t("appFlags.where")}
                        />
                    </div>
                    {own ? (
                        <>
                            <StateFields draft={draft} state={own} onChange={setState} />
                            {place !== EVERYWHERE && (
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    className="w-fit"
                                    onClick={follow}
                                >
                                    {t("appFlags.followAll")}
                                </Button>
                            )}
                        </>
                    ) : (
                        <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border/60 p-3">
                            <p className={cn(settingType.hint, "min-w-0 flex-[1_1_14rem]")}>
                                {t("appFlags.sameAsAll")}
                            </p>
                            <Button
                                type="button"
                                variant="secondary"
                                size="sm"
                                onClick={() => setState(draft.everywhere)}
                            >
                                {t("appFlags.ownSettings")}
                            </Button>
                        </div>
                    )}

                    <label className="flex items-start justify-between gap-3 rounded-md border border-border/60 p-3">
                        <span className="min-w-0">
                            <span className={cn(settingType.body, "block font-medium")}>
                                {t("appFlags.clientVisible")}
                            </span>
                            <span className={cn(settingType.hint, "block")}>
                                {t("appFlags.clientVisibleHint")}
                            </span>
                        </span>
                        <Switch
                            checked={draft.clientVisible}
                            onChange={(clientVisible) => edit({ ...draft, clientVisible })}
                            aria-label={t("appFlags.clientVisible")}
                        />
                    </label>

                    {error && <p className={settingType.error}>{error}</p>}
                    <div className="flex flex-wrap justify-end gap-2">
                        <Button type="button" variant="ghost" onClick={onClose}>
                            {t("appFlags.cancel")}
                        </Button>
                        <Button type="submit" disabled={!parsed.success || pending}>
                            {pending && <Loader2 className="size-4 animate-spin" />}
                            {t("appFlags.save")}
                        </Button>
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    );
}
