"use client";

/**
 * Polar's model groups: the groups, what each has used this month, and the
 * dialog that edits one - its models in order (dragged or moved with the
 * arrows), the key each spends, and its monthly limits.
 */

import { useDisplayFormat } from "@/components/display-format";
import type { ModelChoice } from "@/lib/polar/shared";
import { useCallback, useEffect, useState } from "react";
import { useConfirm } from "@/components/confirm-dialog";
import { forgetPickerModels } from "@/components/model-picker";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { targetKey, type RouteTarget } from "@/lib/polar/routing";
import { useSettingsModels } from "@/components/polar/settings-models";
import { keyOptions, modelLabel } from "@/components/polar/routing-editor";
import { ModelSelector, type ModelSelectorProvider } from "@/components/polar/elements/model-selector";
import {
    GROUP_MEMBERS_MOST,
    GROUP_MODES,
    GROUP_NAME_MOST,
    MODEL_GROUP_PROVIDER,
    groupCapReached,
    groupInputSchema,
    type GroupMode
} from "@/lib/polar/groups/shared";
import {
    Button,
    Card,
    CardBody,
    Dialog,
    DialogContent,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    Input,
    Select,
    Skeleton,
    cn,
    moved,
    settingType,
    useListOrder,
    useToast
} from "@polaris/ui";
import { ArrowDown, ArrowUp, GripVertical, Pencil, Plus, Trash2 } from "lucide-react";
import {
    deleteModelGroupAction,
    loadModelGroupsAction,
    saveModelGroupAction,
    type ModelGroupRow,
    type ModelGroupScreen
} from "./model-group-actions";

const ANY_KEY = "any";

const FIELD_TRIGGER = cn(
    settingType.body,
    "flex h-9 w-full min-w-0 items-center justify-between gap-2 rounded-md border border-border bg-field px-3 text-foreground hover:bg-card-hover"
);

export function PolarModelGroups({ readOnly }: { readOnly: boolean }) {
    const display = useDisplayFormat();
    const t = useTranslations("polar");
    const toast = useToast();
    const [confirm, confirmElement] = useConfirm();
    const { answer } = useSettingsModels();
    // A group is made of models, never of other groups.
    const providers = answer?.providers?.filter((entry) => entry.provider !== MODEL_GROUP_PROVIDER) ?? null;
    const [screen, setScreen] = useState<ModelGroupScreen | null>(null);
    const [failed, setFailed] = useState(false);
    const [editing, setEditing] = useState<ModelGroupRow | "new" | null>(null);

    const load = useCallback(() => {
        setFailed(false);
        loadModelGroupsAction().then(
            (result) => (result.screen ? setScreen(result.screen) : setFailed(true)),
            () => setFailed(true)
        );
    }, []);
    useEffect(load, [load]);

    const changed = () => {
        forgetPickerModels();
        load();
    };
    const remove = async (group: ModelGroupRow) => {
        const ok = await confirm({
            title: t("modelGroups.deleteTitle", { name: group.name }),
            description: t("modelGroups.deleteBody"),
            confirmLabel: t("modelGroups.delete"),
            danger: true
        });
        if (!ok) return;
        const result = await deleteModelGroupAction(group.id).catch(() => ({ error: t("modelGroups.errors.failed") }));
        if (result.error) toast.show({ title: result.error });
        changed();
    };
    const used = (group: ModelGroupRow) => {
        const usd = `$${group.spend.usd.toFixed(2)}`;
        const tokens = display.number(group.spend.tokens);
        return [
            group.monthlyUsd === null ? usd : t("modelGroups.of", { used: usd, limit: `$${group.monthlyUsd}` }),
            t("modelGroups.tokens", {
                count:
                    group.monthlyTokens === null
                        ? tokens
                        : t("modelGroups.of", { used: tokens, limit: display.number(group.monthlyTokens) })
            })
        ].join(" - ");
    };

    return (
        <section className="flex min-w-0 flex-col gap-3">
            <div className="flex min-w-0 flex-wrap items-start gap-3">
                <div className="min-w-0 flex-[1_1_16rem]">
                    <h2 className="text-sm font-medium text-foreground">{t("modelGroups.title")}</h2>
                    <p className={settingType.hint}>{t("modelGroups.intro")}</p>
                </div>
                {!readOnly && screen ? (
                    <Button type="button" size="sm" className="ms-auto" onClick={() => setEditing("new")}>
                        <Plus className="size-4 shrink-0" />
                        {t("modelGroups.new")}
                    </Button>
                ) : null}
            </div>
            {failed ? (
                <div className="flex min-w-0 flex-wrap items-center gap-3" role="alert">
                    <p className={settingType.hint}>{t("modelGroups.errors.failed")}</p>
                    <Button type="button" size="sm" variant="outline" onClick={load}>
                        {t("modelGroups.retry")}
                    </Button>
                </div>
            ) : !screen ? (
                <Card>
                    <CardBody className="flex flex-col gap-2">
                        <Skeleton className="h-10 w-full" />
                        <Skeleton className="h-10 w-full" />
                    </CardBody>
                </Card>
            ) : screen.groups.length === 0 ? (
                <p className={cn(settingType.body, "rounded-md border border-border px-3 py-5 text-center text-muted-foreground")}>
                    {t("modelGroups.empty")}
                </p>
            ) : (
                <ul className="flex flex-col divide-y divide-border rounded-md border border-border">
                    {screen.groups.map((group) => (
                        <li key={group.id} className="flex min-w-0 items-center gap-2 px-3 py-2">
                            <div className="min-w-0 flex-1">
                                <p className={cn(settingType.body, "truncate text-foreground")} title={group.name}>
                                    {group.name}
                                </p>
                                <p className={cn(settingType.small, "text-muted-foreground")}>
                                    {t(`modelGroups.modes.${group.mode}`)} -{" "}
                                    {t("modelGroups.count", { count: group.members.length })}
                                </p>
                                <p
                                    className={cn(
                                        settingType.small,
                                        "tabular-nums",
                                        groupCapReached(group, group.spend) ? "text-danger" : "text-muted-foreground"
                                    )}
                                >
                                    {used(group)}
                                    {groupCapReached(group, group.spend) ? ` - ${t("modelGroups.limitReached")}` : ""}
                                </p>
                            </div>
                            {!readOnly ? (
                                <div className="flex shrink-0 items-center">
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        size="icon-sm"
                                        aria-label={t("modelGroups.edit", { name: group.name })}
                                        onClick={() => setEditing(group)}
                                    >
                                        <Pencil className="size-4 shrink-0" />
                                    </Button>
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        size="icon-sm"
                                        aria-label={t("modelGroups.deleteTitle", { name: group.name })}
                                        onClick={() => void remove(group)}
                                    >
                                        <Trash2 className="size-4 shrink-0" />
                                    </Button>
                                </div>
                            ) : null}
                        </li>
                    ))}
                </ul>
            )}
            {editing && screen ? (
                <GroupDialog
                    group={editing === "new" ? null : editing}
                    providers={providers}
                    keys={screen.keys}
                    onClose={() => setEditing(null)}
                    onSaved={() => {
                        setEditing(null);
                        changed();
                    }}
                />
            ) : null}
            {confirmElement}
        </section>
    );
}

/** A limit as typed: empty is none, anything else must be a number. */
const limitOf = (text: string) => (text.trim() === "" ? null : Number(text));

function GroupDialog({
    group,
    providers,
    keys,
    onClose,
    onSaved
}: {
    group: ModelGroupRow | null;
    providers: ModelSelectorProvider[] | null;
    keys: ModelGroupScreen["keys"];
    onClose: () => void;
    onSaved: () => void;
}) {
    const t = useTranslations("polar");
    const [name, setName] = useState(group?.name ?? "");
    const [mode, setMode] = useState<GroupMode>(group?.mode ?? "fallback");
    const [members, setMembers] = useState<RouteTarget[]>(group?.members ?? []);
    const [usd, setUsd] = useState(group?.monthlyUsd?.toString() ?? "");
    const [tokens, setTokens] = useState(group?.monthlyTokens?.toString() ?? "");
    const [draft, setDraft] = useState<ModelChoice | null>(null);
    const [keyId, setKeyId] = useState(ANY_KEY);
    const [error, setError] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);
    const order = useListOrder(
        members.length,
        (from, to) => setMembers(moved(members, from, to)),
        members.map(targetKey)
    );
    const step = (from: number, to: number) => {
        if (to >= 0 && to < members.length) setMembers(moved(members, from, to));
    };

    const add = () => {
        if (!draft) return;
        const member: RouteTarget = {
            provider: draft.provider,
            model: draft.model,
            reasoning: "inherit",
            keyId: keyId === ANY_KEY ? null : keyId
        };
        if (members.some((other) => targetKey(other) === targetKey(member))) {
            setError(t("routing.errors.duplicate"));
            return;
        }
        setError(null);
        setMembers([...members, member]);
        setDraft(null);
        setKeyId(ANY_KEY);
    };

    const save = async () => {
        const input = {
            name,
            mode,
            members,
            monthlyUsd: limitOf(usd),
            monthlyTokens: limitOf(tokens)
        };
        if (!groupInputSchema.safeParse(input).success) {
            setError(t("modelGroups.errors.invalid"));
            return;
        }
        setSaving(true);
        const result = await saveModelGroupAction(group?.id ?? null, input).catch(() => ({
            error: t("modelGroups.errors.failed")
        }));
        setSaving(false);
        if (result.error) setError(result.error);
        else onSaved();
    };

    const keyName = (member: RouteTarget) =>
        keyOptions(t, keys, member.provider, member.keyId).find((option) => option.value === (member.keyId ?? ANY_KEY))
            ?.label;

    return (
        <Dialog open onOpenChange={(next) => !next && onClose()}>
            <DialogContent className="max-h-[85vh] max-w-lg overflow-y-auto overscroll-contain">
                <DialogHeader>
                    <DialogTitle>{group ? t("modelGroups.editTitle") : t("modelGroups.new")}</DialogTitle>
                </DialogHeader>
                <div className="flex min-w-0 flex-col gap-4">
                    <label className={cn(settingType.body, "flex flex-col gap-1 text-foreground")}>
                        {t("modelGroups.name")} *
                        <Input value={name} maxLength={GROUP_NAME_MOST} onChange={(event) => setName(event.target.value)} />
                    </label>
                    <div className="flex flex-col gap-1">
                        <span className={cn(settingType.body, "text-foreground")}>{t("modelGroups.mode")}</span>
                        <Select
                            value={mode}
                            onValueChange={(next) => setMode(next as GroupMode)}
                            options={GROUP_MODES.map((value) => ({ value, label: t(`modelGroups.modes.${value}`) }))}
                            aria-label={t("modelGroups.mode")}
                            className="w-full min-w-0"
                        />
                        <span className={cn(settingType.small, "text-muted-foreground")}>{t(`modelGroups.modeHints.${mode}`)}</span>
                    </div>
                    <div className="flex min-w-0 flex-col gap-2">
                        <span className={cn(settingType.body, "text-foreground")}>{t("modelGroups.models")} *</span>
                        {members.length > 0 ? (
                            <ol
                                {...order.listProps}
                                aria-label={t("modelGroups.models")}
                                className="flex flex-col divide-y divide-border rounded-md border border-border"
                            >
                                {members.map((member, index) => {
                                    const label = modelLabel(member, providers).label;
                                    return (
                                        <li
                                            key={targetKey(member)}
                                            {...order.rowProps(index)}
                                            className={cn(
                                                "flex min-w-0 items-center gap-2 px-2 py-2",
                                                order.dragging === index && "opacity-60",
                                                order.dropAt === index &&
                                                    order.dragging !== null &&
                                                    "shadow-[inset_0_2px_0_var(--color-primary)]"
                                            )}
                                        >
                                            <button
                                                type="button"
                                                {...order.handleProps(index, members.length)}
                                                className="shrink-0 cursor-grab rounded p-0.5 text-muted-foreground hover:text-foreground"
                                                aria-label={t("routing.fallbacks.move", { model: label })}
                                            >
                                                <GripVertical className="size-4 shrink-0" />
                                            </button>
                                            <div className="min-w-0 flex-1">
                                                <p className={cn(settingType.body, "truncate text-foreground")} title={label}>
                                                    {label}
                                                </p>
                                                <p className={cn(settingType.small, "truncate text-muted-foreground")}>
                                                    {providers?.find((entry) => entry.provider === member.provider)?.name ??
                                                        member.provider}{" "}
                                                    - {keyName(member)}
                                                </p>
                                            </div>
                                            <div className="flex shrink-0 items-center">
                                                <Button
                                                    type="button"
                                                    variant="ghost"
                                                    size="icon-sm"
                                                    disabled={index === 0}
                                                    aria-label={t("routing.fallbacks.up", { model: label })}
                                                    onClick={() => step(index, index - 1)}
                                                >
                                                    <ArrowUp className="size-4 shrink-0" />
                                                </Button>
                                                <Button
                                                    type="button"
                                                    variant="ghost"
                                                    size="icon-sm"
                                                    disabled={index === members.length - 1}
                                                    aria-label={t("routing.fallbacks.down", { model: label })}
                                                    onClick={() => step(index, index + 1)}
                                                >
                                                    <ArrowDown className="size-4 shrink-0" />
                                                </Button>
                                                <Button
                                                    type="button"
                                                    variant="ghost"
                                                    size="icon-sm"
                                                    aria-label={t("routing.fallbacks.remove", { model: label })}
                                                    onClick={() => setMembers(members.filter((_, at) => at !== index))}
                                                >
                                                    <Trash2 className="size-4 shrink-0" />
                                                </Button>
                                            </div>
                                        </li>
                                    );
                                })}
                            </ol>
                        ) : null}
                        {members.length < GROUP_MEMBERS_MOST ? (
                            <div className="flex min-w-0 flex-wrap items-center gap-2">
                                <div className="min-w-0 flex-[2_1_12rem]">
                                    <ModelSelector
                                        providers={providers ?? []}
                                        choice={draft}
                                        forCode
                                        triggerClassName={FIELD_TRIGGER}
                                        triggerLabel={t("routing.fallbacks.model")}
                                        onChoice={(choice) => {
                                            setKeyId(ANY_KEY);
                                            setDraft(choice);
                                        }}
                                    />
                                </div>
                                <Select
                                    value={keyId}
                                    onValueChange={setKeyId}
                                    options={keyOptions(t, keys, draft?.provider ?? null)}
                                    disabled={!draft}
                                    aria-label={t("routing.fallbacks.key")}
                                    className="min-w-0 flex-[1_1_8rem]"
                                />
                                <Button type="button" variant="outline" disabled={!draft} onClick={add}>
                                    {t("modelGroups.add")}
                                </Button>
                            </div>
                        ) : null}
                    </div>
                    <div className="flex min-w-0 flex-wrap gap-2">
                        <label className={cn(settingType.body, "flex min-w-0 flex-[1_1_10rem] flex-col gap-1 text-foreground")}>
                            {t("modelGroups.usdLimit")}
                            <Input type="number" min={0} step="any" value={usd} onChange={(event) => setUsd(event.target.value)} />
                        </label>
                        <label className={cn(settingType.body, "flex min-w-0 flex-[1_1_10rem] flex-col gap-1 text-foreground")}>
                            {t("modelGroups.tokenLimit")}
                            <Input type="number" min={0} step={1} value={tokens} onChange={(event) => setTokens(event.target.value)} />
                        </label>
                        <span className={cn(settingType.small, "text-muted-foreground")}>{t("modelGroups.limitHint")}</span>
                    </div>
                    {error ? (
                        <p className={cn(settingType.small, "text-danger")} role="alert">
                            {error}
                        </p>
                    ) : null}
                </div>
                <DialogFooter>
                    <Button type="button" variant="outline" onClick={onClose}>
                        {t("routing.fallbacks.cancel")}
                    </Button>
                    <Button type="button" disabled={saving} onClick={() => void save()}>
                        {t("routing.fallbacks.save")}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
