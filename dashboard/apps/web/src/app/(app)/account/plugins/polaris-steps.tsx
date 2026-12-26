"use client";

/**
 * The custom action steps that run in Polaris itself: run an automation, or
 * one action of the catalog a Stream Deck key can be set to (send a chat
 * message, restart a Deploy service, switch a Places device, any MCP tool that
 * changes something). What is offered comes from `/api/plugins/steps`, already
 * narrowed to what the signed-in person may do; a press is checked again by
 * Polaris, so this list is only what the editor draws.
 *
 * The choices are read once when the actions panel opens and kept for the
 * tab (and in sessionStorage across reloads), so a step's picker fills at
 * once; a background read replaces them when they changed.
 */

import { RotateCw } from "lucide-react";
import { useEffect, useSyncExternalStore } from "react";
import type { DeviceActionStep, PolarisStep } from "@polaris/core/device-plugins";
import type { DeckActionView, DeckArea } from "@/lib/deck/types";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { AsyncSelect, Button, cn, Input, SearchableSelect, Select, settingType, Skeleton } from "@polaris/ui";

type Words = ReturnType<typeof useTranslations>;
type AutomationStep = Extract<PolarisStep, { kind: "automation" }>;
type ActionStep = Extract<PolarisStep, { kind: "action" }>;

export interface AutomationChoice {
    readonly id: string;
    readonly name: string;
    readonly ready: boolean;
}

export interface PolarisStepChoices {
    readonly actions: readonly DeckActionView[];
    /** What a device's knob can control; absent from an older Polaris. */
    readonly dials?: readonly DeckActionView[];
    readonly automations: { readonly items: readonly AutomationChoice[]; readonly next: number | null };
    readonly canRunAutomations: boolean;
}

type ChoicesState = { readonly status: "loading" | "failed"; readonly data: null } | { readonly status: "ready"; readonly data: PolarisStepChoices };

const CACHE_KEY = "polaris:device-step-choices";
/** How long the kept choices are trusted before a background read refreshes them. */
const FRESH_MS = 30_000;

let state: ChoicesState = { status: "loading", data: null };
let readAt = 0;
let reading: Promise<void> | null = null;
const listeners = new Set<() => void>();

function publish(next: ChoicesState): void {
    state = next;
    for (const listener of listeners) listener();
}

function say(t: Words, key: string, values?: Record<string, string | number>): string {
    return (t as unknown as (key: string, values?: Record<string, string | number>) => string)(`plugins.actions.${key}`, values);
}

function fromSession(): PolarisStepChoices | null {
    try {
        const raw = window.sessionStorage.getItem(CACHE_KEY);
        const parsed = raw ? (JSON.parse(raw) as PolarisStepChoices) : null;
        return parsed && Array.isArray(parsed.actions) && Array.isArray(parsed.automations?.items) ? parsed : null;
    } catch {
        return null;
    }
}

/** Read the choices again; a failure keeps what is drawn when there is something. */
export function refreshPolarisStepChoices(force = false): Promise<void> {
    if (state.status !== "ready") {
        const kept = typeof window === "undefined" ? null : fromSession();
        if (kept) publish({ status: "ready", data: kept });
    }
    if (!force && state.status === "ready" && Date.now() - readAt < FRESH_MS) return Promise.resolve();
    reading ??= (async () => {
        try {
            const response = await fetch("/api/plugins/steps", { cache: "no-store", headers: { accept: "application/json" } });
            if (!response.ok) throw new Error(String(response.status));
            const data = (await response.json()) as PolarisStepChoices;
            readAt = Date.now();
            const text = JSON.stringify(data);
            if (state.status !== "ready" || JSON.stringify(state.data) !== text) publish({ status: "ready", data });
            try {
                window.sessionStorage.setItem(CACHE_KEY, text);
            } catch {
                // Kept in memory for this tab.
            }
        } catch {
            if (state.status !== "ready") publish({ status: "failed", data: null });
        } finally {
            reading = null;
        }
    })();
    return reading;
}

/** The choices, read when `enabled` (the desktop runs Polaris steps). */
export function usePolarisStepChoices(enabled: boolean): ChoicesState {
    const current = useSyncExternalStore(
        (listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        () => state,
        () => state
    );
    useEffect(() => {
        if (enabled) void refreshPolarisStepChoices();
    }, [enabled]);
    return current;
}

/** A Polaris step of `kind` with nothing chosen yet. */
export function blankPolarisStep(kind: PolarisStep["kind"]): PolarisStep {
    return kind === "automation" ? { kind, automation: "", label: "" } : { kind, action: "", options: {}, label: "" };
}

/** Whether an action step leaves out a setting its action needs. Unknown actions are judged by Polaris on the press. */
export function missingActionSetting(step: DeviceActionStep, actions: readonly DeckActionView[] | undefined): boolean {
    if (step.kind !== "action" || !actions) return false;
    const action = actions.find((item) => item.id === step.action);
    if (!action) return false;
    return action.options.some((field) => field.required && (step.options[field.name] === undefined || step.options[field.name] === ""));
}

const AREAS: readonly DeckArea[] = ["chat", "call", "status", "watch", "deploy", "places", "polaris", "tools"];

function LoadingField() {
    return <Skeleton className="h-9 w-full rounded-md" />;
}

function FailedField({ t }: { t: Words }) {
    return (
        <div className="flex min-w-0 flex-wrap items-center gap-2">
            <p className={cn("min-w-0 flex-[1_1_16rem]", settingType.error)}>{say(t, "polarisFailed")}</p>
            <Button variant="secondary" size="sm" className="shrink-0" onClick={() => void refreshPolarisStepChoices(true)}>
                <RotateCw className="size-4 shrink-0" />
                {say(t, "retry")}
            </Button>
        </div>
    );
}

export function AutomationStepEditor({ step, onChange, choices }: { step: AutomationStep; onChange: (step: PolarisStep) => void; choices: ChoicesState }) {
    const t = useTranslations("account");
    if (choices.status !== "ready") return choices.status === "failed" ? <FailedField t={t} /> : <LoadingField />;
    const first = choices.data.automations;
    return (
        <div className="flex min-w-0 flex-col gap-1.5">
            <AsyncSelect<AutomationChoice>
                value={step.automation || null}
                selectedLabel={step.label || undefined}
                onValueChange={(automation, item) => onChange({ ...step, automation, label: item?.name ?? step.label })}
                load={async ({ query, cursor, signal }) => {
                    // The first page is the one read with the panel: drawn at once.
                    if (!query && cursor === null) return { items: first.items, next: first.next === null ? null : String(first.next) };
                    const params = new URLSearchParams({ query, offset: cursor ?? "0" });
                    const response = await fetch(`/api/plugins/steps/automations?${params}`, { signal, cache: "no-store" });
                    if (!response.ok) throw new Error(String(response.status));
                    const page = (await response.json()) as { items: AutomationChoice[]; next: number | null };
                    return { items: page.items, next: page.next === null ? null : String(page.next) };
                }}
                cacheKey="device-step-automations"
                itemValue={(item) => item.id}
                itemLabel={(item) => item.name}
                itemDetail={(item) => (item.ready ? null : say(t, "automationNotReady"))}
                placeholder={say(t, "field.automation")}
                searchPlaceholder={say(t, "automationSearch")}
                emptyText={say(t, "automationNone")}
                aria-label={say(t, "field.automation")}
                className="w-full"
            />
        </div>
    );
}

export function ActionStepEditor({ step, onChange, choices }: { step: ActionStep; onChange: (step: PolarisStep) => void; choices: ChoicesState }) {
    const t = useTranslations("account");
    if (choices.status !== "ready") return choices.status === "failed" ? <FailedField t={t} /> : <LoadingField />;
    const actions = choices.data.actions;
    const action = actions.find((item) => item.id === step.action);
    const area = (value: DeckArea) => (AREAS.includes(value) ? say(t, `area.${value}`) : value);
    const options = actions.map((item) => ({ value: item.id, label: item.label, hint: area(item.area), keywords: `${item.label} ${item.id}` }));
    // A step kept from before whose action is gone or no longer this person's: named, so it can be replaced.
    if (step.action && !action) options.unshift({ value: step.action, label: step.label || step.action, hint: say(t, "actionGoneHint"), keywords: step.action });
    const setOption = (name: string, value: string | number | undefined) => {
        const next = { ...step.options };
        if (value === undefined || value === "") delete next[name];
        else next[name] = value;
        onChange({ ...step, options: next });
    };
    return (
        <div className="flex min-w-0 flex-col gap-2">
            <SearchableSelect
                value={step.action}
                onValueChange={(id) => {
                    if (id === step.action) return;
                    const picked = actions.find((item) => item.id === id);
                    onChange({ ...step, action: id, options: {}, label: picked?.label ?? "" });
                }}
                options={options}
                placeholder={say(t, "field.action")}
                searchPlaceholder={say(t, "actionSearch")}
                emptyText={say(t, "actionNone")}
                aria-label={say(t, "field.action")}
                className="w-full"
            />
            {step.action && !action ? <p className={settingType.error}>{say(t, "actionGone")}</p> : null}
            {action?.options.map((field) => {
                const value = step.options[field.name];
                const label = field.required ? `${field.label} *` : field.label;
                if (field.type === "choice" && field.choices) {
                    return (
                        <Select
                            key={field.name}
                            value={value === undefined ? "" : String(value)}
                            onValueChange={(next) => setOption(field.name, next)}
                            aria-label={label}
                            placeholder={label}
                            className="w-full"
                            options={field.choices.map((choice) => ({ value: choice.value, label: choice.label }))}
                        />
                    );
                }
                if (field.type === "number") {
                    return (
                        <Input
                            key={field.name}
                            type="number"
                            {...(field.min === undefined ? {} : { min: field.min })}
                            {...(field.max === undefined ? {} : { max: field.max })}
                            value={typeof value === "number" ? String(value) : ""}
                            placeholder={label}
                            aria-label={label}
                            onChange={(event) => {
                                const raw = event.target.value.trim();
                                const number = Number(raw);
                                setOption(field.name, raw === "" || !Number.isFinite(number) ? undefined : number);
                            }}
                        />
                    );
                }
                return (
                    <Input
                        key={field.name}
                        value={typeof value === "string" ? value : ""}
                        maxLength={4000}
                        placeholder={label}
                        aria-label={label}
                        onChange={(event) => setOption(field.name, event.target.value)}
                    />
                );
            })}
        </div>
    );
}
