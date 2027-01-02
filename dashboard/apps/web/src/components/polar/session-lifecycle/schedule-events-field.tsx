"use client";

/**
 * What starts an event task: a list of things to wait for, each with its own
 * filters. An empty filter lets everything of its kind through.
 */

import * as ui from "@polaris/ui";
import { Plus, X } from "lucide-react";
import { PagedPicker } from "@/components/paged-picker";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { boardOptionsAction } from "@/app/(app)/polar/board/actions";
import {
    DEPLOY_OUTCOMES,
    EVENT_SOURCES,
    EVENT_TRIGGERS_MAX,
    PULL_ACTIONS,
    type EventSource,
    type EventTrigger
} from "@/lib/agents/session-schedule-input";

const ANY_REPO = "__any__";

export function blankTrigger(on: EventSource): EventTrigger {
    if (on === "mail") return { on, from: "", subject: "" };
    if (on === "chat") return { on, channelId: "", text: "" };
    if (on === "pull") return { on, repoId: null, actions: ["opened"] };
    if (on === "deploy") return { on, outcome: "failed", name: "" };
    return { on, list: "", status: "" };
}

export function ScheduleEventsField({
    value,
    onChange,
    invalid
}: {
    value: readonly EventTrigger[];
    onChange: (next: EventTrigger[]) => void;
    invalid: boolean;
}) {
    const t = useTranslations("polar");
    const replace = (index: number, next: EventTrigger) =>
        onChange(value.map((entry, at) => (at === index ? next : entry)));
    const text = (label: string, current: string, set: (next: string) => void) => (
        <ui.Input
            value={current}
            maxLength={200}
            placeholder={label}
            aria-label={label}
            onChange={(event) => set(event.target.value)}
        />
    );

    return (
        <div className="flex min-w-0 flex-col gap-2">
            {value.map((trigger, index) => (
                <div key={index} className="flex min-w-0 flex-col gap-2 rounded-md border border-border p-2">
                    <div className="flex min-w-0 items-center gap-2">
                        <div className="min-w-0 flex-1">
                            <ui.Select
                                value={trigger.on}
                                onValueChange={(on) => replace(index, blankTrigger(on as EventSource))}
                                options={EVENT_SOURCES.map((source) => ({
                                    value: source,
                                    label: t(`sessionLifecycle.scheduled.events.source.${source}`)
                                }))}
                                aria-label={t("sessionLifecycle.scheduled.events.startsWhen")}
                            />
                        </div>
                        <ui.Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            className="[@media(pointer:coarse)]:size-11"
                            aria-label={t("sessionLifecycle.scheduled.events.remove")}
                            title={t("sessionLifecycle.scheduled.events.remove")}
                            onClick={() => onChange(value.filter((_, at) => at !== index))}
                        >
                            <X className="size-4" aria-hidden />
                        </ui.Button>
                    </div>
                    {trigger.on === "mail" ? (
                        <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
                            {text(t("sessionLifecycle.scheduled.events.from"), trigger.from, (from) =>
                                replace(index, { ...trigger, from })
                            )}
                            {text(t("sessionLifecycle.scheduled.events.subject"), trigger.subject, (subject) =>
                                replace(index, { ...trigger, subject })
                            )}
                        </div>
                    ) : trigger.on === "chat" ? (
                        <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
                            <PagedPicker<{ id: string; name: string }>
                                read={boardOptionsAction}
                                scope={{ kind: "channel" }}
                                cache="polar-scheduled-channels"
                                value={trigger.channelId || null}
                                onValueChange={(channelId) => replace(index, { ...trigger, channelId })}
                                placeholder={t("sessionLifecycle.scheduled.events.channel")}
                                searchPlaceholder={t("sessionLifecycle.scheduled.events.channelSearch")}
                                emptyText={t("sessionLifecycle.scheduled.events.channelNone")}
                                aria-label={t("sessionLifecycle.scheduled.events.channel")}
                            />
                            {text(t("sessionLifecycle.scheduled.events.says"), trigger.text, (said) =>
                                replace(index, { ...trigger, text: said })
                            )}
                        </div>
                    ) : trigger.on === "deploy" ? (
                        <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
                            <ui.Select
                                value={trigger.outcome}
                                onValueChange={(outcome) =>
                                    replace(index, {
                                        ...trigger,
                                        outcome: outcome as (typeof DEPLOY_OUTCOMES)[number]
                                    })
                                }
                                options={DEPLOY_OUTCOMES.map((outcome) => ({
                                    value: outcome,
                                    label: t(`sessionLifecycle.scheduled.events.deploy.${outcome}`)
                                }))}
                                aria-label={t("sessionLifecycle.scheduled.events.deploy.outcome")}
                            />
                            {text(
                                t("sessionLifecycle.scheduled.events.deploy.name"),
                                trigger.name,
                                (name) => replace(index, { ...trigger, name })
                            )}
                        </div>
                    ) : trigger.on === "task" ? (
                        <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
                            {text(t("sessionLifecycle.scheduled.events.list"), trigger.list, (list) =>
                                replace(index, { ...trigger, list })
                            )}
                            {text(t("sessionLifecycle.scheduled.events.status"), trigger.status, (status) =>
                                replace(index, { ...trigger, status })
                            )}
                        </div>
                    ) : (
                        <>
                            <PagedPicker<{ id: string; name: string }>
                                read={boardOptionsAction}
                                scope={{ kind: "repo" }}
                                cache="polar-scheduled-repos"
                                value={trigger.repoId ?? ANY_REPO}
                                onValueChange={(id) =>
                                    replace(index, { ...trigger, repoId: id === ANY_REPO ? null : id })
                                }
                                fixed={[{ value: ANY_REPO, label: t("sessionLifecycle.scheduled.events.anyRepo") }]}
                                placeholder={t("sessionLifecycle.scheduled.events.anyRepo")}
                                searchPlaceholder={t("code.searchRepos")}
                                emptyText={t("code.noRepoMatch")}
                                aria-label={t("sessionLifecycle.scheduled.repo")}
                            />
                            <div className="flex min-w-0 flex-wrap gap-x-4 gap-y-2">
                                {PULL_ACTIONS.map((action) => (
                                    <label key={action} className="flex min-w-0 items-center gap-1.5">
                                        <ui.Checkbox
                                            checked={trigger.actions.includes(action)}
                                            onChange={(event) =>
                                                replace(index, {
                                                    ...trigger,
                                                    actions: event.target.checked
                                                        ? [...trigger.actions, action]
                                                        : trigger.actions.filter((entry) => entry !== action)
                                                })
                                            }
                                        />
                                        <span>{t(`sessionLifecycle.scheduled.events.pull.${action}`)}</span>
                                    </label>
                                ))}
                            </div>
                        </>
                    )}
                </div>
            ))}
            {value.length < EVENT_TRIGGERS_MAX ? (
                <ui.Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="self-start [@media(pointer:coarse)]:h-11"
                    onClick={() => onChange([...value, blankTrigger("mail")])}
                >
                    <Plus className="size-4" aria-hidden />
                    {t("sessionLifecycle.scheduled.events.add")}
                </ui.Button>
            ) : null}
            {invalid ? (
                <span className="text-xs text-danger">{t("sessionLifecycle.scheduled.events.invalid")}</span>
            ) : null}
            <span className="text-xs text-muted-foreground">{t("sessionLifecycle.scheduled.events.hint")}</span>
        </div>
    );
}
