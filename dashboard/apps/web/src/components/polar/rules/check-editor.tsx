"use client";

/** One external check: its address, when it is asked, and what a silence means. */

import { useState } from "react";
import { Plus, X } from "lucide-react";
import { Field, Pick, Ticks } from "./fields";
import * as schema from "@/lib/polar/checkpoints/schema";
import type { ScopeInput } from "@/lib/polar/rules/access";
import type { CheckView } from "@/lib/polar/checkpoints/store";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { saveCheckAction } from "@/app/(app)/polar/settings/checks-actions";
import {
    Button,
    Checkbox,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    Input,
    SegmentedControl,
    Select,
    settingType
} from "@polaris/ui";

const WAITS = [1000, 2000, 3000, 5000, 10_000];
type Problem = "name" | "address" | "phases" | "headers" | "teams";

export function CheckEditor({
    scope,
    existing,
    teams,
    onClose,
    onSaved
}: {
    scope: ScopeInput;
    existing: CheckView | null;
    teams: Array<{ id: string; label: string }>;
    onClose: () => void;
    /** With the signing secret, for a new one. */
    onSaved: (secret: string | null) => void;
}) {
    const t = useTranslations("polar");
    const [name, setName] = useState(existing?.name ?? "");
    const [mode, setMode] = useState<schema.CheckMode>(existing?.mode ?? "monitor");
    const [phases, setPhases] = useState<schema.CheckPhase[]>(existing?.phases ?? ["prompt", "tool_call"]);
    const [timeoutMs, setTimeoutMs] = useState(existing?.timeoutMs ?? 5000);
    const [onFailure, setOnFailure] = useState<"block" | "allow">(existing?.onFailure ?? "block");
    const [includePerson, setIncludePerson] = useState(existing?.includePerson ?? false);
    const [chosen, setChosen] = useState<string[]>(existing?.teams ?? []);
    const [url, setUrl] = useState("");
    const [headers, setHeaders] = useState<schema.CheckHeader[]>([]);
    const [touched, setTouched] = useState(false);
    const [refused, setRefused] = useState<Problem | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [pending, setPending] = useState(false);

    const address = url.trim();
    const found: Problem[] = [];
    if (!name.trim()) found.push("name");
    if (address ? !schema.checkAddress(address, scope.level === "instance") : !existing) found.push("address");
    if (!phases.length) found.push("phases");
    if (headers.some((header) => !schema.headerSchema.safeParse(header).success)) found.push("headers");
    if (refused) found.push(refused);
    // An address half typed is only called wrong once saving was tried.
    const problem = (key: Problem) => (touched && found.includes(key) ? t(`rules.checks.problems.${key}`) : undefined);

    const save = async () => {
        setTouched(true);
        if (found.length || pending) return;
        setPending(true);
        setError(null);
        const answer = await saveCheckAction(scope, existing?.id ?? null, {
            name: name.trim(),
            mode,
            phases,
            timeoutMs,
            onFailure,
            includePerson,
            teams: chosen,
            url: address || null,
            headers: headers.length || !existing ? headers : null
        }).catch(() => null);
        setPending(false);
        if (!answer?.ok) return setError(t(`rules.errors.${answer?.error ?? "failed"}`));
        if (!answer.value.saved) return setRefused(answer.value.reason);
        onSaved(answer.value.secret);
    };

    const setHeader = (index: number, patch: Partial<schema.CheckHeader>) =>
        setHeaders(headers.map((header, at) => (at === index ? { ...header, ...patch } : header)));

    return (
        <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
            <DialogContent className="max-w-xl">
                <DialogHeader>
                    <DialogTitle>{existing ? t("rules.checks.editTitle") : t("rules.checks.newTitle")}</DialogTitle>
                    <DialogDescription>{t("rules.checks.description")}</DialogDescription>
                </DialogHeader>
                <form
                    className="flex min-w-0 flex-col gap-4"
                    onSubmit={(event) => {
                        event.preventDefault();
                        void save();
                    }}
                >
                    <Field label={t("rules.editor.name")} error={problem("name")}>
                        <Input
                            autoFocus
                            value={name}
                            maxLength={80}
                            aria-label={t("rules.editor.name")}
                            onChange={(event) => setName(event.target.value)}
                        />
                    </Field>
                    <Field label={t("rules.checks.address")} hint={t("rules.checks.addressHint")} error={problem("address")}>
                        <Input
                            type="url"
                            inputMode="url"
                            autoComplete="off"
                            value={url}
                            maxLength={2000}
                            aria-label={t("rules.checks.address")}
                            placeholder={
                                existing ? t("rules.checks.addressKept", { host: existing.host }) : "https://security.example.com/check"
                            }
                            onChange={(event) => {
                                setUrl(event.target.value);
                                setRefused(null);
                            }}
                        />
                    </Field>
                    <Field
                        label={t("rules.checks.headers")}
                        error={problem("headers")}
                        hint={
                            existing?.headerNames.length
                                ? t("rules.checks.headersKept", { names: existing.headerNames.join(", ") })
                                : t("rules.checks.headersHint")
                        }
                    >
                        {headers.map((header, index) => (
                            <div key={index} className="grid min-w-0 grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-center gap-2">
                                <Input
                                    value={header.name}
                                    autoComplete="off"
                                    placeholder={t("rules.checks.headerName")}
                                    aria-label={t("rules.checks.headerName")}
                                    onChange={(event) => setHeader(index, { name: event.target.value })}
                                />
                                <Input
                                    type="password"
                                    value={header.value}
                                    autoComplete="off"
                                    placeholder={t("rules.checks.headerValue")}
                                    aria-label={t("rules.checks.headerValue")}
                                    onChange={(event) => setHeader(index, { value: event.target.value })}
                                />
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon"
                                    aria-label={t("rules.checks.removeHeader", { number: index + 1 })}
                                    onClick={() => setHeaders(headers.filter((_, at) => at !== index))}
                                >
                                    <X className="size-4" />
                                </Button>
                            </div>
                        ))}
                        {headers.length < schema.HEADERS_MOST ? (
                            <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                className="self-start"
                                onClick={() => setHeaders([...headers, { name: "", value: "" }])}
                            >
                                <Plus className="size-3.5" />
                                {t("rules.checks.addHeader")}
                            </Button>
                        ) : null}
                    </Field>
                    <Field
                        label={t("rules.checks.phases")}
                        error={problem("phases")}
                        hint={phases.includes("answer") ? t("rules.checks.answerHint") : undefined}
                    >
                        <Ticks
                            value={phases}
                            onChange={setPhases}
                            options={schema.CHECK_PHASES.map((value) => ({ value, label: t(`rules.checks.phase.${value}`) }))}
                        />
                    </Field>
                    <div className="grid gap-4 sm:grid-cols-2">
                        <Field label={t("rules.checks.onFailure")}>
                            <Select
                                value={onFailure}
                                aria-label={t("rules.checks.onFailure")}
                                onValueChange={(value) => setOnFailure(value === "allow" ? "allow" : "block")}
                                options={(["block", "allow"] as const).map((value) => ({
                                    value,
                                    label: t(`rules.checks.failure.${value}`)
                                }))}
                            />
                        </Field>
                        <Field label={t("rules.checks.timeout")}>
                            <Select
                                value={String(timeoutMs)}
                                aria-label={t("rules.checks.timeout")}
                                onValueChange={(value) => setTimeoutMs(Number(value))}
                                options={[...new Set([...WAITS, timeoutMs])]
                                    .sort((a, b) => a - b)
                                    .map((value) => ({
                                        value: String(value),
                                        label: t("rules.checks.seconds", { count: value / 1000 })
                                    }))}
                            />
                        </Field>
                    </div>
                    <label className="flex items-start gap-2">
                        <Checkbox
                            className="mt-0.5"
                            checked={includePerson}
                            onChange={(event) => setIncludePerson(event.target.checked)}
                        />
                        <span className="flex min-w-0 flex-col">
                            <span className={settingType.title}>{t("rules.checks.person")}</span>
                            <span className={settingType.hint}>{t("rules.checks.personHint")}</span>
                        </span>
                    </label>
                    {teams.length ? (
                        <div className="flex min-w-0 flex-col gap-1.5">
                            <Pick
                                label={t("rules.editor.teams")}
                                options={teams}
                                value={chosen}
                                onChange={(next) => {
                                    setChosen(next);
                                    setRefused(null);
                                }}
                            />
                            <span className={problem("teams") ? settingType.error : settingType.hint}>
                                {problem("teams") ?? t("rules.checks.everyone")}
                            </span>
                        </div>
                    ) : null}
                    <Field label={t("rules.editor.state")}>
                        <SegmentedControl<schema.CheckMode>
                            size="sm"
                            className="self-start"
                            value={mode}
                            aria-label={t("rules.editor.state")}
                            onValueChange={setMode}
                            options={schema.CHECK_MODES.map((value) => ({ value, label: t(`rules.modes.${value}`) }))}
                        />
                    </Field>
                    {error ? (
                        <p role="alert" className={settingType.error}>
                            {error}
                        </p>
                    ) : null}
                    <DialogFooter>
                        <Button type="button" variant="ghost" disabled={pending} onClick={onClose}>
                            {t("rules.checks.cancel")}
                        </Button>
                        <Button type="submit" disabled={pending}>
                            {t("rules.checks.save")}
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}
