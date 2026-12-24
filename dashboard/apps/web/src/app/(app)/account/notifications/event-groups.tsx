"use client";

/**
 * The events, one collapsible card per group, the way Slack and Discord fold
 * their channel lists. A folded card still says how many of its events reach
 * you and whether the group is muted or on a schedule, so the page can stay
 * short without hiding anything that matters. Which cards are open is kept in
 * this browser.
 *
 * Each row is one line where it fits: the name, the delivery chips, and a menu
 * to mute the event for a while or give it hours. The same menu on a card's
 * header does it for the whole group. An app whose alerts are not events -
 * Chat - has a card of its own, muted the same way and from its right click
 * in the app menu.
 */

import Link from "next/link";
import * as core from "@polaris/core";
import { useEffect, useMemo, useState } from "react";
import { appMutesMentions, mentionsMutable } from "@/lib/app-mutes";
import {
    AtSign,
    Bell,
    BellOff,
    CalendarClock,
    Check,
    ChevronRight,
    Gamepad2,
    Mail,
    MoreHorizontal,
    Smartphone,
    Webhook
} from "lucide-react";
import {
    ProductMark,
    Badge,
    Button,
    Card,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
    cn,
    DateInput,
    settingType,
    useResetOnOpen
} from "@polaris/ui";
import { WeekdayPicker } from "@/components/weekday-picker";
import { useConnectionsHref } from "@/components/use-connections-href";
import { MESSAGE_ROWS, type MessageRow } from "@/lib/chat/in-game-choice";
import type { AppNotificationChannel } from "@/lib/notifications/app-channels";
import { NotificationGroupMark } from "@/components/notification-group-mark";
import { notificationGroupGate } from "@/lib/notifications/group-apps";
import { useDisplayFormat } from "@/components/display-format";
import { useLocale, useTranslations } from "@/components/i18n/i18n-provider";
import type { NamespaceTranslator } from "@/lib/i18n/types";
import type { DestinationView } from "@/lib/notifications/destinations";
import { eventDescription, eventLabel, groupLabel } from "./event-names";

type Translate = NamespaceTranslator<"accountNotifications">;

/** Where this browser keeps which groups are open. */
const OPEN_GROUPS_KEY = "polaris.notifications.openGroups";

function readOpenGroups(): Set<string> {
    try {
        const raw = window.localStorage.getItem(OPEN_GROUPS_KEY);
        const parsed: unknown = raw ? JSON.parse(raw) : [];
        return new Set(Array.isArray(parsed) ? parsed.filter((v) => typeof v === "string") : []);
    } catch {
        return new Set();
    }
}

function writeOpenGroups(open: Set<string>) {
    try {
        window.localStorage.setItem(OPEN_GROUPS_KEY, JSON.stringify([...open]));
    } catch {
        // Private windows and full storage: the cards just open folded next time.
    }
}

/** How many of a group's events reach the account somewhere. */
export function groupSummary(
    events: readonly { id: string }[],
    state: Map<string, core.NotificationRule>
): { on: number; total: number } {
    let on = 0;
    let total = 0;
    for (const entry of events) {
        const rule = state.get(entry.id);
        if (!rule) continue;
        total += 1;
        if (!core.isMuted(rule)) on += 1;
    }
    return { on, total };
}

export interface HoldControls {
    holds: core.NotificationHolds;
    timeZone: string;
    onMute: (target: core.HoldTarget, duration: core.NotificationMuteDuration | null) => void;
    onSchedule: (target: core.HoldTarget, schedule: core.NotificationSchedule | null) => void;
    /** Whether a whole app's mute holds back mentions too. Absent where nothing
     *  saves it, and then it is not offered. */
    onMuteMentions?: (app: core.AppHoldId, on: boolean) => void;
}

export function EventGroups({
    state,
    destinations,
    onChange,
    hold,
    appHolds = [],
    channels = [],
    onToggleChannel,
    savingChannels
}: {
    state: Map<string, core.NotificationRule>;
    destinations: DestinationView[];
    onChange: (event: string, rule: core.NotificationRule) => void;
    hold: HoldControls;
    /** The apps muted as a whole that this account can open. */
    appHolds?: readonly core.AppHoldId[];
    /** The ways of delivery apps add to the Chat message rows. */
    channels?: readonly AppNotificationChannel[];
    onToggleChannel?: (channel: AppNotificationChannel, row: MessageRow) => void;
    /** The channels (`<app>:<id>`) whose last press is still being saved. */
    savingChannels?: ReadonlySet<string>;
}) {
    // Folded until this browser says otherwise. Read after mount, so the
    // server's markup and the first client render agree.
    const [open, setOpen] = useState<Set<string>>(() => new Set());
    useEffect(() => setOpen(readOpenGroups()), []);
    // A group with no rule handed in is one the account cannot open: the page
    // leaves out the rules of apps it has no access to.
    const groups = core
        .notificationGroups()
        .filter((group) =>
            core.notificationEvents().some((entry) => entry.group === group && state.has(entry.id))
        );

    function toggle(group: string) {
        setOpen((current) => {
            const next = new Set(current);
            if (next.has(group)) next.delete(group);
            else next.add(group);
            writeOpenGroups(next);
            return next;
        });
    }

    // An app muted as a whole sits inside its own group's card when it has
    // one (Chat's missed calls and its messages are one Chat card); only an app
    // with no group on the page keeps a card of its own.
    const foldedInto = new Map<string, core.AppHoldId>();
    for (const group of groups) {
        const app = appHolds.find((id) => notificationGroupGate(group) === id);
        if (app) foldedInto.set(group, app);
    }
    const folded = new Set(foldedInto.values());

    return (
        <div className="flex flex-col gap-2">
            {groups.map((group) => (
                <EventGroup
                    key={group}
                    group={group}
                    appHold={foldedInto.get(group)}
                    open={open.has(group)}
                    onToggle={() => toggle(group)}
                    state={state}
                    destinations={destinations}
                    onChange={onChange}
                    hold={hold}
                    channels={group === "chat" ? channels : []}
                    onToggleChannel={onToggleChannel}
                    savingChannels={savingChannels}
                />
            ))}
            {/* An account without Chat's alerts may still be offered a channel:
                somebody it already reaches needs a way to turn it off. */}
            {channels.length > 0 && onToggleChannel && !groups.includes("chat") ? (
                <Card>
                    <ul className="divide-y divide-border">
                        <MessageRows
                            channels={channels}
                            onToggle={onToggleChannel}
                            saving={savingChannels}
                        />
                    </ul>
                </Card>
            ) : null}
            {appHolds
                .filter((app) => !folded.has(app))
                .map((app) => (
                    <AppHoldCard key={app} app={app} hold={hold} />
                ))}
        </div>
    );
}

/** An app muted as a whole, with no events to list: its name, what the mute
 *  covers, whether it is muted, and the menu that mutes it. */
function AppHoldCard({ app, hold }: { app: core.AppHoldId; hold: HoldControls }) {
    const t = useTranslations("accountNotifications");
    const target: core.HoldTarget = { kind: "app", id: app };
    const label = t(`appHolds.${app}`);
    const hint = t(`appHolds.${app}Hint`);
    return (
        <Card className="overflow-visible">
            <div className="flex items-center gap-1 pe-2">
                <div className="flex min-w-0 flex-1 items-center gap-2 py-2.5 ps-9 pe-3">
                    <ProductMark app={app} />
                    <span className={cn(settingType.body, "truncate font-semibold")} title={label}>
                        {label}
                    </span>
                    <span
                        className={cn(settingType.hint, "hidden truncate sm:inline")}
                        title={hint}
                    >
                        {hint}
                    </span>
                </div>
                <HoldState target={target} hold={hold} compact />
                <HoldMenu target={target} name={label} hold={hold} schedulable={false} />
            </div>
        </Card>
    );
}

export function EventGroup({
    group,
    appHold,
    open,
    onToggle,
    state,
    destinations,
    onChange,
    hold,
    channels = [],
    onToggleChannel,
    savingChannels
}: {
    group: core.NotificationGroup;
    /** The app muted as a whole that this group belongs to: its mute is the
     *  first row of the card, and shows on the header while it holds. */
    appHold?: core.AppHoldId;
    open: boolean;
    onToggle: () => void;
    state: Map<string, core.NotificationRule>;
    destinations: DestinationView[];
    onChange: (event: string, rule: core.NotificationRule) => void;
    hold: HoldControls;
    channels?: readonly AppNotificationChannel[];
    onToggleChannel?: (channel: AppNotificationChannel, row: MessageRow) => void;
    savingChannels?: ReadonlySet<string>;
}) {
    const t = useTranslations("accountNotifications");
    const events = core.notificationEvents().filter((entry) => entry.group === group);
    const { on, total } = groupSummary(events, state);
    const target: core.HoldTarget = { kind: "group", id: group };
    const label = groupLabel(t, group);
    const panelId = `notify-group-${group}`;
    const appTarget: core.HoldTarget | null = appHold ? { kind: "app", id: appHold } : null;

    return (
        <Card className="overflow-visible">
            <div className="flex items-center gap-1 pe-2">
                <button
                    type="button"
                    onClick={onToggle}
                    aria-expanded={open}
                    aria-controls={panelId}
                    className="flex min-w-0 flex-1 items-center gap-2 px-3 py-2.5 text-start"
                >
                    <ChevronRight
                        className={cn(
                            "size-4 shrink-0 text-muted-foreground transition-transform",
                            open && "rotate-90"
                        )}
                        aria-hidden
                    />
                    <NotificationGroupMark group={group} label={label} />
                    <span className={cn(settingType.body, "truncate font-semibold")} title={label}>
                        {label}
                    </span>
                    <span
                        className={cn(settingType.hint, "min-w-0 max-w-full shrink-0 truncate")}
                        title={t("holds.summary", { on, total })}
                    >
                        {t("holds.summary", { on, total })}
                    </span>
                </button>
                {appTarget ? <HoldState target={appTarget} hold={hold} compact /> : null}
                <HoldState target={target} hold={hold} compact />
                <HoldMenu target={target} name={label} hold={hold} />
            </div>
            {open ? (
                <ul id={panelId} className="divide-y divide-border border-t border-border">
                    {appHold && appTarget ? (
                        <li className="flex items-center gap-1 px-3 py-2">
                            <div className="min-w-0 flex-1">
                                <p
                                    className={cn(settingType.body, "truncate font-medium")}
                                    title={t(`appHolds.${appHold}`)}
                                >
                                    {t(`appHolds.${appHold}`)}
                                </p>
                                <p
                                    className={cn(settingType.hint, "truncate")}
                                    title={t(`appHolds.${appHold}Hint`)}
                                >
                                    {t(`appHolds.${appHold}Hint`)}
                                </p>
                            </div>
                            <HoldState target={appTarget} hold={hold} compact />
                            <HoldMenu
                                target={appTarget}
                                name={t(`appHolds.${appHold}`)}
                                hold={hold}
                                schedulable={false}
                            />
                        </li>
                    ) : null}
                    {channels.length > 0 && onToggleChannel ? (
                        <MessageRows
                            channels={channels}
                            onToggle={onToggleChannel}
                            saving={savingChannels}
                        />
                    ) : null}
                    {events.map((entry) => {
                        const rule = state.get(entry.id);
                        if (!rule) return null;
                        const name = eventLabel(t, entry.id) ?? entry.id;
                        const eventTarget: core.HoldTarget = { kind: "event", id: entry.id };
                        return (
                            <li
                                key={entry.id}
                                className="flex flex-col gap-1.5 px-3 py-2 sm:flex-row sm:items-center sm:gap-3"
                            >
                                <div className="min-w-0 sm:flex-1">
                                    <div className="flex min-w-0 items-center gap-2">
                                        <p
                                            className={cn(settingType.body, "truncate font-medium")}
                                            title={name}
                                        >
                                            {name}
                                        </p>
                                        {core.isMuted(rule) ? (
                                            <Badge>{t("rules.muted")}</Badge>
                                        ) : null}
                                    </div>
                                    <p
                                        className={cn(settingType.hint, "truncate")}
                                        title={eventDescription(t, entry.id)}
                                    >
                                        {eventDescription(t, entry.id)}
                                    </p>
                                    {entry.critical ? null : (
                                        <HoldState target={eventTarget} hold={hold} />
                                    )}
                                </div>
                                <div className="flex min-w-0 items-center gap-1">
                                    <RuleChips
                                        eventId={entry.id}
                                        rule={rule}
                                        critical={entry.critical === true}
                                        offBell={entry.offBell === true}
                                        destinations={destinations}
                                        onChange={onChange}
                                    />
                                    {entry.critical ? null : (
                                        <HoldMenu target={eventTarget} name={name} hold={hold} />
                                    )}
                                </div>
                            </li>
                        );
                    })}
                </ul>
            ) : null}
        </Card>
    );
}

/**
 * The Chat messages themselves, which are not alerts: each kind of message with
 * the toggles of the apps that can deliver it somewhere else. A channel that
 * cannot be switched yet says why instead, with where to fix it.
 */
function MessageRows({
    channels,
    onToggle,
    saving
}: {
    channels: readonly AppNotificationChannel[];
    onToggle: (channel: AppNotificationChannel, row: MessageRow) => void;
    saving?: ReadonlySet<string>;
}) {
    const t = useTranslations("accountNotifications");
    const connectionsLink = useConnectionsHref();
    return (
        <>
            {MESSAGE_ROWS.map((row) => {
                const offered = channels.filter((channel) => channel.rows.includes(row));
                if (offered.length === 0) return null;
                const name = t(`messageRows.${row === "chat.direct" ? "direct" : "rooms"}.title`);
                const hint = t(`messageRows.${row === "chat.direct" ? "direct" : "rooms"}.hint`);
                return (
                    <li
                        key={row}
                        className="flex flex-col gap-1.5 px-3 py-2 sm:flex-row sm:items-center sm:gap-3"
                    >
                        <div className="min-w-0 sm:flex-1">
                            <p className={cn(settingType.body, "truncate font-medium")} title={name}>
                                {name}
                            </p>
                            <p className={cn(settingType.hint, "truncate")} title={hint}>
                                {hint}
                            </p>
                        </div>
                        <div className="flex min-w-0 flex-wrap items-center gap-1">
                            {offered
                                .filter((channel) => channel.ready)
                                .map((channel) => (
                                    <Chip
                                        key={`${channel.appId}:${channel.id}`}
                                        icon={Gamepad2}
                                        label={channel.label}
                                        title={channel.description}
                                        on={channel.on.includes(row)}
                                        disabled={saving?.has(`${channel.appId}:${channel.id}`)}
                                        onClick={() => onToggle(channel, row)}
                                    />
                                ))}
                        </div>
                    </li>
                );
            })}
            {channels.map((channel) =>
                channel.ready || !channel.unavailable ? null : (
                    <li
                        key={`${channel.appId}:${channel.id}`}
                        className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                    >
                        <p className={cn(settingType.hint, "min-w-[min(100%,16rem)] flex-1")}>
                            {channel.unavailable.message}
                        </p>
                        {channel.unavailable.action ? (
                            <Button asChild size="sm" variant="outline" className="shrink-0">
                                <Link
                                    href={
                                        channel.unavailable.action.path === "/account/connections"
                                            ? connectionsLink
                                            : channel.unavailable.action.path
                                    }
                                >
                                    {channel.unavailable.action.label}
                                </Link>
                            </Button>
                        ) : null}
                    </li>
                )
            )}
        </>
    );
}

/** "Muted until 14:00" and "Mon-Fri, 09:00-18:00", with the button that lifts
 *  each. Nothing when neither is set. */
function HoldState({
    target,
    hold,
    compact = false
}: {
    target: core.HoldTarget;
    hold: HoldControls;
    compact?: boolean;
}) {
    const t = useTranslations("accountNotifications");
    const format = useDisplayFormat();
    const locale = useLocale();
    const key = core.holdKey(target);
    const mute = hold.holds.mutes[key];
    const muted = core.muteActive(mute, new Date());
    const schedule = hold.holds.schedules[key];
    if (!muted && !schedule) return null;

    const untilLabel = (until: string) => {
        const at = new Date(until);
        return format.date(at) === format.date(new Date()) ? format.time(at) : format.dateTime(at);
    };
    const muteText = mute?.until
        ? t("holds.mutedUntil", { time: untilLabel(mute.until) })
        : t("holds.muted");
    const scheduleText = schedule
        ? describeSchedule(t, schedule, core.weekOrderFrom(format.weekStartsOn), locale)
        : "";

    if (compact) {
        const text = muted ? muteText : scheduleText;
        const Icon = muted ? BellOff : CalendarClock;
        return (
            <span className={cn(settingType.hint, "flex min-w-0 shrink items-center gap-1.5")}>
                <span className="flex min-w-0 items-center gap-1" title={text}>
                    <Icon className="size-3.5 shrink-0" aria-hidden />
                    <span className="hidden truncate sm:inline">{text}</span>
                    <span className="sr-only sm:hidden">{text}</span>
                </span>
                {muted ? (
                    <button
                        type="button"
                        onClick={() => hold.onMute(target, null)}
                        className="shrink-0 font-medium text-primary hover:underline"
                    >
                        {t("holds.unmute")}
                    </button>
                ) : null}
            </span>
        );
    }

    return (
        <div
            className={cn(settingType.hint, "mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5")}
        >
            {muted ? (
                <span className="flex min-w-0 items-center gap-1">
                    <BellOff className="size-3.5 shrink-0" aria-hidden />
                    <span className="truncate" title={muteText}>
                        {muteText}
                    </span>
                    <button
                        type="button"
                        onClick={() => hold.onMute(target, null)}
                        className="font-medium text-primary hover:underline"
                    >
                        {t("holds.unmute")}
                    </button>
                </span>
            ) : null}
            {schedule ? (
                <span className="flex min-w-0 items-center gap-1">
                    <CalendarClock className="size-3.5 shrink-0" aria-hidden />
                    <span className="truncate" title={scheduleText}>
                        {scheduleText}
                    </span>
                </span>
            ) : null}
        </div>
    );
}

/** The days and hours of a schedule in a line. */
export function describeSchedule(
    t: Translate,
    schedule: core.NotificationSchedule,
    weekOrder: readonly number[],
    locale: string
): string {
    const mask = schedule.days & core.EVERY_DAY;
    const days =
        mask === core.EVERY_DAY
            ? t("holds.everyDay")
            : mask === core.WEEKDAYS
              ? t("holds.weekdays")
              : mask === core.WEEKEND
                ? t("holds.weekends")
                : weekOrder
                      .filter((day) => core.runsOnDay(mask, day))
                      .map((day) => core.weekdayNames(locale, "short")[day])
                      .join(", ");
    const hours =
        schedule.startMinute === schedule.endMinute
            ? t("holds.allDay")
            : t("holds.hours", {
                  from: core.clockTime(schedule.startMinute),
                  to: core.clockTime(schedule.endMinute)
              });
    return `${days}, ${hours}`;
}

/** Mute for a while, unmute, and set or clear hours, for an event or a group. */
function HoldMenu({
    target,
    name,
    hold,
    schedulable = true
}: {
    target: core.HoldTarget;
    name: string;
    hold: HoldControls;
    /** False for a whole app's hold, which is a mute only. */
    schedulable?: boolean;
}) {
    const t = useTranslations("accountNotifications");
    const [editing, setEditing] = useState(false);
    const key = core.holdKey(target);
    const muted = core.muteActive(hold.holds.mutes[key], new Date());
    const schedule = hold.holds.schedules[key];
    // Chat's mute lets a mention through unless it is set to hold it too, the
    // same switch the app menu offers while muted.
    const mentionsApp =
        target.kind === "app" && muted && hold.onMuteMentions && mentionsMutable(target.id)
            ? target.id
            : null;
    const mentionsMuted = mentionsApp
        ? appMutesMentions(hold.holds, mentionsApp, new Date())
        : false;

    return (
        <>
            <DropdownMenu>
                <DropdownMenuTrigger asChild>
                    <Button
                        variant="ghost"
                        size="icon"
                        className="size-7 shrink-0"
                        aria-label={t("holds.options", { name })}
                        title={t("holds.options", { name })}
                    >
                        <MoreHorizontal className="size-4" />
                    </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                    {muted ? (
                        <DropdownMenuItem onSelect={() => hold.onMute(target, null)}>
                            <Bell />
                            {t("holds.unmute")}
                        </DropdownMenuItem>
                    ) : null}
                    {mentionsApp ? (
                        <DropdownMenuItem
                            onSelect={(event) => {
                                event.preventDefault();
                                hold.onMuteMentions?.(mentionsApp, !mentionsMuted);
                            }}
                        >
                            <AtSign />
                            <span className="min-w-0 flex-1 truncate">
                                {t("holds.muteMentions")}
                            </span>
                            {mentionsMuted ? <Check aria-label={t("holds.mentionsOn")} /> : null}
                        </DropdownMenuItem>
                    ) : null}
                    <DropdownMenuLabel>{t("holds.muteFor")}</DropdownMenuLabel>
                    {core.NOTIFICATION_MUTE_DURATIONS.map((duration) => (
                        <DropdownMenuItem
                            key={duration}
                            onSelect={() => hold.onMute(target, duration)}
                        >
                            <BellOff />
                            {t(`holds.durations.${duration}`)}
                        </DropdownMenuItem>
                    ))}
                    {schedulable ? (
                        <>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem onSelect={() => setEditing(true)}>
                                <CalendarClock />
                                {schedule ? t("holds.editSchedule") : t("holds.setSchedule")}
                            </DropdownMenuItem>
                        </>
                    ) : null}
                </DropdownMenuContent>
            </DropdownMenu>
            {/* Mounted only while open, so it starts from what is saved each time. */}
            {editing ? (
                <ScheduleDialog
                    open
                    onOpenChange={setEditing}
                    name={name}
                    initial={schedule ?? null}
                    timeZone={hold.timeZone}
                    onSave={(next) => {
                        hold.onSchedule(target, next);
                        setEditing(false);
                    }}
                />
            ) : null}
        </>
    );
}

/** Office hours, Monday to Friday: what almost everybody sets first. */
const DEFAULT_SCHEDULE: core.NotificationSchedule = {
    days: core.WEEKDAYS,
    startMinute: 9 * 60,
    endMinute: 18 * 60
};

function ScheduleDialog({
    open,
    onOpenChange,
    name,
    initial,
    timeZone,
    onSave
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    name: string;
    initial: core.NotificationSchedule | null;
    timeZone: string;
    onSave: (schedule: core.NotificationSchedule | null) => void;
}) {
    const t = useTranslations("accountNotifications");
    const start = initial ?? DEFAULT_SCHEDULE;
    const [days, setDays] = useState(start.days);
    const [from, setFrom] = useState(core.clockTime(start.startMinute));
    const [to, setTo] = useState(core.clockTime(start.endMinute));
    useResetOnOpen(open, () => {
        setDays(start.days);
        setFrom(core.clockTime(start.startMinute));
        setTo(core.clockTime(start.endMinute));
    });

    const checked = useMemo(
        () =>
            core.notificationScheduleSchema.safeParse({
                days,
                startMinute: core.clockMinute(from),
                endMinute: core.clockMinute(to)
            }),
        [days, from, to]
    );
    const problem = days === 0 ? t("holds.needDays") : !checked.success ? t("quiet.invalid") : null;

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="max-w-md">
                <DialogHeader>
                    <DialogTitle>{t("holds.scheduleTitle", { name })}</DialogTitle>
                    <DialogDescription>
                        {t("holds.scheduleHint", { zone: timeZone })}
                    </DialogDescription>
                </DialogHeader>
                <div className="flex flex-col gap-3">
                    <WeekdayPicker legend={t("holds.days")} days={days} onChange={setDays} />
                    <div className="grid grid-cols-2 gap-3">
                        <label className={cn(settingType.hint, "flex flex-col gap-1")}>
                            {t("quiet.from")}
                            <DateInput
                                mode="time"
                                value={from}
                                onChange={(e) => setFrom(e.target.value)}
                            />
                        </label>
                        <label className={cn(settingType.hint, "flex flex-col gap-1")}>
                            {t("quiet.until")}
                            <DateInput
                                mode="time"
                                value={to}
                                onChange={(e) => setTo(e.target.value)}
                            />
                        </label>
                    </div>
                    {problem ? <p className={settingType.error}>{problem}</p> : null}
                    <div className="flex flex-wrap justify-end gap-2">
                        {initial ? (
                            <Button
                                variant="ghost"
                                className="me-auto"
                                onClick={() => onSave(null)}
                            >
                                {t("holds.removeSchedule")}
                            </Button>
                        ) : null}
                        <Button variant="ghost" onClick={() => onOpenChange(false)}>
                            {t("holds.cancel")}
                        </Button>
                        <Button
                            disabled={!checked.success}
                            onClick={() => checked.success && onSave(checked.data)}
                        >
                            {t("quiet.save")}
                        </Button>
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    );
}

/** The delivery toggles for one event, as chips that read as on or off. */
function RuleChips({
    eventId,
    rule,
    critical,
    offBell,
    destinations,
    onChange
}: {
    eventId: string;
    rule: core.NotificationRule;
    critical: boolean;
    offBell: boolean;
    destinations: DestinationView[];
    onChange: (event: string, rule: core.NotificationRule) => void;
}) {
    const t = useTranslations("accountNotifications");

    function toggleDestination(id: string) {
        const on = rule.destinations.includes(id);
        onChange(eventId, {
            ...rule,
            destinations: on
                ? rule.destinations.filter((entry) => entry !== id)
                : [...rule.destinations, id]
        });
    }

    return (
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 sm:justify-end">
            <Chip
                icon={Bell}
                label={t("rules.inApp")}
                on={rule.inapp}
                // A security alert always leaves a record; only where else it goes
                // is negotiable.
                // And one whose own screen already carries it never does.
                disabled={critical || offBell}
                title={
                    critical
                        ? t("rules.securityAlways")
                        : offBell
                          ? t("rules.shownOnItsScreen")
                          : undefined
                }
                onClick={() => onChange(eventId, { ...rule, inapp: !rule.inapp })}
            />
            <Chip
                icon={Mail}
                label={t("rules.email")}
                on={rule.email}
                onClick={() => onChange(eventId, { ...rule, email: !rule.email })}
            />
            {destinations.map((destination) => (
                <Chip
                    key={destination.id}
                    icon={destination.kind === "sms" ? Smartphone : Webhook}
                    label={destination.name}
                    on={rule.destinations.includes(destination.id)}
                    disabled={!destination.enabled}
                    title={destination.enabled ? destination.targetHint : t("rules.destinationOff")}
                    onClick={() => toggleDestination(destination.id)}
                />
            ))}
        </div>
    );
}

function Chip({
    icon: Icon,
    label,
    on,
    disabled,
    title,
    onClick
}: {
    icon: typeof Webhook;
    label: string;
    on: boolean;
    disabled?: boolean;
    title?: string;
    onClick: () => void;
}) {
    return (
        <button
            type="button"
            onClick={onClick}
            disabled={disabled}
            title={title ?? label}
            aria-pressed={on}
            className={cn(
                settingType.small,
                "inline-flex max-w-48 items-center gap-1 rounded-full border px-2 py-0.5 font-medium transition-colors",
                on
                    ? "border-transparent bg-primary/15 text-primary"
                    : "border-border bg-muted text-muted-foreground hover:text-foreground",
                disabled && "cursor-not-allowed opacity-60 hover:text-muted-foreground"
            )}
        >
            <Icon className="size-3 shrink-0" />
            <span className="truncate" title={label}>
                {label}
            </span>
        </button>
    );
}
