"use client";

/**
 * A scope's rate limits: what each one counts, a switch, and a dialog to write one.
 *
 * The list is the scope's own. A new one opens empty apart from the numbers, which start
 * where a site with ordinary visitors is left alone.
 */

import * as core from "@polaris/core";
import { useDurationOptions } from "./fields";
import { useState, type ReactNode } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    Button,
    Checkbox,
    ConfirmDeleteDialog,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    Input,
    Select,
    settingType,
    Switch,
    useResetOnOpen
} from "@polaris/ui";

const METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"] as const;

export function RateLimits({
    limits,
    onChange
}: {
    limits: readonly core.WafRateLimit[];
    onChange: (next: core.WafRateLimit[]) => void;
}) {
    const t = useTranslations("firewall");
    const durations = useDurationOptions();
    const [form, setForm] = useState<{ index: number | null } | null>(null);
    const [deleting, setDeleting] = useState<number | null>(null);
    const full = limits.length >= core.WAF_RATE_LIMITS_MAX;
    const editing = form?.index ?? null;
    const replace = (index: number, limit: core.WafRateLimit) =>
        onChange(limits.map((entry, at) => (at === index ? limit : entry)));

    return (
        <div className="flex flex-col gap-3">
            {limits.length === 0 ? (
                <p className={`${settingType.body} text-muted-foreground`}>
                    {t("protections.limits.empty")}
                </p>
            ) : (
                <ul className="divide-y divide-border rounded-md border border-border">
                    {limits.map((limit, index) => (
                        <li
                            key={`${index}:${limit.name}`}
                            className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-3 py-2.5"
                        >
                            <div className="min-w-0 flex-[1_1_14rem]">
                                <p className={`${settingType.title} truncate`} title={limit.name}>
                                    {limit.name}
                                </p>
                                <p className={`${settingType.hint} break-words`}>
                                    {t("protections.limits.summary", {
                                        requests: limit.requests,
                                        window: durations.name(limit.windowSec),
                                        path: limit.path
                                    })}
                                    {" - "}
                                    {t(`protections.limits.actions.${limit.action}`)}
                                </p>
                            </div>
                            <div className="ms-auto flex shrink-0 items-center gap-1">
                                <Switch
                                    checked={limit.enabled}
                                    onChange={(enabled) => replace(index, { ...limit, enabled })}
                                    aria-label={t("protections.limits.enable", {
                                        name: limit.name
                                    })}
                                />
                                <Button
                                    variant="ghost"
                                    size="icon"
                                    aria-label={`${t("list.edit")}: ${limit.name}`}
                                    title={t("list.edit")}
                                    onClick={() => setForm({ index })}
                                >
                                    <Pencil className="size-4" />
                                </Button>
                                <Button
                                    variant="ghost"
                                    size="icon"
                                    aria-label={`${t("list.delete")}: ${limit.name}`}
                                    title={t("list.delete")}
                                    onClick={() => setDeleting(index)}
                                >
                                    <Trash2 className="size-4" />
                                </Button>
                            </div>
                        </li>
                    ))}
                </ul>
            )}
            <div className="flex flex-wrap items-center justify-end gap-2">
                {full ? (
                    <span className={settingType.hint}>
                        {t("protections.limits.full", { max: core.WAF_RATE_LIMITS_MAX })}
                    </span>
                ) : null}
                <Button
                    variant="secondary"
                    size="sm"
                    disabled={full}
                    onClick={() => setForm({ index: null })}
                >
                    <Plus className="size-4" /> {t("protections.limits.add")}
                </Button>
            </div>
            <LimitDialog
                open={form !== null}
                limit={editing === null ? null : (limits[editing] ?? null)}
                onClose={() => setForm(null)}
                onSave={(limit) => {
                    if (editing === null) onChange([...limits, limit]);
                    else replace(editing, limit);
                    setForm(null);
                }}
            />
            <ConfirmDeleteDialog
                open={deleting !== null}
                onOpenChange={(open) => !open && setDeleting(null)}
                name={deleting === null ? "" : (limits[deleting]?.name ?? "")}
                kind={t("protections.limits.kind")}
                requireTyping={false}
                description={t("protections.limits.deleteBody")}
                onConfirm={() => {
                    onChange(limits.filter((_, index) => index !== deleting));
                    setDeleting(null);
                }}
            />
        </div>
    );
}

interface Draft {
    readonly name: string;
    readonly path: string;
    readonly methods: core.WafRateLimit["methods"];
    readonly requests: string;
    readonly windowSec: number;
    readonly action: core.WafRateAction;
    readonly blockSec: number;
}

const EMPTY: Draft = {
    name: "",
    path: "/",
    methods: [],
    requests: "100",
    windowSec: 60,
    action: "block",
    blockSec: 600
};

function LimitDialog({
    open,
    limit,
    onClose,
    onSave
}: {
    open: boolean;
    limit: core.WafRateLimit | null;
    onClose: () => void;
    onSave: (limit: core.WafRateLimit) => void;
}) {
    const t = useTranslations("firewall");
    const tcommon = useTranslations("common");
    const durations = useDurationOptions();
    const [draft, setDraft] = useState<Draft>(EMPTY);
    useResetOnOpen(open, () =>
        setDraft(limit ? { ...limit, requests: String(limit.requests) } : EMPTY)
    );
    const set = (part: Partial<Draft>) => setDraft((current) => ({ ...current, ...part }));

    const parsed = core.wafRateLimitSchema.safeParse({
        ...draft,
        enabled: limit?.enabled ?? true,
        requests: draft.requests.trim() === "" ? undefined : Number(draft.requests)
    });
    const wrong = new Set(parsed.success ? [] : parsed.error.issues.map((one) => one.path[0]));
    // Said once something is typed: an empty field is unfinished, not wrong.
    const badPath = draft.path.trim() !== "" && wrong.has("path");
    const badRequests = draft.requests !== "" && wrong.has("requests");

    return (
        <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
            <DialogContent className="max-w-lg">
                <DialogHeader>
                    <DialogTitle>
                        {limit ? t("protections.limits.edit") : t("protections.limits.add")}
                    </DialogTitle>
                    <DialogDescription>{t("protections.limits.hint")}</DialogDescription>
                </DialogHeader>
                <form
                    className="flex flex-col gap-4"
                    onSubmit={(event) => {
                        event.preventDefault();
                        if (parsed.success) onSave(parsed.data);
                    }}
                >
                    <Field label={`${t("protections.limits.name")} *`}>
                        <Input
                            value={draft.name}
                            maxLength={80}
                            aria-label={t("protections.limits.name")}
                            onChange={(event) => set({ name: event.target.value })}
                        />
                    </Field>
                    <Field
                        label={`${t("protections.limits.path")} *`}
                        hint={t("protections.limits.pathHint")}
                        error={badPath ? t("protections.loginPaths.invalid") : null}
                    >
                        <Input
                            value={draft.path}
                            maxLength={200}
                            spellCheck={false}
                            placeholder="/api"
                            aria-label={t("protections.limits.path")}
                            aria-invalid={badPath || undefined}
                            onChange={(event) => set({ path: event.target.value })}
                        />
                    </Field>
                    <Field
                        label={t("protections.limits.methods")}
                        hint={draft.methods.length === 0 ? t("protections.limits.allMethods") : undefined}
                    >
                        <div className="flex flex-wrap gap-x-4 gap-y-2">
                            {METHODS.map((method) => (
                                <label
                                    key={method}
                                    className={`${settingType.body} flex cursor-pointer items-center gap-1.5`}
                                >
                                    <Checkbox
                                        checked={draft.methods.includes(method)}
                                        onChange={(event) =>
                                            set({
                                                methods: event.target.checked
                                                    ? [...draft.methods, method]
                                                    : draft.methods.filter((entry) => entry !== method)
                                            })
                                        }
                                    />
                                    {method}
                                </label>
                            ))}
                        </div>
                    </Field>
                    <div className="grid gap-3 sm:grid-cols-2">
                        <Field label={`${t("protections.limits.requests")} *`}>
                            <Input
                                type="number"
                                inputMode="numeric"
                                min={1}
                                max={100_000}
                                value={draft.requests}
                                aria-label={t("protections.limits.requests")}
                                aria-invalid={badRequests || undefined}
                                onChange={(event) => set({ requests: event.target.value })}
                            />
                        </Field>
                        <Field label={t("protections.limits.every")}>
                            <Select
                                value={String(draft.windowSec)}
                                aria-label={t("protections.limits.every")}
                                options={durations.of(core.WAF_RATE_WINDOWS, draft.windowSec)}
                                onValueChange={(next) => set({ windowSec: Number(next) })}
                            />
                        </Field>
                        <Field label={t("protections.limits.action")}>
                            <Select
                                value={draft.action}
                                aria-label={t("protections.limits.action")}
                                options={core.WAF_RATE_ACTIONS.map((action) => ({
                                    value: action,
                                    label: t(`protections.limits.actions.${action}`)
                                }))}
                                onValueChange={(next) => set({ action: next as core.WafRateAction })}
                            />
                        </Field>
                        <Field label={t("protections.limits.wait")}>
                            <Select
                                value={String(draft.blockSec)}
                                aria-label={t("protections.limits.wait")}
                                options={durations.of(core.WAF_RATE_BLOCKS, draft.blockSec)}
                                onValueChange={(next) => set({ blockSec: Number(next) })}
                            />
                        </Field>
                    </div>
                    <div className="flex flex-wrap justify-end gap-2">
                        <Button type="button" variant="ghost" onClick={onClose}>
                            {tcommon("actions.cancel")}
                        </Button>
                        <Button type="submit" disabled={!parsed.success}>
                            {tcommon("actions.save")}
                        </Button>
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    );
}

function Field({
    label,
    hint,
    error,
    children
}: {
    label: string;
    hint?: string;
    error?: string | null;
    children: ReactNode;
}) {
    return (
        <div className="flex min-w-0 flex-col gap-1.5">
            <span className={`${settingType.hint} font-medium`}>{label}</span>
            {children}
            {error ? (
                <span role="alert" className={settingType.error}>
                    {error}
                </span>
            ) : hint ? (
                <span className={settingType.hint}>{hint}</span>
            ) : null}
        </div>
    );
}
