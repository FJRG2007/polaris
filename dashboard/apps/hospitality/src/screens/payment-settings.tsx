"use client";

/**
 * The venue's own ways to pay and its tipping, inside the venue settings.
 * A saved tender is never removed, only stopped (archived) and offered again
 * later, so an old receipt or Z still finds its name; one added and stopped
 * before saving simply goes. Also how the shift's tips are shared at close.
 */

import { randomUuid } from "@polaris/core/random-uuid";
import { TOUCH, TOUCH_TALL } from "./touch";
import { useState } from "react";
import { Field } from "./menu-screen";
import { useHospitalityT } from "./i18n";
import { Archive, Plus, RotateCcw } from "lucide-react";
import { Button, Input, Select, Switch, cn } from "@polaris/ui";
import { MAX_TENDERS, TENDER_PRESETS, nameTaken, type Tender } from "../model/tenders";
import {
    TIP_POOL_MODES,
    TIP_ROLES,
    pointsText,
    typedPoints,
    type TipPool,
    type TipPoolMode,
    type TipRole
} from "../model/tip-pool";

type Rule = "inDrawer" | "change" | "refundSameWay";

export function TendersEditor(props: {
    value: Tender[];
    saved: ReadonlySet<string>;
    onChange: (value: Tender[]) => void;
}) {
    const t = useHospitalityT();
    const [draft, setDraft] = useState("");
    const all = props.value;
    const full = all.length >= MAX_TENDERS;
    const canAdd = draft.trim() !== "" && !full && !nameTaken(all, draft);
    const add = (tender: Omit<Tender, "id" | "archived">) => {
        props.onChange([
            ...all,
            { id: randomUuid(), archived: false, ...tender, name: tender.name.trim() }
        ]);
    };
    const addTyped = () => {
        if (!canAdd) return;
        add({ name: draft, inDrawer: false, change: false, refundSameWay: true });
        setDraft("");
    };
    const update = (id: string, patch: Partial<Tender>) =>
        props.onChange(all.map((x) => (x.id === id ? { ...x, ...patch } : x)));
    // Never saved: nothing names it yet, so it goes rather than being kept archived.
    const stop = (x: Tender) =>
        props.saved.has(x.id)
            ? update(x.id, { archived: true })
            : props.onChange(all.filter((y) => y.id !== x.id));
    const offered = all.filter((x) => !x.archived);
    const stopped = all.filter((x) => x.archived);
    const presets = TENDER_PRESETS.map((p) => ({
        ...p,
        label: p.name ?? t(`tenders.${p.key}` as "tenders.giftCard")
    }));

    return (
        <fieldset className="flex min-w-0 flex-col gap-2">
            <legend className="text-sm font-medium">{t("tenders.title")}</legend>
            <p className="text-xs text-muted-foreground">{t("tenders.hint")}</p>
            {offered.length === 0 ? (
                <p className="text-xs text-muted-foreground">{t("tenders.empty")}</p>
            ) : null}
            <ul className="flex min-w-0 flex-col gap-2">
                {offered.map((x) => {
                    const duplicate = nameTaken(all, x.name, x.id);
                    const blank = x.name.trim() === "";
                    return (
                        <li
                            key={x.id}
                            className="flex min-w-0 flex-col gap-1 rounded-md border p-3"
                        >
                            <div className="flex min-w-0 items-end gap-2">
                                <div className="min-w-0 flex-1">
                                    <Field label={`${t("tenders.name")} *`}>
                                        <Input
                                            value={x.name}
                                            maxLength={40}
                                            onChange={(e) => update(x.id, { name: e.target.value })}
                                            aria-invalid={duplicate || blank}
                                            aria-describedby={`tender-${x.id}`}
                                        />
                                    </Field>
                                </div>
                                <Button
                                    type="button"
                                    className={cn("shrink-0", TOUCH)}
                                    variant="ghost"
                                    size="icon"
                                    aria-label={t("tenders.archive", { name: x.name })}
                                    title={t("tenders.archive", { name: x.name })}
                                    onClick={() => stop(x)}
                                >
                                    <Archive aria-hidden />
                                </Button>
                            </div>
                            {duplicate || blank ? (
                                <span id={`tender-${x.id}`} className="text-xs text-danger-ink">
                                    {duplicate ? t("tenders.duplicate") : t("tenders.noName")}
                                </span>
                            ) : null}
                            <RuleSwitch
                                tender={x}
                                rule="inDrawer"
                                label={t("tenders.inDrawer")}
                                hint={t("tenders.inDrawerHint")}
                                onChange={update}
                            />
                            <RuleSwitch
                                tender={x}
                                rule="change"
                                label={t("tenders.change")}
                                hint={t("tenders.changeHint")}
                                onChange={update}
                            />
                            <RuleSwitch
                                tender={x}
                                rule="refundSameWay"
                                label={t("tenders.refundSameWay")}
                                hint={
                                    x.refundSameWay
                                        ? t("tenders.refundSame")
                                        : t("tenders.refundCash")
                                }
                                onChange={update}
                            />
                        </li>
                    );
                })}
            </ul>
            {stopped.length > 0 ? (
                <ul className="flex min-w-0 flex-col gap-1">
                    {stopped.map((x) => (
                        <li key={x.id} className="flex min-w-0 items-center gap-2 text-sm">
                            <span className="min-w-0 flex-1">
                                <span className="block truncate" title={x.name}>
                                    {x.name}
                                </span>
                                <span className="block text-xs text-muted-foreground">
                                    {t("tenders.archived")}
                                </span>
                            </span>
                            <Button
                                type="button"
                                className={cn("shrink-0", TOUCH)}
                                variant="ghost"
                                size="icon"
                                aria-disabled={nameTaken(all, x.name, x.id)}
                                aria-label={t("tenders.restore", { name: x.name })}
                                title={
                                    nameTaken(all, x.name, x.id)
                                        ? t("tenders.duplicate")
                                        : t("tenders.restore", { name: x.name })
                                }
                                onClick={() => {
                                    if (!nameTaken(all, x.name, x.id))
                                        update(x.id, { archived: false });
                                }}
                            >
                                <RotateCcw aria-hidden />
                            </Button>
                        </li>
                    ))}
                </ul>
            ) : null}
            <div
                className="flex min-w-0 flex-wrap gap-2"
                role="group"
                aria-label={t("tenders.presets")}
            >
                {presets.map((p) => {
                    const taken = nameTaken(all, p.label);
                    return (
                        <Button
                            key={p.key}
                            type="button"
                            className={cn("min-w-0 max-w-full", TOUCH)}
                            variant="outline"
                            size="sm"
                            disabled={taken || full}
                            onClick={() =>
                                add({
                                    name: p.label,
                                    inDrawer: p.inDrawer,
                                    change: p.change,
                                    refundSameWay: p.refundSameWay
                                })
                            }
                        >
                            <Plus aria-hidden />{" "}
                            <span className="min-w-0 truncate" title={p.label}>
                                {p.label}
                            </span>
                        </Button>
                    );
                })}
            </div>
            <div className="flex min-w-0 gap-2">
                <Input
                    value={draft}
                    maxLength={40}
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={(e) => {
                        if (e.key === "Enter") {
                            e.preventDefault();
                            addTyped();
                        }
                    }}
                    placeholder={t("tenders.new")}
                    aria-label={t("tenders.new")}
                    aria-invalid={nameTaken(all, draft)}
                />
                <Button
                    type="button"
                    className={cn("shrink-0", TOUCH)}
                    variant="outline"
                    disabled={!canAdd}
                    aria-disabled={!canAdd}
                    onClick={addTyped}
                >
                    <Plus aria-hidden /> {t("tenders.add")}
                </Button>
            </div>
            {nameTaken(all, draft) ? (
                <p className="text-xs text-danger-ink">{t("tenders.duplicate")}</p>
            ) : full ? (
                <p className="text-xs text-muted-foreground">{t("tenders.full")}</p>
            ) : null}
        </fieldset>
    );
}

function RuleSwitch(props: {
    tender: Tender;
    rule: Rule;
    label: string;
    hint: string;
    onChange: (id: string, patch: Partial<Tender>) => void;
}) {
    return (
        <label className={`flex min-h-8 items-center justify-between gap-3 text-sm ${TOUCH_TALL}`}>
            <span className="min-w-0">
                <span className="block font-medium">{props.label}</span>
                <span className="block text-muted-foreground">{props.hint}</span>
            </span>
            <Switch
                checked={props.tender[props.rule]}
                onChange={(on) => props.onChange(props.tender.id, { [props.rule]: on })}
                aria-label={`${props.tender.name}: ${props.label}`}
            />
        </label>
    );
}

export function TipsEditor(props: {
    enabled: boolean;
    percents: string;
    valid: boolean;
    onEnabled: (on: boolean) => void;
    onPercents: (text: string) => void;
}) {
    const t = useHospitalityT();
    return (
        <fieldset className="flex min-w-0 flex-col gap-2">
            <legend className="text-sm font-medium">{t("tips.title")}</legend>
            <label
                className={`flex min-h-8 items-center justify-between gap-3 text-sm ${TOUCH_TALL}`}
            >
                <span className="min-w-0">
                    <span className="block font-medium">{t("tips.enabled")}</span>
                    <span className="block text-muted-foreground">
                        {props.enabled ? t("tips.on") : t("tips.off")}
                    </span>
                </span>
                <Switch
                    checked={props.enabled}
                    onChange={props.onEnabled}
                    aria-label={t("tips.enabled")}
                />
            </label>
            {props.enabled ? (
                <Field label={`${t("tips.percents")} *`}>
                    <Input
                        value={props.percents}
                        onChange={(e) => props.onPercents(e.target.value)}
                        inputMode="numeric"
                        placeholder="5, 10"
                        aria-invalid={!props.valid}
                        aria-describedby="tip-percents"
                    />
                    <span
                        id="tip-percents"
                        className={cn(
                            "text-xs",
                            props.valid ? "text-muted-foreground" : "text-danger-ink"
                        )}
                    >
                        {props.valid ? t("tips.percentsHint") : t("tips.badPercents")}
                    </span>
                </Field>
            ) : null}
        </fieldset>
    );
}

/**
 * How the shift's tips are shared at close: not pooled (as before), equally
 * among who worked, by hours worked, or by points per role. The points are
 * typed per role and only asked for when they are used; `onChange` hands
 * over null while one of them cannot be read.
 */
export function TipPoolEditor(props: {
    value: TipPool;
    onChange: (value: TipPool | null) => void;
}) {
    const t = useHospitalityT();
    const [mode, setMode] = useState<TipPoolMode>(props.value.mode);
    const [texts, setTexts] = useState<Record<TipRole, string>>(
        () =>
            Object.fromEntries(
                TIP_ROLES.map((r) => [r, pointsText(props.value.points[r])])
            ) as Record<TipRole, string>
    );
    const emit = (nextMode: TipPoolMode, nextTexts: Record<TipRole, string>) => {
        const parsed = TIP_ROLES.map((r) => [r, typedPoints(nextTexts[r])] as const);
        // Points that are not used never block a save: the venue keeps the ones it had.
        if (nextMode === "points" && parsed.some(([, v]) => v === null))
            return props.onChange(null);
        props.onChange({
            mode: nextMode,
            points: Object.fromEntries(
                parsed.map(([r, v]) => [r, v ?? props.value.points[r]])
            ) as Record<TipRole, number>
        });
    };
    return (
        <fieldset className="flex min-w-0 flex-col gap-2">
            <legend className="text-sm font-medium">{t("tipPool.title")}</legend>
            <Field label={t("tipPool.mode")}>
                <Select
                    value={mode}
                    onValueChange={(value) => {
                        const next = value as TipPoolMode;
                        setMode(next);
                        emit(next, texts);
                    }}
                    options={TIP_POOL_MODES.map((m) => ({
                        value: m,
                        label: t(`tipPool.modes.${m}`)
                    }))}
                />
            </Field>
            <p className="text-xs text-muted-foreground">{t(`tipPool.hints.${mode}`)}</p>
            {mode === "points" ? (
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                    {TIP_ROLES.map((r) => {
                        const bad = typedPoints(texts[r]) === null;
                        return (
                            <Field key={r} label={t(`tipPool.roles.${r}`)}>
                                <Input
                                    value={texts[r]}
                                    inputMode="decimal"
                                    aria-invalid={bad || undefined}
                                    aria-describedby={`points-${r}`}
                                    onChange={(e) => {
                                        const next = { ...texts, [r]: e.target.value };
                                        setTexts(next);
                                        emit(mode, next);
                                    }}
                                />
                                <span
                                    id={`points-${r}`}
                                    className={cn(
                                        "truncate text-xs",
                                        bad ? "text-danger-ink" : "text-muted-foreground"
                                    )}
                                >
                                    {bad ? t("tipPool.badPoints") : t("tipPool.points")}
                                </span>
                            </Field>
                        );
                    })}
                </div>
            ) : null}
        </fieldset>
    );
}
