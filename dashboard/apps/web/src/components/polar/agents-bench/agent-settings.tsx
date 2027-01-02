"use client";

/**
 * How an agent is set up: what it is told, when it wakes, what does the work,
 * how far it may go and who else may use it. One form; what somebody who is not
 * its owner cannot change is not offered to them.
 */

import { useAppUrl } from "@/components/app-url";
import * as ui from "@polaris/ui";
import * as core from "@polaris/core";
import type { Send } from "./agent-page";
import { AgentSharing } from "./agent-sharing";
import { ALWAYS_ON_URL, request } from "./api";
import { SIGN_IN_TOOL } from "@/lib/polar/browser-steps";
import { useEffect, useState, type ReactNode, type RefObject } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { toolDisabled, type PermissionRule } from "@/lib/polar/agents/permissions";
import type { AgentDetail, AgentPatch } from "@/lib/polar/always-on/shared";
import { browserTimeZone, CronScheduleField } from "@/components/cron-schedule-field";
import { PermissionRulesEditor } from "@/app/(app)/polar/settings/permission-rules-editor";
import {
    AGENT_DESCRIPTION_MAX,
    AGENT_INSTRUCTIONS_MAX,
    AGENT_NAME_MAX
} from "@/lib/polar/agents/shared";
import {
    CODE_MODES,
    DELIVERIES,
    MIN_INTERVAL_FLOOR,
    RUNS_PER_DAY_MAX
} from "@/lib/polar/always-on/shared";

interface Choices {
    events: { name: string; label: string; appName: string }[];
    repos: { id: string; name: string }[];
}

const NO_REPO = "none";

/** The agent's rules with signing in allowed or not: a rule naming the tool. */
function withSignIn(rules: PermissionRule[], on: boolean): PermissionRule[] {
    const rest = rules.filter((rule) => rule.action !== SIGN_IN_TOOL);
    return on ? rest : [...rest, { action: SIGN_IN_TOOL, resource: "*", effect: "deny" }];
}

function formOf(agent: AgentDetail) {
    return {
        name: agent.name,
        description: agent.description,
        instructions: agent.instructions,
        web: agent.web,
        alwaysOn: agent.alwaysOn,
        triggers: agent.triggers,
        limits: agent.limits,
        permission: agent.permission,
        engine: agent.engine,
        codeRepoId: agent.codeRepoId,
        codeMode: agent.codeMode,
        delivery: agent.delivery
    };
}

export function AgentSettings({
    agent,
    send,
    save,
    typed
}: {
    agent: AgentDetail;
    send: Send;
    save: (patch: AgentPatch) => Promise<boolean>;
    /** Told whether something typed here is not saved. */
    typed: RefObject<boolean>;
}) {
    const t = useTranslations("polar");
    const appUrl = useAppUrl();
    const owner = agent.access === "owner";
    // Read once: a poll must not write over what is being typed.
    const [saved, setSaved] = useState(() => formOf(agent));
    const [form, setForm] = useState(saved);
    const [saving, setSaving] = useState(false);
    const [choices, setChoices] = useState<Choices | null>(null);
    const [secret, setSecret] = useState<string | null>(null);
    const url = `${ALWAYS_ON_URL}/${encodeURIComponent(agent.id)}`;
    useEffect(() => {
        if (!owner) return;
        void request<Choices>(url, "POST", { action: "choices" }).then((result) =>
            setChoices(result.data ?? { events: [], repos: [] })
        );
    }, [owner, url]);

    const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) =>
        setForm((now) => ({ ...now, [key]: value }));
    const changed = (Object.keys(form) as (keyof typeof form)[]).filter(
        (key) => JSON.stringify(form[key]) !== JSON.stringify(saved[key])
    );
    const unsaved = changed.length > 0;
    useEffect(() => {
        typed.current = unsaved;
    }, [typed, unsaved]);
    const submit = async () => {
        if (changed.length === 0 || saving) return;
        setSaving(true);
        const patch = Object.fromEntries(changed.map((key) => [key, form[key]])) as AgentPatch;
        if (await save(patch)) setSaved(form);
        setSaving(false);
    };
    const triggers = form.triggers;
    const limits = form.limits;
    const tools = core.AGENT_CLIS.filter((tool) => tool.id !== core.CUSTOM_AGENT_CLI);
    const code = form.engine !== "polar";

    return (
        <div className="flex flex-col gap-4">
            <form
                className="flex flex-col gap-4"
                onSubmit={(event) => {
                    event.preventDefault();
                    void submit();
                }}
            >
                {owner ? (
                    <Toggle
                        label={t("alwaysOn.alwaysOn")}
                        hint={t("alwaysOn.alwaysOnHint")}
                        checked={form.alwaysOn}
                        onChange={(value) => set("alwaysOn", value)}
                    />
                ) : null}
                <Field label={t("alwaysOn.fields.name")}>
                    <ui.Input
                        value={form.name}
                        maxLength={AGENT_NAME_MAX}
                        onChange={(event) => set("name", event.target.value)}
                    />
                </Field>
                <Field label={t("alwaysOn.fields.description")}>
                    <ui.Input
                        value={form.description}
                        maxLength={AGENT_DESCRIPTION_MAX}
                        onChange={(event) => set("description", event.target.value)}
                    />
                </Field>
                <Field label={t("alwaysOn.fields.instructions")}>
                    <ui.Textarea
                        rows={7}
                        value={form.instructions}
                        maxLength={AGENT_INSTRUCTIONS_MAX}
                        onChange={(event) => set("instructions", event.target.value)}
                    />
                </Field>

                {owner ? (
                    <>
                        <Group title={t("alwaysOn.sections.triggers")}>
                            <Toggle
                                label={t("alwaysOn.schedule")}
                                checked={triggers.schedule !== null}
                                onChange={(on) =>
                                    set("triggers", {
                                        ...triggers,
                                        schedule: on
                                            ? {
                                                  cron: "0 9 * * 1-5",
                                                  timezone: browserTimeZone(),
                                                  until: null
                                              }
                                            : null
                                    })
                                }
                            />
                            {triggers.schedule ? (
                                <>
                                    <CronScheduleField
                                        schedule={triggers.schedule.cron}
                                        timezone={triggers.schedule.timezone}
                                        onSchedule={(cron) =>
                                            set("triggers", {
                                                ...triggers,
                                                schedule: { ...triggers.schedule!, cron }
                                            })
                                        }
                                        onTimezone={(timezone) =>
                                            set("triggers", {
                                                ...triggers,
                                                schedule: { ...triggers.schedule!, timezone }
                                            })
                                        }
                                    />
                                    <Field label={t("alwaysOn.until")}>
                                        <ui.DateInput
                                            value={triggers.schedule.until?.slice(0, 10) ?? ""}
                                            onValueChange={(day) =>
                                                set("triggers", {
                                                    ...triggers,
                                                    schedule: {
                                                        ...triggers.schedule!,
                                                        until: day ? `${day}T23:59:59.000Z` : null
                                                    }
                                                })
                                            }
                                        />
                                    </Field>
                                </>
                            ) : null}
                            <Field label={t("alwaysOn.task")}>
                                <ui.Textarea
                                    rows={2}
                                    value={triggers.task}
                                    placeholder={t("alwaysOn.taskHint")}
                                    onChange={(event) =>
                                        set("triggers", { ...triggers, task: event.target.value })
                                    }
                                />
                            </Field>
                            <div className="flex flex-col gap-1">
                                <p className="text-sm font-medium">{t("alwaysOn.events")}</p>
                                {!choices ? (
                                    <ui.Skeleton className="h-8 w-full" />
                                ) : choices.events.length === 0 ? (
                                    <p className="text-xs text-muted-foreground">
                                        {t("alwaysOn.noEvents")}
                                    </p>
                                ) : (
                                    <ul className="max-h-48 overflow-y-auto overscroll-contain rounded-md border border-border p-2">
                                        {choices.events.map((event) => (
                                            <li key={event.name}>
                                                <label className="flex min-w-0 items-center gap-2 py-1 text-sm">
                                                    <ui.Checkbox
                                                        checked={triggers.events.includes(
                                                            event.name
                                                        )}
                                                        onChange={(input) =>
                                                            set("triggers", {
                                                                ...triggers,
                                                                events: input.target.checked
                                                                    ? [
                                                                          ...triggers.events,
                                                                          event.name
                                                                      ]
                                                                    : triggers.events.filter(
                                                                          (each) =>
                                                                              each !== event.name
                                                                      )
                                                            })
                                                        }
                                                    />
                                                    <span
                                                        className="min-w-0 truncate"
                                                        title={`${event.appName} - ${event.label}`}
                                                    >
                                                        {event.appName} - {event.label}
                                                    </span>
                                                </label>
                                            </li>
                                        ))}
                                    </ul>
                                )}
                            </div>
                            {form.engine === "polar" ? (
                                <Toggle
                                    label={t("alwaysOn.lookAround")}
                                    hint={t("alwaysOn.lookAroundHint")}
                                    checked={triggers.lookAround}
                                    onChange={(on) => set("triggers", { ...triggers, lookAround: on })}
                                />
                            ) : null}
                            <Toggle
                                label={t("alwaysOn.webhook")}
                                hint={t("alwaysOn.webhookHint")}
                                checked={triggers.webhook}
                                onChange={(on) => set("triggers", { ...triggers, webhook: on })}
                            />
                            {agent.webhookPath && triggers.webhook ? (
                                <div className="flex flex-col gap-1 rounded-md border border-border p-2 text-xs">
                                    <div className="flex min-w-0 items-center gap-1">
                                        <code className="min-w-0 flex-1 break-all">{`${appUrl}${agent.webhookPath}`}</code>
                                        <ui.CopyButton value={`${appUrl}${agent.webhookPath}`} />
                                    </div>
                                    {secret ? (
                                        <div className="flex min-w-0 items-center gap-1">
                                            <code className="min-w-0 flex-1 break-all">
                                                {secret}
                                            </code>
                                            <ui.CopyButton value={secret} />
                                        </div>
                                    ) : (
                                        <ui.Button
                                            type="button"
                                            size="sm"
                                            variant="ghost"
                                            className="self-start"
                                            onClick={() =>
                                                void request<{ secret: string }>(url, "POST", {
                                                    action: "secret"
                                                }).then((result) =>
                                                    setSecret(result.data?.secret ?? null)
                                                )
                                            }
                                        >
                                            {t("alwaysOn.showSecret")}
                                        </ui.Button>
                                    )}
                                </div>
                            ) : null}
                        </Group>

                        <Group title={t("alwaysOn.sections.work")}>
                            <Field label={t("alwaysOn.engine")}>
                                <ui.Select
                                    value={form.engine}
                                    onValueChange={(value) => set("engine", value)}
                                    options={[
                                        { value: "polar", label: "Polar" },
                                        ...tools.map((tool) => ({
                                            value: tool.id,
                                            label: tool.label
                                        }))
                                    ]}
                                />
                            </Field>
                            {code ? (
                                <>
                                    <Field label={t("alwaysOn.repo")}>
                                        <ui.Select
                                            value={form.codeRepoId ?? NO_REPO}
                                            onValueChange={(value) =>
                                                set("codeRepoId", value === NO_REPO ? null : value)
                                            }
                                            options={[
                                                { value: NO_REPO, label: t("alwaysOn.noRepo") },
                                                ...(choices?.repos ?? []).map((repo) => ({
                                                    value: repo.id,
                                                    label: repo.name
                                                }))
                                            ]}
                                        />
                                    </Field>
                                    <Field label={t("alwaysOn.codeMode")}>
                                        <ui.Select
                                            value={form.codeMode}
                                            onValueChange={(value) =>
                                                set("codeMode", value as typeof form.codeMode)
                                            }
                                            options={CODE_MODES.map((mode) => ({
                                                value: mode,
                                                label: t(`alwaysOn.codeModes.${mode}`)
                                            }))}
                                        />
                                    </Field>
                                    <Field label={t("alwaysOn.delivery")}>
                                        <ui.Select
                                            value={form.delivery}
                                            onValueChange={(value) =>
                                                set("delivery", value as typeof form.delivery)
                                            }
                                            options={DELIVERIES.map((each) => ({
                                                value: each,
                                                label: t(`alwaysOn.deliveries.${each}`)
                                            }))}
                                        />
                                    </Field>
                                </>
                            ) : (
                                <>
                                <Toggle label={t("alwaysOn.web")} checked={form.web} onChange={(value) => set("web", value)} />
                                <Toggle
                                    label={t("alwaysOn.signIn")}
                                    hint={t("alwaysOn.signInHint")}
                                    checked={!toolDisabled(SIGN_IN_TOOL, form.permission)}
                                    onChange={(value) =>
                                        set("permission", withSignIn(form.permission, value))
                                    }
                                />
                                </>
                            )}
                        </Group>

                        <Group>
                            <p className="text-xs text-muted-foreground">
                                {t("alwaysOn.permissionsHint")}
                            </p>
                            <PermissionRulesEditor
                                value={form.permission}
                                onChange={(rules) => set("permission", rules)}
                            />
                        </Group>

                        <Group title={t("alwaysOn.sections.limits")}>
                            <div className="grid gap-3 sm:grid-cols-3">
                                <NumberField
                                    label={t("alwaysOn.interval")}
                                    min={MIN_INTERVAL_FLOOR}
                                    max={1440}
                                    value={limits.minIntervalMinutes}
                                    onChange={(value) =>
                                        set("limits", { ...limits, minIntervalMinutes: value })
                                    }
                                />
                                <NumberField
                                    label={t("alwaysOn.runsPerDay")}
                                    min={1}
                                    max={RUNS_PER_DAY_MAX}
                                    value={limits.runsPerDay}
                                    onChange={(value) =>
                                        set("limits", { ...limits, runsPerDay: value })
                                    }
                                />
                                <NumberField
                                    label={t("alwaysOn.spend")}
                                    min={0}
                                    max={1000}
                                    value={limits.spendPerDay}
                                    onChange={(value) =>
                                        set("limits", { ...limits, spendPerDay: value })
                                    }
                                />
                            </div>
                            <Toggle
                                label={t("alwaysOn.parallel")}
                                checked={limits.parallel}
                                onChange={(on) => set("limits", { ...limits, parallel: on })}
                            />
                        </Group>
                    </>
                ) : null}

                <ui.Button
                    type="submit"
                    className="self-end"
                    disabled={
                        changed.length === 0 ||
                        saving ||
                        !form.name.trim() ||
                        !form.instructions.trim()
                    }
                >
                    {t("alwaysOn.save")}
                </ui.Button>
            </form>

            {owner ? (
                <Group title={t("alwaysOn.sections.sharing")}>
                    <AgentSharing agent={agent} send={send} />
                </Group>
            ) : null}
        </div>
    );
}

function Group({ title, children }: { title?: string; children: ReactNode }) {
    return (
        <section className="flex flex-col gap-3 rounded-lg border border-border p-3">
            {title ? <h2 className="text-sm font-semibold">{title}</h2> : null}
            {children}
        </section>
    );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
    return (
        <label className="flex min-w-0 flex-col gap-1 text-sm font-medium">
            {label}
            {children}
        </label>
    );
}

function NumberField({
    label,
    value,
    min,
    max,
    onChange
}: {
    label: string;
    value: number;
    min: number;
    max: number;
    onChange: (value: number) => void;
}) {
    const [text, setText] = useState(String(value));
    return (
        <Field label={label}>
            <ui.Input
                type="number"
                inputMode="decimal"
                min={min}
                max={max}
                value={text}
                onChange={(event) => {
                    setText(event.target.value);
                    const read = Number(event.target.value);
                    if (event.target.value !== "" && read >= min && read <= max) onChange(read);
                }}
                onBlur={() => setText(String(value))}
            />
        </Field>
    );
}

function Toggle({
    label,
    hint,
    checked,
    onChange
}: {
    label: string;
    hint?: string;
    checked: boolean;
    onChange: (checked: boolean) => void;
}) {
    return (
        <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
                <p className="text-sm font-medium">{label}</p>
                {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
            </div>
            <ui.Switch checked={checked} onChange={onChange} aria-label={label} />
        </div>
    );
}
