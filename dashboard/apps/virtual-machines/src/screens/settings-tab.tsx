"use client";

/**
 * What a machine is allowed to use and what it does by itself: its size, the
 * pause when nobody uses it, and its automatic snapshots.
 */

import { useVmT } from "./i18n";
import { useEffect, useState } from "react";
import * as actions from "../actions/machines";
import type { MachineView } from "../lib/service";
import { Button, Input, Select } from "@polaris/ui";
import { IDLE_CHOICES, LIMITS, resizeSchema, SCHEDULE_CHOICES } from "../model/catalog";

type Target = { connectionId: string; name: string };

const KEEP_CHOICES = [1, 7, 14, 30, 90, 365];

/** A wait in the largest unit that says it whole. */
export function waitLabel(t: ReturnType<typeof useVmT>, minutes: number): string {
    if (minutes % 1440 === 0) return t("settings.days", { count: minutes / 1440 });
    if (minutes % 60 === 0) return t("settings.hours", { count: minutes / 60 });
    return t("settings.minutes", { count: minutes });
}

export function SettingsTab({ target, machine, onError, onChanged }: { target: Target; machine: MachineView; onError: (error: string | null) => void; onChanged: () => void }) {
    return (
        <div className="flex flex-col gap-6">
            <SizeSection target={target} machine={machine} onError={onError} onChanged={onChanged} />
            <IdleSection target={target} machine={machine} onError={onError} onChanged={onChanged} />
            <ScheduleSection target={target} machine={machine} onError={onError} onChanged={onChanged} />
        </div>
    );
}

type SectionProps = Parameters<typeof SettingsTab>[0];

function SizeSection({ target, machine, onError, onChanged }: SectionProps) {
    const t = useVmT();
    const now = { cpus: String(machine.cpus ?? ""), memoryMiB: String(machine.memoryMiB ?? ""), diskGiB: String(machine.diskGiB ?? "") };
    const [size, setSize] = useState(now);
    const [working, setWorking] = useState(false);
    const [saved, setSaved] = useState(false);
    const dirty = size.cpus !== now.cpus || size.memoryMiB !== now.memoryMiB || size.diskGiB !== now.diskGiB;
    const input = {
        ...target,
        cpus: Number(size.cpus),
        memoryMiB: Number(size.memoryMiB),
        // A disk sized elsewhere is left alone: the server ignores this figure for it.
        diskGiB: machine.diskGiB === null ? LIMITS.diskGiB.min : Number(size.diskGiB)
    };
    const check = resizeSchema.safeParse(input);
    const shrinks = machine.diskGiB !== null && size.diskGiB !== "" && input.diskGiB < machine.diskGiB;
    const complete = size.cpus !== "" && size.memoryMiB !== "" && (machine.diskGiB === null || size.diskGiB !== "");
    const ready = dirty && complete && check.success && !shrinks && !working;

    const save = async () => {
        if (!ready || !check.success) return;
        setWorking(true);
        const answer = await actions.resizeAction(check.data);
        setWorking(false);
        if (!answer.ok) return onError(answer.error);
        onError(null);
        setSaved(true);
        onChanged();
    };
    const change = (key: keyof typeof size) => (event: { target: { value: string } }) => {
        setSaved(false);
        setSize((before) => ({ ...before, [key]: event.target.value }));
    };

    return (
        <section className="flex flex-col gap-3">
            <div>
                <h3 className="text-sm font-medium">{t("settings.size")}</h3>
                <p className="text-sm text-muted-foreground">{t("settings.sizeHint")}</p>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <label className="flex flex-col gap-1 text-sm">
                    <span>{t("create.cpus")}</span>
                    <Input type="number" min={LIMITS.cpus.min} max={LIMITS.cpus.max} value={size.cpus} onChange={change("cpus")} />
                </label>
                <label className="flex flex-col gap-1 text-sm">
                    <span>{t("create.memory")}</span>
                    <Input type="number" min={LIMITS.memoryMiB.min} step={256} value={size.memoryMiB} onChange={change("memoryMiB")} />
                </label>
                {machine.diskGiB !== null && (
                    <label className="flex flex-col gap-1 text-sm">
                        <span>{t("create.disk")}</span>
                        <Input type="number" min={machine.diskGiB} value={size.diskGiB} onChange={change("diskGiB")} aria-invalid={shrinks} />
                    </label>
                )}
            </div>
            {shrinks ? <p className="text-sm text-danger-ink">{t("errors.diskShrink")}</p> : complete && !check.success && <p className="text-sm text-danger-ink">{t("create.sizeRule")}</p>}
            <div className="flex flex-wrap items-center justify-end gap-3">
                {saved && !dirty && (
                    <span role="status" className="text-sm text-muted-foreground">
                        {t("settings.saved")}
                    </span>
                )}
                <Button size="sm" onClick={() => void save()} aria-disabled={!ready} disabled={working}>
                    {t("save")}
                </Button>
            </div>
        </section>
    );
}

/** Kept as soon as it is chosen, and put back if it could not be. */
function useChoice<T>(current: T, save: (next: T) => Promise<{ ok: true } | { ok: false; error: string }>, onError: SectionProps["onError"], onChanged: () => void) {
    const [value, setValue] = useState(current);
    const key = JSON.stringify(current);
    useEffect(() => setValue(current), [key]); // eslint-disable-line react-hooks/exhaustive-deps
    const choose = async (next: T) => {
        setValue(next);
        const answer = await save(next);
        if (!answer.ok) {
            setValue(current);
            return onError(answer.error);
        }
        onError(null);
        onChanged();
    };
    return [value, choose] as const;
}

function IdleSection({ target, machine, onError, onChanged }: SectionProps) {
    const t = useVmT();
    const [minutes, choose] = useChoice<number | null>(
        machine.idleMinutes,
        async (next) => {
            const answer = await actions.idleAction({ ...target, minutes: next });
            return answer.ok ? { ok: true } : answer;
        },
        onError,
        onChanged
    );
    const choices = [...new Set([...IDLE_CHOICES, ...(minutes ? [minutes] : [])])].sort((a, b) => a - b);
    return (
        <section className="flex flex-col gap-3">
            <div>
                <h3 className="text-sm font-medium">{t("settings.idle")}</h3>
                <p className="text-sm text-muted-foreground">{t("settings.idleHint")}</p>
            </div>
            <div className="w-56 max-w-full">
                <Select
                    value={minutes === null ? "never" : String(minutes)}
                    onValueChange={(value) => void choose(value === "never" ? null : Number(value))}
                    aria-label={t("settings.idle")}
                    options={[{ value: "never", label: t("settings.never") }, ...choices.map((one) => ({ value: String(one), label: waitLabel(t, one) }))]}
                />
            </div>
        </section>
    );
}

type Schedule = { every: (typeof SCHEDULE_CHOICES)[number] | "other"; keepDays: number | null };

function ScheduleSection({ target, machine, onError, onChanged }: SectionProps) {
    const t = useVmT();
    const [schedule, choose] = useChoice<Schedule>(
        machine.schedule ?? { every: "never", keepDays: 7 },
        async (next) => {
            const answer = await actions.scheduleAction({ ...target, ...next });
            return answer.ok ? { ok: true } : answer;
        },
        onError,
        onChanged
    );
    const keep = [...new Set([...KEEP_CHOICES, ...(schedule.keepDays ? [schedule.keepDays] : [])])].sort((a, b) => a - b);
    return (
        <section className="flex flex-col gap-3">
            <div>
                <h3 className="text-sm font-medium">{t("settings.schedule")}</h3>
                <p className="text-sm text-muted-foreground">{t("settings.scheduleHint")}</p>
            </div>
            <div className="flex flex-wrap gap-3">
                <div className="w-56 max-w-full">
                    <Select
                        value={schedule.every}
                        onValueChange={(value) => void choose({ ...schedule, every: value as Schedule["every"] })}
                        aria-label={t("settings.schedule")}
                        options={[
                            ...SCHEDULE_CHOICES.map((one) => ({ value: one as string, label: t(`settings.every.${one}`) })),
                            ...(schedule.every === "other" ? [{ value: "other", label: t("settings.every.other"), disabled: true }] : [])
                        ]}
                    />
                </div>
                {schedule.every !== "never" && schedule.every !== "other" && (
                    <div className="w-56 max-w-full">
                        <Select
                            value={schedule.keepDays === null ? "always" : String(schedule.keepDays)}
                            onValueChange={(value) => void choose({ ...schedule, keepDays: value === "always" ? null : Number(value) })}
                            aria-label={t("settings.keep")}
                            options={[...keep.map((one) => ({ value: String(one), label: t("settings.keepDays", { count: one }) })), { value: "always", label: t("settings.keepAlways") }]}
                        />
                    </div>
                )}
            </div>
        </section>
    );
}
