"use client";

/**
 * Routing profiles: named chains a person - or the deployment - keeps side by
 * side, one of them the default `auto` lands on, each with the strategy that
 * orders it (`router/scoring.ts`); how long a conversation stays on the model
 * that answered it; and the live record of every model the routing lands on.
 *
 * One set of components for a person's own routing in Polar's settings and the
 * deployment's in its admin settings. Controlled: profile changes go out as
 * `ProfileOp`s (`routing.ts`) for the caller to apply - through its action, or
 * locally with `localProfileOp` - and everything is text without a handler.
 */

import { useState, type ReactNode } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { NamespaceTranslator } from "@/lib/i18n/types";
import type { RouteScoreRow } from "@/lib/polar/routing-scores";
import { GripVertical, Pencil, Plus, Star, Trash2 } from "lucide-react";
import { useConfirm } from "@/components/confirm-dialog";
import {
    PROFILES_MOST,
    PROFILE_NAME_MOST,
    ROUTE_STRATEGIES,
    activeProfileOf,
    applyProfileOp,
    profilesOf,
    type PolarRouting,
    type ProfileOp,
    type RouteProfile,
    type RouteStrategy
} from "@/lib/polar/routing";
import {
    Button,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    Input,
    Select,
    Skeleton,
    Switch,
    cn,
    moved,
    useListOrder,
    type SelectOption
} from "@polaris/ui";

type Translator = NamespaceTranslator<"polar">;

/** Apply a profile change in place and hand the routing on, or say why not. */
export function localProfileOp(
    value: PolarRouting,
    op: ProfileOp,
    onChange: (next: PolarRouting) => void
): string | null {
    const result = applyProfileOp(value, op);
    if (!result.ok) return result.refusal;
    onChange(result.routing);
    return null;
}

/** A profile's name as the screen says it: the unnamed one is "Default". */
export function profileName(profile: Pick<RouteProfile, "name">, t: Translator): string {
    return profile.name || t("gatewayRouting.profiles.defaultName");
}

export function strategyOptions(t: Translator): SelectOption[] {
    return ROUTE_STRATEGIES.map((strategy) => ({
        value: strategy,
        label: t(`gatewayRouting.strategy.names.${strategy}`)
    }));
}

/**
 * The profiles, in order: drag (or the handle's keys) to reorder, the star
 * makes one the default, the pencil renames it, the bin removes it; a row is
 * picked to edit its list and its strategy below.
 */
export function ProfilesEditor({
    value,
    onOp,
    selected,
    onSelect
}: {
    value: PolarRouting;
    /** Answers the refusal key to show, or null once applied. Absent: read only. */
    onOp?: (op: ProfileOp) => string | null | void;
    /** The profile being edited; null is the default one. */
    selected: string | null;
    onSelect: (id: string) => void;
}) {
    const t = useTranslations("polar");
    const profiles = profilesOf(value);
    const active = activeProfileOf(value);
    const current = profiles.find((profile) => profile.id === selected) ?? active;
    const editable = !!onOp;
    const [naming, setNaming] = useState<"new" | RouteProfile | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [confirm, confirmElement] = useConfirm();
    const run = (op: ProfileOp): boolean => {
        const refusal = onOp?.(op);
        if (typeof refusal === "string") {
            setError(t(`gatewayRouting.errors.${refusal as "profileName"}`));
            return false;
        }
        setError(null);
        return true;
    };
    const order = useListOrder(
        profiles.length,
        (from, to) => run({ type: "reorder", ids: moved(profiles, from, to).map((profile) => profile.id) }),
        profiles.map((profile) => profile.id)
    );
    const remove = async (profile: RouteProfile) => {
        const ok = await confirm({
            title: t("gatewayRouting.profiles.removeTitle", { name: profileName(profile, t) }),
            description: t("gatewayRouting.profiles.removeBody"),
            confirmLabel: t("gatewayRouting.profiles.removeConfirm"),
            danger: true
        });
        if (ok) run({ type: "remove", id: profile.id });
    };
    const full = profiles.length >= PROFILES_MOST;

    return (
        <section className="flex min-w-0 flex-col gap-2">
            <div className="flex min-w-0 flex-wrap items-end justify-between gap-2">
                <div className="min-w-0 flex-[1_1_16rem]">
                    <h3 className="text-sm font-medium text-foreground">{t("gatewayRouting.profiles.title")}</h3>
                    <p className="text-xs text-muted-foreground">{t("gatewayRouting.profiles.intro")}</p>
                </div>
                {editable && !full ? (
                    <Button className="ms-auto" type="button" size="sm" onClick={() => setNaming("new")}>
                        <Plus className="size-4 shrink-0" />
                        {t("gatewayRouting.profiles.add")}
                    </Button>
                ) : null}
            </div>
            <ol
                {...(editable ? order.listProps : {})}
                aria-label={t("gatewayRouting.profiles.title")}
                className="flex flex-col divide-y divide-border rounded-md border border-border"
            >
                {profiles.map((profile, index) => {
                    const name = profileName(profile, t);
                    const isActive = profile.id === active.id;
                    const isSelected = profile.id === current.id;
                    return (
                        <li
                            key={profile.id}
                            {...(editable ? order.rowProps(index) : {})}
                            className={cn(
                                "flex min-w-0 items-center gap-2 px-2 py-2",
                                isSelected && "bg-surface",
                                order.dragging === index && "opacity-60",
                                order.dropAt === index &&
                                    order.dragging !== null &&
                                    "shadow-[inset_0_2px_0_var(--color-primary)]"
                            )}
                        >
                            {editable && profiles.length > 1 ? (
                                <button
                                    type="button"
                                    {...order.handleProps(index, profiles.length)}
                                    className="shrink-0 cursor-grab rounded p-0.5 text-muted-foreground hover:text-foreground"
                                    aria-label={t("gatewayRouting.profiles.move", { name })}
                                    title={t("gatewayRouting.profiles.moveHint")}
                                >
                                    <GripVertical className="size-4 shrink-0" />
                                </button>
                            ) : null}
                            <button
                                type="button"
                                onClick={() => onSelect(profile.id)}
                                aria-pressed={isSelected}
                                aria-label={t("gatewayRouting.profiles.select", { name })}
                                className="flex min-w-0 flex-1 flex-col items-start gap-0.5 text-start"
                            >
                                <span className="flex min-w-0 max-w-full items-center gap-2">
                                    <span className="min-w-0 truncate text-sm text-foreground" title={name}>
                                        {name}
                                    </span>
                                    {isActive ? (
                                        <span className="shrink-0 rounded bg-primary/10 px-1.5 py-0.5 text-[11px] text-primary">
                                            {t("gatewayRouting.profiles.defaultBadge")}
                                        </span>
                                    ) : null}
                                </span>
                                <span className="min-w-0 max-w-full truncate text-xs text-muted-foreground">
                                    {t("gatewayRouting.profiles.summary", {
                                        strategy: t(`gatewayRouting.strategy.names.${profile.strategy}`),
                                        count: profile.fallbacks.length
                                    })}
                                </span>
                            </button>
                            {editable ? (
                                <div className="flex shrink-0 items-center">
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        size="icon-sm"
                                        disabled={isActive}
                                        aria-label={t("gatewayRouting.profiles.makeDefault", { name })}
                                        title={t("gatewayRouting.profiles.makeDefaultShort")}
                                        onClick={() => run({ type: "activate", id: profile.id })}
                                    >
                                        <Star className={cn("size-4 shrink-0", isActive && "fill-current")} />
                                    </Button>
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        size="icon-sm"
                                        aria-label={t("gatewayRouting.profiles.rename", { name })}
                                        title={t("gatewayRouting.profiles.renameShort")}
                                        onClick={() => setNaming(profile)}
                                    >
                                        <Pencil className="size-4 shrink-0" />
                                    </Button>
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        size="icon-sm"
                                        disabled={profiles.length <= 1}
                                        aria-label={t("gatewayRouting.profiles.remove", { name })}
                                        title={t("gatewayRouting.profiles.removeShort")}
                                        onClick={() => void remove(profile)}
                                    >
                                        <Trash2 className="size-4 shrink-0" />
                                    </Button>
                                </div>
                            ) : null}
                        </li>
                    );
                })}
            </ol>
            {editable && full ? (
                <p className="text-xs text-muted-foreground" role="status">
                    {t("gatewayRouting.profiles.full", { most: PROFILES_MOST })}
                </p>
            ) : null}
            {error ? (
                <p className="text-xs text-danger" role="alert">
                    {error}
                </p>
            ) : null}
            <ProfileStrategy profile={current} onOp={editable ? run : undefined} />
            {editable && naming !== null ? (
                <ProfileNameDialog
                    initial={naming === "new" ? null : naming}
                    onClose={() => setNaming(null)}
                    onSave={(name) => {
                        const ok = run(
                            naming === "new" ? { type: "add", name } : { type: "rename", id: naming.id, name }
                        );
                        if (ok) setNaming(null);
                        return ok;
                    }}
                />
            ) : null}
            {confirmElement}
        </section>
    );
}

/** The picked profile's strategy, and whether it keeps to its own list. */
function ProfileStrategy({
    profile,
    onOp
}: {
    profile: RouteProfile;
    onOp?: (op: ProfileOp) => boolean;
}) {
    const t = useTranslations("polar");
    const name = profileName(profile, t);
    return (
        <ul className="flex flex-col divide-y divide-border rounded-md border border-border">
            <li className="flex min-w-0 flex-wrap items-center gap-3 px-3 py-2">
                <div className="min-w-0 flex-1">
                    <p className="text-sm text-foreground">{t("gatewayRouting.strategy.label", { name })}</p>
                    <p className="text-xs text-muted-foreground">
                        {t(`gatewayRouting.strategy.hints.${profile.strategy}`)}
                    </p>
                </div>
                <Select
                    value={profile.strategy}
                    disabled={!onOp}
                    onValueChange={(next) =>
                        onOp?.({ type: "configure", id: profile.id, strategy: next as RouteStrategy })
                    }
                    options={strategyOptions(t)}
                    aria-label={t("gatewayRouting.strategy.label", { name })}
                    className="w-40 shrink-0"
                />
            </li>
            <li className="flex min-w-0 items-center gap-3 px-3 py-2">
                <div className="min-w-0 flex-1">
                    <p className="text-sm text-foreground">{t("gatewayRouting.pool.label")}</p>
                    <p className="text-xs text-muted-foreground">{t("gatewayRouting.pool.hint")}</p>
                </div>
                <Switch
                    checked={profile.pool === "chain"}
                    disabled={!onOp}
                    aria-label={t("gatewayRouting.pool.label")}
                    onChange={(on) => onOp?.({ type: "configure", id: profile.id, pool: on ? "chain" : "automatic" })}
                />
            </li>
        </ul>
    );
}

/** A profile's name, new or changed. */
function ProfileNameDialog({
    initial,
    onClose,
    onSave
}: {
    initial: RouteProfile | null;
    onClose: () => void;
    /** Whether it was kept; the editor shows why not. */
    onSave: (name: string) => boolean;
}) {
    const t = useTranslations("polar");
    const [name, setName] = useState(initial?.name ?? "");
    const trimmed = name.trim();
    const submit = () => {
        if (trimmed) onSave(trimmed);
    };
    return (
        <Dialog open onOpenChange={(next) => !next && onClose()}>
            <DialogContent className="max-w-md">
                <DialogHeader>
                    <DialogTitle>
                        {initial ? t("gatewayRouting.profiles.renameTitle") : t("gatewayRouting.profiles.addTitle")}
                    </DialogTitle>
                    <DialogDescription>{t("gatewayRouting.profiles.nameHint")}</DialogDescription>
                </DialogHeader>
                <form
                    className="flex flex-col gap-1"
                    onSubmit={(event) => {
                        event.preventDefault();
                        submit();
                    }}
                >
                    <label className="text-sm text-foreground" htmlFor="routing-profile-name">
                        {t("gatewayRouting.profiles.name")}
                    </label>
                    <Input
                        id="routing-profile-name"
                        value={name}
                        maxLength={PROFILE_NAME_MOST}
                        autoFocus
                        onChange={(event) => setName(event.target.value)}
                    />
                </form>
                <DialogFooter>
                    <Button type="button" variant="outline" onClick={onClose}>
                        {t("gatewayRouting.profiles.cancel")}
                    </Button>
                    <Button type="button" onClick={submit} disabled={!trimmed}>
                        {t("gatewayRouting.profiles.save")}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

/** The sticky windows offered, in minutes. */
export const STICKY_CHOICES = [0, 5, 15, 30, 60, 120, 240, 720, 1440] as const;
/** The task-type shares offered. */
export const SHARE_CHOICES = [0, 0.1, 0.2, 0.3, 0.4, 0.5] as const;

function minutesLabel(minutes: number, t: Translator): string {
    if (minutes === 0) return t("gatewayRouting.sessions.stickyOff");
    return minutes < 60
        ? t("gatewayRouting.sessions.minutes", { count: minutes })
        : t("gatewayRouting.sessions.hours", { count: minutes / 60 });
}

/** How long a conversation stays on its model, the handoff note, and how far
 *  a task type moves the weights. */
export function SessionRoutingSettings({
    value,
    onChange
}: {
    value: PolarRouting;
    onChange?: (next: PolarRouting) => void;
}) {
    const t = useTranslations("polar");
    const editable = !!onChange;
    const sticky = (STICKY_CHOICES as readonly number[]).includes(value.stickyMinutes)
        ? STICKY_CHOICES
        : [...STICKY_CHOICES, value.stickyMinutes].sort((a, b) => a - b);
    const shares = (SHARE_CHOICES as readonly number[]).includes(value.taskShare)
        ? SHARE_CHOICES
        : [...SHARE_CHOICES, value.taskShare].sort((a, b) => a - b);
    return (
        <section className="flex min-w-0 flex-col gap-2">
            <div className="min-w-0">
                <h3 className="text-sm font-medium text-foreground">{t("gatewayRouting.sessions.title")}</h3>
                <p className="text-xs text-muted-foreground">{t("gatewayRouting.sessions.intro")}</p>
            </div>
            <ul className="flex flex-col divide-y divide-border rounded-md border border-border">
                <Row label={t("gatewayRouting.sessions.sticky")} hint={t("gatewayRouting.sessions.stickyHint")}>
                    <Select
                        value={String(value.stickyMinutes)}
                        disabled={!editable}
                        onValueChange={(next) => onChange?.({ ...value, stickyMinutes: Number(next) })}
                        options={sticky.map((minutes) => ({ value: String(minutes), label: minutesLabel(minutes, t) }))}
                        aria-label={t("gatewayRouting.sessions.sticky")}
                        className="w-32 shrink-0"
                    />
                </Row>
                <Row label={t("gatewayRouting.sessions.handoff")} hint={t("gatewayRouting.sessions.handoffHint")}>
                    <Switch
                        checked={value.handoffNote}
                        disabled={!editable}
                        aria-label={t("gatewayRouting.sessions.handoff")}
                        onChange={(handoffNote) => onChange?.({ ...value, handoffNote })}
                    />
                </Row>
                <Row label={t("gatewayRouting.sessions.taskShare")} hint={t("gatewayRouting.sessions.taskShareHint")}>
                    <Select
                        value={String(value.taskShare)}
                        disabled={!editable}
                        onValueChange={(next) => onChange?.({ ...value, taskShare: Number(next) })}
                        options={shares.map((share) => ({
                            value: String(share),
                            label: t("gatewayRouting.sessions.percent", { value: Math.round(share * 100) })
                        }))}
                        aria-label={t("gatewayRouting.sessions.taskShare")}
                        className="w-32 shrink-0"
                    />
                </Row>
            </ul>
        </section>
    );
}

function Row({ label, hint, children }: { label: string; hint: string; children: ReactNode }) {
    return (
        <li className="flex min-w-0 flex-wrap items-center gap-3 px-3 py-2">
            <div className="min-w-0 flex-1">
                <p className="text-sm text-foreground">{label}</p>
                <p className="text-xs text-muted-foreground">{hint}</p>
            </div>
            {children}
        </li>
    );
}

/** `rows` best first under `strategy`; a model with no evidence after every
 *  one with some, as their scores are only what the catalog says. Pure. */
export function sortedScores(rows: readonly RouteScoreRow[], strategy: RouteStrategy): RouteScoreRow[] {
    return [...rows].sort(
        (a, b) => Number(b.confidence > 0) - Number(a.confidence > 0) || b.scores[strategy] - a.scores[strategy]
    );
}

function ms(value: number | null, t: Translator): string {
    if (value === null) return t("gatewayRouting.scores.none");
    return value < 1_000
        ? t("gatewayRouting.scores.ms", { value: Math.round(value) })
        : t("gatewayRouting.scores.seconds", { value: Math.round(value / 100) / 10 });
}

/** The live record of each model: this person's success rate this week, the
 *  deployment's timings, and the score the picked profile's strategy gives. */
export function RouteScores({
    rows,
    strategy,
    failed,
    onRetry
}: {
    /** Null while they are read. */
    rows: readonly RouteScoreRow[] | null;
    strategy: RouteStrategy;
    failed?: boolean;
    onRetry?: () => void;
}) {
    const t = useTranslations("polar");
    return (
        <section className="flex min-w-0 flex-col gap-2">
            <div className="min-w-0">
                <h3 className="text-sm font-medium text-foreground">{t("gatewayRouting.scores.title")}</h3>
                <p className="text-xs text-muted-foreground">
                    {t("gatewayRouting.scores.intro", { strategy: t(`gatewayRouting.strategy.names.${strategy}`) })}
                </p>
            </div>
            {failed ? (
                <div className="flex min-w-0 flex-wrap items-center gap-3 rounded-md border border-border px-3 py-3">
                    <p className="min-w-0 flex-[1_1_16rem] text-sm text-muted-foreground" role="alert">
                        {t("gatewayRouting.scores.failed")}
                    </p>
                    {onRetry ? (
                        <Button className="ms-auto" type="button" size="sm" variant="outline" onClick={onRetry}>
                            {t("gatewayRouting.scores.retry")}
                        </Button>
                    ) : null}
                </div>
            ) : rows === null ? (
                <div className="flex flex-col gap-2 rounded-md border border-border p-2" aria-hidden>
                    {Array.from({ length: 3 }, (_, index) => (
                        <Skeleton key={index} className="h-9 w-full" />
                    ))}
                </div>
            ) : rows.length === 0 ? (
                <p className="rounded-md border border-border px-3 py-5 text-center text-sm text-muted-foreground">
                    {t("gatewayRouting.scores.empty")}
                </p>
            ) : (
                <ul className="flex flex-col divide-y divide-border rounded-md border border-border">
                    {sortedScores(rows, strategy).map((row) => {
                        const score = Math.round(row.scores[strategy] * 100);
                        return (
                            <li
                                key={`${row.provider}/${row.model}`}
                                className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2"
                            >
                                <span
                                    className="min-w-0 flex-1 basis-40 truncate text-sm text-foreground"
                                    title={`${row.name} - ${row.provider}/${row.model}`}
                                >
                                    {row.name}
                                </span>
                                <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                                    {row.successRate === null
                                        ? t("gatewayRouting.scores.noCalls")
                                        : t("gatewayRouting.scores.success", {
                                              rate: Math.round(row.successRate * 100),
                                              count: row.attempts
                                          })}
                                </span>
                                <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                                    {t("gatewayRouting.scores.latency", { value: ms(row.latencyMs, t) })}
                                </span>
                                <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                                    {t("gatewayRouting.scores.ttft", { value: ms(row.ttftMs, t) })}
                                </span>
                                <span
                                    className="flex w-24 shrink-0 items-center gap-2"
                                    title={t("gatewayRouting.scores.scoreHint", { score })}
                                >
                                    <span className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-field">
                                        <span
                                            className="block h-full rounded-full bg-primary"
                                            style={{ width: `${score}%` }}
                                        />
                                    </span>
                                    <span className="w-7 text-end text-xs tabular-nums text-foreground">{score}</span>
                                </span>
                            </li>
                        );
                    })}
                </ul>
            )}
        </section>
    );
}
