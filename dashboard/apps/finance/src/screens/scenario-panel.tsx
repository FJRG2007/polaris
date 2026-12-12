"use client";

/**
 * What if: income or spending laid over the forecast to see the next 90 days
 * with it, kept in this browser tab only (session storage, per shelf) and
 * never sent anywhere. Turning it off keeps the entries; Clear forgets them.
 */

import { randomUuid } from "@polaris/core/random-uuid";
import { Field } from "./parts";
import { Trash2 } from "lucide-react";
import { parseCents } from "../model/money";
import { useFinanceT, useMoney } from "./i18n";
import { useCallback, useEffect, useState } from "react";
import { Button, Input, Select, Switch } from "@polaris/ui";
import {
    SCENARIO_FREQUENCIES,
    readScenario,
    scenarioEntryInput,
    type ScenarioEntry
} from "../model/scenario";

const storageKey = (shelf: string) => `finance:scenario:${shelf}`;

export function useScenario(shelf: string): {
    entries: ScenarioEntry[];
    enabled: boolean;
    save: (entries: ScenarioEntry[], enabled: boolean) => void;
} {
    const [state, setState] = useState<{ entries: ScenarioEntry[]; enabled: boolean }>({
        entries: [],
        enabled: true
    });
    useEffect(() => {
        try {
            const raw = sessionStorage.getItem(storageKey(shelf));
            const parsed = raw
                ? (JSON.parse(raw) as { entries?: unknown; enabled?: unknown })
                : null;
            setState({
                entries: readScenario(parsed ? JSON.stringify(parsed.entries ?? []) : null),
                enabled: parsed?.enabled !== false
            });
        } catch {
            setState({ entries: [], enabled: true });
        }
    }, [shelf]);
    const save = useCallback(
        (entries: ScenarioEntry[], enabled: boolean) => {
            setState({ entries, enabled });
            try {
                sessionStorage.setItem(storageKey(shelf), JSON.stringify({ entries, enabled }));
            } catch {
                // Storage refused (private mode, full): the scenario still works until the tab closes.
            }
        },
        [shelf]
    );
    return { ...state, save };
}

export function ScenarioPanel(props: {
    entries: ScenarioEntry[];
    enabled: boolean;
    currency: string;
    endBalance: string | null;
    save: (entries: ScenarioEntry[], enabled: boolean) => void;
}) {
    const t = useFinanceT();
    const money = useMoney();
    const [label, setLabel] = useState("");
    const [direction, setDirection] = useState<"in" | "out">("out");
    const [amount, setAmount] = useState("");
    const [frequency, setFrequency] = useState<string>("monthly");
    const [start, setStart] = useState(() => new Date().toISOString().slice(0, 10));
    const [end, setEnd] = useState("");
    const cents = parseCents(amount);
    const draft = scenarioEntryInput.safeParse({
        id: "draft",
        label,
        direction,
        amountCents: cents === null ? Number.NaN : Math.abs(cents),
        frequency,
        start,
        end: end || null
    });
    const full = props.entries.length >= 50;
    return (
        <div className="flex flex-col gap-3 rounded-lg border p-3">
            <div className="flex flex-wrap items-center gap-2">
                <h2 className="me-auto text-sm font-semibold">{t("scenario.title")}</h2>
                {props.entries.length ? (
                    <>
                        <label className="flex items-center gap-2 text-sm">
                            <Switch
                                checked={props.enabled}
                                onChange={(on: boolean) => props.save(props.entries, on)}
                                aria-label={t("scenario.apply")}
                            />
                            {t("scenario.apply")}
                        </label>
                        <Button size="sm" variant="ghost" onClick={() => props.save([], true)}>
                            {t("scenario.clear")}
                        </Button>
                    </>
                ) : null}
            </div>
            <p className="text-xs text-muted-foreground">
                {props.enabled && props.endBalance
                    ? t("scenario.result", { amount: props.endBalance })
                    : t("scenario.hint")}
            </p>
            {props.entries.length ? (
                <ul className="flex flex-col divide-y rounded-lg border text-sm">
                    {props.entries.map((entry) => (
                        <li key={entry.id} className="flex min-w-0 items-center gap-3 px-3 py-2">
                            <span className="min-w-0 flex-1 truncate" title={entry.label}>
                                {entry.label || t(`scenario.direction.${entry.direction}`)}
                            </span>
                            <span className="shrink-0 text-xs text-muted-foreground">
                                {t(`scenario.frequency.${entry.frequency}`)}
                            </span>
                            <span className="shrink-0 font-mono tabular-nums">
                                {money(
                                    entry.direction === "in"
                                        ? entry.amountCents
                                        : -entry.amountCents,
                                    props.currency
                                )}
                            </span>
                            <Button
                                size="sm"
                                variant="ghost"
                                aria-label={t("actions.remove")}
                                onClick={() =>
                                    props.save(
                                        props.entries.filter((one) => one.id !== entry.id),
                                        props.enabled
                                    )
                                }
                            >
                                <Trash2 className="size-4 shrink-0" aria-hidden />
                            </Button>
                        </li>
                    ))}
                </ul>
            ) : null}
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                <Field label={t("scenario.label")}>
                    <Input
                        value={label}
                        onChange={(event) => setLabel(event.target.value)}
                        maxLength={80}
                        placeholder={t("scenario.labelHint")}
                    />
                </Field>
                <Field label={t("scenario.way")}>
                    <Select
                        value={direction}
                        onValueChange={(value) => setDirection(value as "in" | "out")}
                        options={[
                            { value: "out", label: t("scenario.direction.out") },
                            { value: "in", label: t("scenario.direction.in") }
                        ]}
                    />
                </Field>
                <Field
                    label={t("scenario.amount", { currency: props.currency })}
                    required
                    error={amount && cents === null ? t("errors.amount") : null}
                >
                    <Input
                        value={amount}
                        onChange={(event) => setAmount(event.target.value)}
                        inputMode="decimal"
                    />
                </Field>
                <Field label={t("scenario.every")}>
                    <Select
                        value={frequency}
                        onValueChange={setFrequency}
                        options={SCENARIO_FREQUENCIES.map((value) => ({
                            value,
                            label: t(`scenario.frequency.${value}`)
                        }))}
                    />
                </Field>
                <Field label={t("scenario.from")} required>
                    <Input
                        type="date"
                        value={start}
                        onChange={(event) => setStart(event.target.value)}
                    />
                </Field>
                {frequency !== "once" ? (
                    <Field
                        label={t("scenario.until")}
                        error={end && end < start ? t("scenario.endBefore") : null}
                    >
                        <Input
                            type="date"
                            value={end}
                            onChange={(event) => setEnd(event.target.value)}
                        />
                    </Field>
                ) : null}
            </div>
            <Button
                className="self-start"
                variant="outline"
                aria-disabled={!draft.success || full}
                onClick={() => {
                    if (!draft.success || full) return;
                    props.save(
                        [
                            ...props.entries,
                            {
                                ...draft.data,
                                id: randomUuid(),
                                end: frequency === "once" ? null : draft.data.end
                            }
                        ],
                        true
                    );
                    setLabel("");
                    setAmount("");
                }}
            >
                {full ? t("scenario.full") : t("scenario.add")}
            </Button>
        </div>
    );
}
