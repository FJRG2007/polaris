"use client";

/**
 * "My scheduled tasks": every prompt the person set to run on its own, from
 * here or from a repository's page. A task runs once at a moment, on a cron
 * schedule in the time zone it names, or when something happens; each firing starts a fresh session or
 * goes into one of their sessions, queued behind a running turn. From a row:
 * switch it on or off, run it now, read its history, change it or remove it.
 */

import { finishWords } from "@/components/polar/code-finish";
import { FINISH_MODES, readFinishMode, type FinishMode } from "@/lib/polar/finish";
import { PAGE_COLUMN } from "@/lib/polar/page-column";
import { AgentLogo } from "@/components/logos";
import Link from "next/link";
import { SCHEDULE_TEMPLATES } from "@/lib/polar/schedule-templates";
import * as ui from "@polaris/ui";
import { AGENT_CLIS } from "@polaris/core";
import {
    CalendarClock,
    History,
    LayoutGrid,
    ListFilter,
    Pencil,
    Play,
    Plus,
    Trash2,
    X
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useCronWords } from "@/components/use-cron-words";
import { useDisplayFormat } from "@/components/display-format";
import { relativeTime } from "@/lib/relative-time";
import { PagedPicker } from "@/components/paged-picker";
import { boardOptionsAction } from "@/app/(app)/polar/board/actions";
import { CronScheduleField, browserTimeZone } from "@/components/cron-schedule-field";
import { RowActions } from "@/components/polar/row-actions";
import { CodeScreenHeader } from "@/components/polar/session-lifecycle/code-screen-header";
import { SessionPicker } from "@/components/polar/session-lifecycle/session-picker";
import { ScheduleInbox } from "@/components/polar/session-lifecycle/schedule-inbox";
import { blankTrigger, ScheduleEventsField } from "@/components/polar/session-lifecycle/schedule-events-field";
import {
    postLifecycle,
    readLifecycle
} from "@/components/polar/session-lifecycle/lifecycle-client";
import {
    SCHEDULE_REPOS_MAX,
    SESSION_SCHEDULE_PROMPT_MAX,
    type EventTrigger,
    personalScheduleInputSchema,
    type PersonalRunView,
    type PersonalScheduleView,
    type ScheduleKind,
    type ScheduleTarget
} from "@/lib/agents/session-schedule-input";

const NO_REPO = "__workspace__";

export interface ScheduleDraft {
    id?: string;
    name: string;
    kind: ScheduleKind;
    schedule: string;
    runAt: string;
    timezone: string;
    target: ScheduleTarget;
    repoId: string | null;
    cli: string;
    sessionId: string | null;
    prompt: string;
    enabled: boolean;
    notify: boolean;
    events: EventTrigger[];
    extraRepoIds: string[];
    archiveEmpty: boolean;
    finish: FinishMode | null;
}

/** A `datetime-local` reading of an instant on a zone's clock. Pure. */
export function localReading(iso: string, timeZone: string): string {
    try {
        const parts = new Intl.DateTimeFormat("en-CA", {
            timeZone,
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
            hourCycle: "h23"
        }).formatToParts(new Date(iso));
        const part = (type: string) => parts.find((entry) => entry.type === type)?.value ?? "00";
        return `${part("year")}-${part("month")}-${part("day")}T${part("hour")}:${part("minute")}`;
    } catch {
        return "";
    }
}

/** A task as its editor starts from. Pure. */
export function draftOf(view: PersonalScheduleView): ScheduleDraft {
    return {
        id: view.id,
        name: view.name,
        kind: view.kind,
        schedule: view.schedule || "0 9 * * 1-5",
        runAt: view.runOnceAt ? localReading(view.runOnceAt, view.timezone) : "",
        timezone: view.timezone,
        target: view.target,
        repoId: view.repoId,
        cli: view.cli,
        sessionId: view.sessionId,
        prompt: view.prompt,
        enabled: view.enabled,
        notify: view.notify,
        events: [...view.events],
        extraRepoIds: [...view.extraRepoIds],
        archiveEmpty: view.archiveEmpty,
        finish: view.finish
    };
}

function blankDraft(cli: string): ScheduleDraft {
    const inAnHour = new Date(Date.now() + 3_600_000);
    const zone = browserTimeZone();
    return {
        name: "",
        kind: "once",
        schedule: "0 9 * * 1-5",
        runAt: localReading(inAnHour.toISOString(), zone),
        timezone: zone,
        target: "new",
        repoId: null,
        cli,
        sessionId: null,
        prompt: "",
        enabled: true,
        notify: true,
        events: [],
        extraRepoIds: [],
        archiveEmpty: false,
        finish: null
    };
}

const STATUS_TONE: Record<PersonalRunView["status"], "success" | "primary" | "warning" | "danger"> =
    {
        started: "primary",
        queued: "primary",
        delivered: "success",
        skipped: "warning",
        failed: "danger"
    };

export function ScheduledScreen() {
    const t = useTranslations("polar");
    const toast = ui.useToast();
    const format = useDisplayFormat();
    const words = useCronWords();
    const [rows, setRows] = useState<PersonalScheduleView[] | null>(null);
    const [agents, setAgents] = useState<{ id: string; label: string }[]>([]);
    const [failed, setFailed] = useState(false);
    const [draft, setDraft] = useState<ScheduleDraft | null>(null);
    const [history, setHistory] = useState<PersonalScheduleView | null>(null);
    const [removing, setRemoving] = useState<PersonalScheduleView | null>(null);
    const [busy, setBusy] = useState<string | null>(null);
    const [tab, setTab] = useState<"tasks" | "runs">("tasks");
    const [unread, setUnread] = useState(0);

    const read = useCallback(async () => {
        try {
            const answer = await readLifecycle<{
                schedules?: PersonalScheduleView[];
                agents?: { id: string; label: string }[];
                error?: string;
            }>("/api/polar/code/schedules");
            if (answer.error) throw new Error(answer.error);
            setRows(answer.schedules ?? []);
            setAgents(answer.agents ?? []);
            setFailed(false);
        } catch {
            setFailed(true);
        }
    }, []);
    useEffect(() => {
        void read();
        // The unread count for the tab, before the inbox is opened.
        readLifecycle<{ unread?: number }>("/api/polar/code/schedules/inbox")
            .then((answer) => setUnread(answer.unread ?? 0))
            .catch(() => undefined);
    }, [read]);

    const act = async (row: PersonalScheduleView, body: Record<string, unknown>, done?: string) => {
        setBusy(row.id);
        try {
            const answer = await postLifecycle<{
                ok?: boolean;
                status?: PersonalRunView["status"];
                error?: string;
            }>("/api/polar/code/schedules/action", { id: row.id, ...body });
            if (answer.error) toast.show({ title: answer.error });
            else if (answer.status)
                toast.show({ title: t(`sessionLifecycle.scheduled.ran.${answer.status}`) });
            else if (done) toast.show({ title: done });
            await read();
        } catch {
            toast.show({ title: t("sessionLifecycle.errors.failed") });
        } finally {
            setBusy(null);
        }
    };

    const agentLabel = (cli: string) => AGENT_CLIS.find((agent) => agent.id === cli)?.label ?? cli;
    const whenText = (row: PersonalScheduleView) =>
        row.kind === "event"
            ? t("sessionLifecycle.scheduled.onEvents", {
                  sources: [...new Set(row.events.map((entry) => entry.on))]
                      .map((source) => t(`sessionLifecycle.scheduled.events.source.${source}`))
                      .join(", ")
              })
            : row.kind === "once"
            ? t("sessionLifecycle.scheduled.onceAt", {
                  when: row.runOnceAt ? format.dateTime(row.runOnceAt) : "",
                  zone: row.timezone
              })
            : t("sessionLifecycle.scheduled.recurringAt", {
                  when: words(row.schedule),
                  zone: row.timezone
              });
    const targetText = (row: PersonalScheduleView) =>
        row.target === "session"
            ? t("sessionLifecycle.scheduled.intoSession", {
                  session: row.sessionTitle || t("sessionLifecycle.scheduled.goneSession")
              })
            : row.repoFullName
              ? t("sessionLifecycle.scheduled.newIn", {
                    agent: agentLabel(row.cli),
                    repo: row.repoFullName
                })
              : t("sessionLifecycle.scheduled.newWorkspace", { agent: agentLabel(row.cli) });

    return (
        <div className={PAGE_COLUMN}>
            <CodeScreenHeader
                icon={<CalendarClock />}
                title={t("sessionLifecycle.scheduled.title")}
            >
                <ui.Button
                    asChild
                    variant="ghost"
                    size="sm"
                    className="[@media(pointer:coarse)]:h-11"
                >
                    <Link href="/polar/sessions" prefetch={false}>
                        <ListFilter className="size-4" aria-hidden />
                        {t("sessionLifecycle.sessions.short")}
                    </Link>
                </ui.Button>
                <ui.Button
                    asChild
                    variant="ghost"
                    size="sm"
                    className="[@media(pointer:coarse)]:h-11"
                >
                    <Link href="/polar/board" prefetch={false}>
                        <LayoutGrid className="size-4" aria-hidden />
                        {t("history.openBoard")}
                    </Link>
                </ui.Button>
                <ui.DropdownMenu>
                    <ui.DropdownMenuTrigger asChild>
                        <ui.Button
                            variant="outline"
                            size="sm"
                            className="[@media(pointer:coarse)]:h-11"
                            disabled={rows === null}
                        >
                            {t("sessionLifecycle.scheduled.templates.menu")}
                        </ui.Button>
                    </ui.DropdownMenuTrigger>
                    <ui.DropdownMenuContent align="end">
                        {SCHEDULE_TEMPLATES.map((template) => (
                            <ui.DropdownMenuItem
                                key={template.id}
                                onSelect={() =>
                                    setDraft({
                                        ...blankDraft(agents[0]?.id ?? "claude"),
                                        kind: "recurring",
                                        schedule: template.schedule,
                                        name: t(`sessionLifecycle.scheduled.templates.${template.id}.name`),
                                        prompt: t(`sessionLifecycle.scheduled.templates.${template.id}.prompt`)
                                    })
                                }
                            >
                                {t(`sessionLifecycle.scheduled.templates.${template.id}.name`)}
                            </ui.DropdownMenuItem>
                        ))}
                    </ui.DropdownMenuContent>
                </ui.DropdownMenu>
                <ui.Button
                    size="sm"
                    className="[@media(pointer:coarse)]:h-11"
                    onClick={() => setDraft(blankDraft(agents[0]?.id ?? "claude"))}
                    disabled={rows === null}
                >
                    <Plus className="size-4" aria-hidden />
                    {t("sessionLifecycle.scheduled.new")}
                </ui.Button>
            </CodeScreenHeader>
            <p className="text-[0.8125rem] text-muted-foreground">
                {t("sessionLifecycle.scheduled.intro")}
            </p>

            <ui.SegmentedControl<"tasks" | "runs">
                value={tab}
                onValueChange={setTab}
                options={[
                    { value: "tasks", label: t("sessionLifecycle.scheduled.tabs.tasks") },
                    {
                        value: "runs",
                        label: unread
                            ? t("sessionLifecycle.scheduled.tabs.runsUnread", { count: unread })
                            : t("sessionLifecycle.scheduled.tabs.runs")
                    }
                ]}
                aria-label={t("sessionLifecycle.scheduled.title")}
                className="self-start"
            />

            {tab === "runs" ? (
                <ScheduleInbox
                    tasks={(rows ?? []).map((row) => ({ id: row.id, name: row.name || row.prompt.slice(0, 60) }))}
                    onUnread={setUnread}
                />
            ) : failed && rows === null ? (
                <ui.EmptyState
                    title={t("sessionLifecycle.errors.loadFailed")}
                    action={
                        <ui.Button variant="outline" size="sm" onClick={() => void read()}>
                            {t("code.retry")}
                        </ui.Button>
                    }
                />
            ) : rows === null ? (
                <div className="flex flex-col gap-2" aria-busy>
                    {[0, 1, 2].map((key) => (
                        <ui.Skeleton key={key} className="h-20 w-full" />
                    ))}
                </div>
            ) : rows.length === 0 ? (
                <ui.EmptyState
                    icon={<CalendarClock />}
                    title={t("sessionLifecycle.scheduled.empty")}
                    description={t("sessionLifecycle.scheduled.emptyHint")}
                />
            ) : (
                <ul className="flex min-w-0 flex-col gap-2">
                    {rows.map((row) => (
                        <li
                            key={row.id}
                            className="flex min-w-0 flex-col gap-1.5 rounded-lg border border-border p-3"
                        >
                            <div className="flex min-w-0 items-center gap-2">
                                <ui.Switch
                                    checked={row.enabled}
                                    onChange={(on) =>
                                        void act(row, { action: "enable", enabled: on })
                                    }
                                    disabled={busy === row.id}
                                    aria-label={t("sessionLifecycle.scheduled.enabled")}
                                />
                                <p
                                    className="min-w-0 flex-1 truncate text-sm font-medium"
                                    title={row.name || row.prompt}
                                >
                                    {row.name || row.prompt}
                                </p>
                                <RowActions
                                    moreLabel={t("sessionLifecycle.rowMenu")}
                                    actions={[
                                        {
                                            id: "run",
                                            label: t("sessionLifecycle.scheduled.runNow"),
                                            Icon: Play,
                                            disabled: busy === row.id,
                                            onSelect: () => void act(row, { action: "fire" })
                                        },
                                        {
                                            id: "history",
                                            label: t("sessionLifecycle.scheduled.history"),
                                            Icon: History,
                                            onSelect: () => setHistory(row)
                                        },
                                        {
                                            id: "edit",
                                            label: t("sessionLifecycle.scheduled.edit"),
                                            Icon: Pencil,
                                            onSelect: () => setDraft(draftOf(row))
                                        },
                                        {
                                            id: "remove",
                                            label: t("sessionLifecycle.scheduled.remove"),
                                            Icon: Trash2,
                                            onSelect: () => setRemoving(row)
                                        }
                                    ]}
                                />
                            </div>
                            <p
                                className="truncate text-xs text-muted-foreground"
                                title={t("sessionLifecycle.scheduled.summary", {
                                    when: whenText(row),
                                    target: targetText(row)
                                })}
                            >
                                {t("sessionLifecycle.scheduled.summary", {
                                    when: whenText(row),
                                    target: targetText(row)
                                })}
                            </p>
                            <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                                {row.endedReason ? (
                                    <ui.Badge
                                        variant={
                                            row.endedReason === "fired" ? "neutral" : "warning"
                                        }
                                    >
                                        {t(`sessionLifecycle.scheduled.ended.${row.endedReason}`)}
                                    </ui.Badge>
                                ) : row.enabled && row.kind === "event" ? (
                                    <span>{t("sessionLifecycle.scheduled.waiting")}</span>
                                ) : row.enabled && row.nextRunAt ? (
                                    <span title={format.dateTime(row.nextRunAt)}>
                                        {t("sessionLifecycle.scheduled.next", {
                                            when: relativeTime(row.nextRunAt, format)
                                        })}
                                    </span>
                                ) : (
                                    <span>{t("sessionLifecycle.scheduled.off")}</span>
                                )}
                                {row.lastRun ? (
                                    <>
                                        <ui.Badge variant={STATUS_TONE[row.lastRun.status]}>
                                            {t(
                                                `sessionLifecycle.scheduled.status.${row.lastRun.status}`
                                            )}
                                        </ui.Badge>
                                        <span title={format.dateTime(row.lastRun.at)}>
                                            {relativeTime(row.lastRun.at, format)}
                                        </span>
                                        {row.lastRun.sessionId ? (
                                            <Link
                                                href={`/polar?session=${encodeURIComponent(row.lastRun.sessionId)}`}
                                                prefetch={false}
                                                className="text-primary hover:underline"
                                            >
                                                {t("sessionLifecycle.scheduled.openSession")}
                                            </Link>
                                        ) : null}
                                    </>
                                ) : (
                                    <span>{t("sessionLifecycle.scheduled.neverRan")}</span>
                                )}
                            </div>
                            {row.held ? (
                                <p className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-xs text-warning-ink">
                                    <span className="min-w-0 break-words">
                                        {t(`sessionLifecycle.scheduled.held.${row.held.reason}`, {
                                            detail: row.held.detail
                                        })}
                                    </span>
                                    {row.held.sessionId ? (
                                        <Link
                                            href={`/polar?session=${encodeURIComponent(row.held.sessionId)}`}
                                            prefetch={false}
                                            className="shrink-0 py-1 text-primary hover:underline"
                                        >
                                            {t("sessionLifecycle.scheduled.openSession")}
                                        </Link>
                                    ) : null}
                                </p>
                            ) : null}
                        </li>
                    ))}
                </ul>
            )}

            {draft ? (
                <ScheduleEditor
                    draft={draft}
                    agents={agents}
                    onClose={() => setDraft(null)}
                    onSaved={() => {
                        setDraft(null);
                        void read();
                    }}
                />
            ) : null}
            {history ? <ScheduleHistory task={history} onClose={() => setHistory(null)} /> : null}
            {removing ? (
                <ui.ConfirmDeleteDialog
                    open
                    onOpenChange={(open) => (open ? undefined : setRemoving(null))}
                    name={removing.name || removing.prompt.slice(0, 60)}
                    requireTyping={false}
                    kind={t("sessionLifecycle.scheduled.kind")}
                    title={t("sessionLifecycle.scheduled.removeTitle")}
                    question={t("sessionLifecycle.scheduled.removeQuestion")}
                    confirmLabel={t("sessionLifecycle.scheduled.remove")}
                    onConfirm={() => {
                        const row = removing;
                        setRemoving(null);
                        void act(
                            row,
                            { action: "delete" },
                            t("sessionLifecycle.scheduled.removed")
                        );
                    }}
                />
            ) : null}
        </div>
    );
}

function ScheduleEditor({
    draft: start,
    agents,
    onClose,
    onSaved
}: {
    draft: ScheduleDraft;
    agents: { id: string; label: string }[];
    onClose: () => void;
    onSaved: () => void;
}) {
    const t = useTranslations("polar");
    const [draft, setDraft] = useState(start);
    const [touched, setTouched] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const parsed = useMemo(() => personalScheduleInputSchema.safeParse(draft), [draft]);
    const issue = (field: string) =>
        touched && !parsed.success
            ? parsed.error.issues.find((entry) => entry.path[0] === field)?.message
            : undefined;
    const set = (change: Partial<ScheduleDraft>) =>
        setDraft((current) => ({ ...current, ...change }));

    const save = async () => {
        if (!parsed.success) {
            setTouched(true);
            return;
        }
        setBusy(true);
        setError(null);
        try {
            const answer = await postLifecycle<{ schedule?: PersonalScheduleView; error?: string }>(
                "/api/polar/code/schedules",
                parsed.data
            );
            if (answer.schedule) onSaved();
            else setError(answer.error ?? t("sessionLifecycle.errors.failed"));
        } catch {
            setError(t("sessionLifecycle.errors.failed"));
        } finally {
            setBusy(false);
        }
    };

    return (
        <ui.Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
            <ui.DialogContent className="sm:max-w-lg">
                <ui.DialogHeader>
                    <ui.DialogTitle>
                        {draft.id
                            ? t("sessionLifecycle.scheduled.editTitle")
                            : t("sessionLifecycle.scheduled.newTitle")}
                    </ui.DialogTitle>
                </ui.DialogHeader>
                <div className="flex min-w-0 flex-col gap-3 text-[0.8125rem]">
                    <label className="flex min-w-0 flex-col gap-1">
                        <span className="font-medium">{t("sessionLifecycle.scheduled.name")}</span>
                        <ui.Input
                            value={draft.name}
                            onChange={(event) => set({ name: event.target.value })}
                            maxLength={80}
                            placeholder={t("sessionLifecycle.scheduled.namePlaceholder")}
                        />
                    </label>
                    <div className="flex min-w-0 flex-col gap-1">
                        <span className="font-medium">{t("sessionLifecycle.scheduled.when")}</span>
                        <ui.SegmentedControl<ScheduleKind>
                            value={draft.kind}
                            onValueChange={(kind) =>
                                set({
                                    kind,
                                    ...(kind === "event" && draft.events.length === 0
                                        ? { events: [blankTrigger("mail")] }
                                        : {})
                                })
                            }
                            options={[
                                { value: "once", label: t("sessionLifecycle.scheduled.once") },
                                {
                                    value: "recurring",
                                    label: t("sessionLifecycle.scheduled.recurring")
                                },
                                { value: "event", label: t("sessionLifecycle.scheduled.onEvent") }
                            ]}
                            aria-label={t("sessionLifecycle.scheduled.when")}
                            className="self-start"
                        />
                        {draft.kind === "event" ? (
                            <ScheduleEventsField
                                value={draft.events}
                                onChange={(events) => set({ events })}
                                invalid={Boolean(issue("events"))}
                            />
                        ) : draft.kind === "once" ? (
                            <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-[1fr_12rem]">
                                <ui.Input
                                    type="datetime-local"
                                    value={draft.runAt}
                                    onChange={(event) => set({ runAt: event.target.value })}
                                    aria-label={t("sessionLifecycle.scheduled.runAt")}
                                />
                                <ui.TimeZoneSelect
                                    value={draft.timezone}
                                    onValueChange={(timezone) => set({ timezone })}
                                    aria-label={t("sessionLifecycle.scheduled.timezone")}
                                />
                                {issue("runAt") || issue("timezone") ? (
                                    <span className="text-xs text-danger">
                                        {t("sessionLifecycle.scheduled.runAtInvalid")}
                                    </span>
                                ) : null}
                            </div>
                        ) : (
                            <CronScheduleField
                                schedule={draft.schedule}
                                timezone={draft.timezone}
                                onSchedule={(schedule) => set({ schedule })}
                                onTimezone={(timezone) => set({ timezone })}
                                error={
                                    issue("schedule") || issue("timezone")
                                        ? t("sessionLifecycle.scheduled.scheduleInvalid")
                                        : undefined
                                }
                            />
                        )}
                    </div>
                    <div className="flex min-w-0 flex-col gap-1">
                        <span className="font-medium">{t("sessionLifecycle.scheduled.where")}</span>
                        <ui.SegmentedControl<ScheduleTarget>
                            value={draft.target}
                            onValueChange={(target) => set({ target })}
                            options={[
                                { value: "new", label: t("sessionLifecycle.scheduled.targetNew") },
                                {
                                    value: "session",
                                    label: t("sessionLifecycle.scheduled.targetSession")
                                }
                            ]}
                            aria-label={t("sessionLifecycle.scheduled.where")}
                            className="self-start"
                        />
                        {draft.target === "new" ? (
                            <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
                                <ui.Select
                                    searchable
                                    value={draft.cli}
                                    onValueChange={(cli) => set({ cli })}
                                    options={agents.map((agent) => ({
                                        value: agent.id,
                                        label: agent.label,
                                        icon: (
                                            <AgentLogo
                                                id={agent.id}
                                                label={agent.label}
                                                className="size-4"
                                            />
                                        )
                                    }))}
                                    aria-label={t("sessionLifecycle.scheduled.agent")}
                                />
                                <PagedPicker<{ id: string; name: string }>
                                    read={boardOptionsAction}
                                    scope={{ kind: "repo" }}
                                    cache="polar-scheduled-repos"
                                    value={draft.repoId ?? NO_REPO}
                                    onValueChange={(id) =>
                                        set({ repoId: id === NO_REPO ? null : id })
                                    }
                                    fixed={[
                                        {
                                            value: NO_REPO,
                                            label: t("sessionLifecycle.scheduled.noRepo")
                                        }
                                    ]}
                                    placeholder={t("sessionLifecycle.scheduled.noRepo")}
                                    searchPlaceholder={t("code.searchRepos")}
                                    emptyText={t("code.noRepoMatch")}
                                    aria-label={t("sessionLifecycle.scheduled.repo")}
                                />
                                {draft.repoId ? (
                                    <div className="flex min-w-0 flex-col gap-2 sm:col-span-2">
                                        {draft.extraRepoIds.map((extra, index) => (
                                            <div key={extra} className="flex min-w-0 items-center gap-2">
                                                <div className="min-w-0 flex-1">
                                                    <PagedPicker<{ id: string; name: string }>
                                                        read={boardOptionsAction}
                                                        scope={{ kind: "repo" }}
                                                        cache="polar-scheduled-repos"
                                                        value={extra}
                                                        onValueChange={(id) =>
                                                            set({
                                                                extraRepoIds: draft.extraRepoIds.map((entry, at) =>
                                                                    at === index ? id : entry
                                                                )
                                                            })
                                                        }
                                                        placeholder={t("sessionLifecycle.scheduled.repo")}
                                                        searchPlaceholder={t("code.searchRepos")}
                                                        emptyText={t("code.noRepoMatch")}
                                                        aria-label={t("sessionLifecycle.scheduled.repo")}
                                                    />
                                                </div>
                                                <ui.Button
                                                    type="button"
                                                    variant="ghost"
                                                    size="icon-sm"
                                                    className="[@media(pointer:coarse)]:size-11"
                                                    aria-label={t("sessionLifecycle.scheduled.removeRepo")}
                                                    title={t("sessionLifecycle.scheduled.removeRepo")}
                                                    onClick={() =>
                                                        set({
                                                            extraRepoIds: draft.extraRepoIds.filter(
                                                                (entry) => entry !== extra
                                                            )
                                                        })
                                                    }
                                                >
                                                    <X className="size-4" aria-hidden />
                                                </ui.Button>
                                            </div>
                                        ))}
                                        {draft.extraRepoIds.length < SCHEDULE_REPOS_MAX - 1 ? (
                                            <PagedPicker<{ id: string; name: string }>
                                                read={boardOptionsAction}
                                                scope={{ kind: "repo" }}
                                                cache="polar-scheduled-repos"
                                                value={null}
                                                onValueChange={(id) =>
                                                    id !== draft.repoId && !draft.extraRepoIds.includes(id)
                                                        ? set({ extraRepoIds: [...draft.extraRepoIds, id] })
                                                        : undefined
                                                }
                                                placeholder={t("sessionLifecycle.scheduled.addRepo")}
                                                searchPlaceholder={t("code.searchRepos")}
                                                emptyText={t("code.noRepoMatch")}
                                                aria-label={t("sessionLifecycle.scheduled.addRepo")}
                                            />
                                        ) : null}
                                    </div>
                                ) : null}
                            </div>
                        ) : (
                            <>
                                <SessionPicker
                                    value={draft.sessionId}
                                    onChange={(sessionId) => set({ sessionId })}
                                />
                                <span className="text-xs text-muted-foreground">
                                    {t("sessionLifecycle.scheduled.queuedHint")}
                                </span>
                                {issue("sessionId") ? (
                                    <span className="text-xs text-danger">
                                        {t("sessionLifecycle.scheduled.pickSession")}
                                    </span>
                                ) : null}
                            </>
                        )}
                    </div>
                    <label className="flex min-w-0 flex-col gap-1">
                        <span className="font-medium">
                            {t("sessionLifecycle.scheduled.prompt")}
                        </span>
                        <ui.Textarea
                            rows={4}
                            maxLength={SESSION_SCHEDULE_PROMPT_MAX}
                            value={draft.prompt}
                            onChange={(event) => set({ prompt: event.target.value })}
                            placeholder={t("sessionLifecycle.scheduled.promptPlaceholder")}
                        />
                        {issue("prompt") ? (
                            <span className="text-xs text-danger">
                                {t("sessionLifecycle.scheduled.promptMissing")}
                            </span>
                        ) : null}
                    </label>
                    {draft.target === "new" && draft.repoId ? (
                        <div className="flex min-w-0 flex-col gap-1">
                            <span className="font-medium">{t("code.finish.label")}</span>
                            <ui.Select
                                value={draft.finish ?? "leave"}
                                onValueChange={(next) => set({ finish: readFinishMode(next) })}
                                aria-label={t("code.finish.label")}
                                options={[
                                    {
                                        value: "leave",
                                        label: t("sessionLifecycle.scheduled.leave")
                                    },
                                    ...FINISH_MODES.map((mode) => ({
                                        value: mode,
                                        label: finishWords(t, mode).name
                                    }))
                                ]}
                            />
                            <span className="text-xs text-muted-foreground">
                                {draft.finish
                                    ? finishWords(t, draft.finish).hint
                                    : t("sessionLifecycle.scheduled.leaveHint")}
                            </span>
                        </div>
                    ) : null}
                    <div className="flex min-w-0 items-center justify-between gap-2">
                        <span className="min-w-0">{t("sessionLifecycle.scheduled.archiveEmpty")}</span>
                        <ui.Switch
                            checked={draft.archiveEmpty}
                            onChange={(archiveEmpty) => set({ archiveEmpty })}
                            aria-label={t("sessionLifecycle.scheduled.archiveEmpty")}
                        />
                    </div>
                    <div className="flex min-w-0 items-center justify-between gap-2">
                        <span className="min-w-0">{t("sessionLifecycle.scheduled.notify")}</span>
                        <ui.Switch
                            checked={draft.notify}
                            onChange={(notify) => set({ notify })}
                            aria-label={t("sessionLifecycle.scheduled.notify")}
                        />
                    </div>
                    {error ? (
                        <p role="alert" className="text-xs text-danger-ink">
                            {error}
                        </p>
                    ) : null}
                </div>
                <ui.DialogFooter>
                    <ui.Button variant="ghost" onClick={onClose} disabled={busy}>
                        {t("sessionLifecycle.cancel")}
                    </ui.Button>
                    <ui.Button onClick={() => void save()} disabled={busy}>
                        {t("sessionLifecycle.save")}
                    </ui.Button>
                </ui.DialogFooter>
            </ui.DialogContent>
        </ui.Dialog>
    );
}

function ScheduleHistory({ task, onClose }: { task: PersonalScheduleView; onClose: () => void }) {
    const t = useTranslations("polar");
    const format = useDisplayFormat();
    const [runs, setRuns] = useState<PersonalRunView[] | null>(null);
    const [failed, setFailed] = useState(false);
    useEffect(() => {
        const controller = new AbortController();
        readLifecycle<{ runs?: PersonalRunView[]; error?: string }>(
            "/api/polar/code/schedules/runs",
            { id: task.id },
            controller.signal
        )
            .then((answer) => (answer.runs ? setRuns(answer.runs) : setFailed(true)))
            .catch(() => !controller.signal.aborted && setFailed(true));
        return () => controller.abort();
    }, [task.id]);
    return (
        <ui.Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
            <ui.SheetContent className="sm:w-[28rem]">
                <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain p-4">
                    <ui.DialogTitle className="pe-8">
                        {t("sessionLifecycle.scheduled.historyOf", {
                            task: task.name || task.prompt.slice(0, 40)
                        })}
                    </ui.DialogTitle>
                    {failed ? (
                        <p className="text-sm text-muted-foreground">
                            {t("sessionLifecycle.errors.loadFailed")}
                        </p>
                    ) : runs === null ? (
                        <ui.Skeleton className="h-20 w-full" />
                    ) : runs.length === 0 ? (
                        <p className="text-sm text-muted-foreground">
                            {t("sessionLifecycle.scheduled.neverRan")}
                        </p>
                    ) : (
                        <ol className="flex min-w-0 flex-col gap-2">
                            {runs.map((run) => (
                                <li
                                    key={run.id}
                                    className="flex min-w-0 flex-col gap-0.5 rounded-md border border-border p-2 text-xs"
                                >
                                    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                                        <ui.Badge variant={STATUS_TONE[run.status]}>
                                            {t(`sessionLifecycle.scheduled.status.${run.status}`)}
                                        </ui.Badge>
                                        {run.trigger === "manual" ? (
                                            <ui.Badge variant="neutral">
                                                {t("sessionLifecycle.scheduled.manual")}
                                            </ui.Badge>
                                        ) : null}
                                        {run.outcome ? (
                                            <ui.Badge
                                                variant={
                                                    run.outcome === "failed" ? "danger" : "success"
                                                }
                                            >
                                                {t(
                                                    `sessionLifecycle.scheduled.outcome.${run.outcome}`
                                                )}
                                            </ui.Badge>
                                        ) : null}
                                        <span
                                            className="text-muted-foreground"
                                            title={format.dateTime(run.at)}
                                        >
                                            {relativeTime(run.at, format)}
                                        </span>
                                        {run.sessionId ? (
                                            <Link
                                                href={`/polar?session=${encodeURIComponent(run.sessionId)}`}
                                                prefetch={false}
                                                className="text-primary hover:underline"
                                            >
                                                {t("sessionLifecycle.scheduled.openSession")}
                                            </Link>
                                        ) : null}
                                    </div>
                                    {run.error ? (
                                        <p className="break-words text-muted-foreground">
                                            {run.error}
                                        </p>
                                    ) : null}
                                </li>
                            ))}
                        </ol>
                    )}
                </div>
            </ui.SheetContent>
        </ui.Dialog>
    );
}
