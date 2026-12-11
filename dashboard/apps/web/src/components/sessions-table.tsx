"use client";

/**
 * The table of signed-in sessions, shared by the account's own list and by the
 * administrator reading somebody else's. One component so both show the same
 * facts about a session and neither grows a column the other lacks.
 *
 * The address a session was opened on is a column of its own because a
 * deployment answers on several names - polaris.local on the LAN, its domain
 * from outside - and the session cookie is host-only. The same person on the
 * same machine therefore holds one session per name, and without the address
 * those rows are indistinguishable.
 *
 * The device label and the address both come from the client, so they are shown
 * as what they are - a description - and never used to decide anything. How each
 * session signed in is the one fact here that is not a claim: it is what the
 * server watched happen, which is why it sits on the row rather than behind it.
 */

import Link from "next/link";
import { Fragment, useState, type ReactNode } from "react";
import { DeviceGroupRow, GroupRowCells } from "@/components/device-group-row";
import { deviceMembers, groupByDevice, type DeviceGroup } from "@/lib/device-sessions/device-groups";
import { Badge, Button, cn } from "@polaris/ui";
import type { DeviceSessionView } from "@/lib/device-sessions/sessions";
import { RelativeTime } from "@/components/relative-time";
import type { VaultClientRow } from "@/lib/vault/devices";
import type { SessionView } from "@/lib/session-directory";
import { readClientDevice } from "@/lib/vault/client-device";
import { DeviceSessionRows } from "@/components/device-session-rows";
import { clientKindText, signInText } from "@/lib/sign-in-words";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { isOnline, OnlineDot, useNow } from "@/components/presence";
import type { ExtensionSessionView } from "@/lib/extension/sessions";
import { addressLine, DeviceAddress } from "@/components/device-address";
import { BrowserMark, ClientKindMark, SystemMark } from "@/components/client-marks";
import { History, KeyRound, Lock, LockOpen, LogOut, Monitor, PanelRightOpen } from "lucide-react";
import { machinesOf, type Machine } from "@/lib/device-sessions/machines";

/**
 * When a row was last active: the reader's own phrase for it ("3 minutes ago",
 * the date past a month), inside a real `<time>` so the instant is in the markup
 * and not only in words.
 */
function LastActive({ iso }: { iso: string }) {
    return (
        <time dateTime={iso}>
            <RelativeTime iso={iso} />
        </time>
    );
}

/**
 * The same, for a message's `<time></time>` tag. A tag is filled by a function -
 * handed an element instead, the formatter refuses the message and the row read
 * "Last active <time></time>", markup and all.
 */
const timeTag = (iso: string) => () => <LastActive key="time" iso={iso} />;

/**
 * Whether a row is in use right now: the reader's own session always is, and
 * any other by the window the rest of Polaris calls somebody online
 * (`ONLINE_WINDOW_MS`, three minutes - a session records activity at most once
 * a minute, so a shorter window would blink off between two writes).
 */
export function inUseNow(row: { lastSeenAt: string; current?: boolean }, now: number): boolean {
    return row.current === true || isOnline(row.lastSeenAt, now);
}

/**
 * The rows in use first, the reader's own at the very top, and otherwise in the
 * order they came - newest first, as the directory reads them. Stable, so a row
 * does not jump past its neighbors when nothing about it changed.
 */
export function inUseFirst<T extends { lastSeenAt: string; current?: boolean }>(
    rows: readonly T[],
    now: number
): T[] {
    const rank = (row: T) => (row.current ? 0 : inUseNow(row, now) ? 1 : 2);
    return rows
        .map((row, index) => ({ row, index, rank: rank(row) }))
        .sort((a, b) => a.rank - b.rank || a.index - b.index)
        .map(({ row }) => row);
}

/** The green mark on a row in use right now. */
function ActiveNowBadge() {
    const t = useTranslations("components");
    return (
        <Badge variant="success" title={t("sessionsTable.activeNowHint")}>
            <OnlineDot />
            {t("sessionsTable.activeNow")}
        </Badge>
    );
}

/**
 * The columns a narrow layout drops, folded under a row's name: where it was
 * seen from until the Address column arrives at `lg`, and the name it arrived
 * on until the Domain column does at `2xl`. One line, cut with an ellipsis.
 */
export function FoldedColumns({
    where,
    host,
    compact
}: {
    where: ReactNode;
    host: string | null;
    compact: boolean;
}) {
    // The whole line on hover, for when the ellipsis cut it.
    const title = [typeof where === "string" ? where : null, compact ? null : host]
        .filter(Boolean)
        .join(" - ");
    // A dialog has no columns to fold back: everything is said here, at every width.
    if (compact)
        return (
            <p className="truncate text-xs text-muted-foreground" title={title || undefined}>
                {where}
            </p>
        );
    return (
        <p className="truncate text-xs text-muted-foreground 2xl:hidden" title={title || undefined}>
            <span className="lg:hidden">
                {where}
                {host ? " - " : null}
            </span>
            {host}
        </p>
    );
}

/** The name a session arrived on, or that none was recorded - muted, as every
 *  placeholder in the table is, while a recorded one reads like the other columns. */
export function HostName({ host }: { host: string | null }) {
    const t = useTranslations("components");
    return (
        <span className={cn("block truncate", !host && "text-muted-foreground")}>
            {host ?? t("sessionsTable.notRecorded")}
        </span>
    );
}

/** Where a session came from, as one line, for the surfaces too narrow to hold
 *  the columns - and for the approval card, which is not a table at all. */
export function sessionOrigin(session: SessionView, unknown: string, via: string): string {
    return [addressLine(session, via), session.host].filter(Boolean).join(" - ") || unknown;
}

/**
 * Which device let this session in, on the row for the session it let in.
 *
 * Two sign-ins here were not answered by the person signing in - one approved
 * from this very list, one let through by scanning the code on its screen - and
 * until this line existed the list said only that somebody had allowed them. The
 * device that gave the answer is the fact that matters: if it is one the owner
 * does not have any more, every session it let in is suspect, and this is the
 * screen where that is acted on.
 *
 * The label is what was recorded at the time. A session that has since been
 * signed out still names its device and simply stops linking anywhere - and so
 * does one an administrator is reading, since the history behind that link is
 * the account holder's own and this reader is not them.
 */
export function AuthorizedBy({
    session,
    ownHistory
}: {
    session: SessionView;
    ownHistory: boolean;
}) {
    const t = useTranslations("components");
    const authorizer = session.authorizedBy;
    if (!authorizer) return null;
    const how =
        session.signIn.method === "qr-code"
            ? t("sessionsTable.scannedBy")
            : session.signIn.method === "address-handoff"
              ? t("sessionsTable.movedFrom")
              : t("sessionsTable.allowedBy");
    return (
        <p className="flex flex-wrap items-center gap-1 truncate text-xs text-muted-foreground">
            <KeyRound className="size-3 shrink-0" aria-hidden />
            <span>{how}</span>
            {authorizer.live && ownHistory ? (
                <Link
                    href={`/account/activity?session=${authorizer.sessionId}`}
                    className="min-w-0 truncate underline-offset-2 hover:text-foreground hover:underline"
                >
                    {authorizer.device}
                </Link>
            ) : (
                <span className="min-w-0 truncate">{authorizer.device}</span>
            )}
            {authorizer.current ? (
                <Badge variant="neutral">{t("sessionsTable.thisDevice")}</Badge>
            ) : null}
            {!authorizer.live ? (
                <Badge variant="warning">{t("sessionsTable.signedOutSince")}</Badge>
            ) : null}
        </p>
    );
}

/**
 * One of the two "what is this" columns: the mark, the name, and the version
 * where the client stated one.
 *
 * The version is quieter than the name on purpose. Somebody scanning this column
 * is looking for "which of these is Firefox", and only stops on the number once
 * they have found the row - so the number must not compete for the first read.
 * Where no version was claimed nothing is drawn: a dash would read as a version
 * that is missing rather than one that was never sent.
 */
function ClientCell({
    mark,
    name,
    version
}: {
    mark: ReactNode;
    name: string;
    version: string | null;
}) {
    return (
        <span className="flex items-center gap-2">
            {mark}
            <span className="truncate">{name}</span>
            {version ? <span className="tabular-nums text-muted-foreground">{version}</span> : null}
        </span>
    );
}

export function SessionsTable({
    sessions,
    extensions = [],
    clients = [],
    busyId,
    activityHref,
    onRevoke,
    onDisconnect,
    onPinExtension,
    onPin,
    emptyLabel,
    compact = false,
    deviceSessions = [],
    onSignOutDevice,
    onPinDevice,
    onSignOutGroup,
    onBlockGroup
}: {
    sessions: SessionView[];
    /**
     * The apps signed in to this account, listed beside the browsers that are.
     *
     * They were a card of their own underneath, which said they were something
     * else - the extension is not an external service, it is this account signed
     * in from the same machine as the row above it. A client is a different
     * credential from a session, so the row carries no Sign out: ending one takes
     * the vault key with it, which is not the act the button above it performs.
     *
     * What they cannot report is an address, because nothing about a client is
     * observed - it says what it is and that is all there is. Those columns say
     * so rather than being left blank.
     */
    clients?: VaultClientRow[];
    /**
     * The browser extensions connected to this account.
     *
     * A row like the sessions above it and not like the clients below: a
     * connection is observed - Polaris saw the request that made it and sees
     * every one it makes since - so it has an address, a name it arrived on and
     * a last-active of its own, and ending one is a press here rather than a
     * trip to another screen.
     */
    extensions?: ExtensionSessionView[];
    /** Ends one connection. Left out where the reader is not its owner. */
    onDisconnect?: (extension: ExtensionSessionView) => void;
    /** The address lock for one connection, as `onPin` is for a session. */
    onPinExtension?: (extension: ExtensionSessionView, pinned: boolean | null) => void;
    /** The session with an action in flight, or "all" while every other one ends. */
    busyId: string | null;
    /** Where this session's history is read. Left out where the reader has no
     *  business reading the account's log. */
    activityHref?: (session: { readonly id: string }) => string;
    onRevoke: (session: SessionView) => void;
    /**
     * Tie this one session to its address, untie it, or hand it back to the
     * account's rule (null).
     *
     * Left out where the reader is not the owner - an administrator reading
     * somebody's sessions may end one, which is a safety valve, and may not
     * quietly change what that person's laptop is allowed to do.
     */
    onPin?: (session: SessionView, pinned: boolean | null) => void;
    emptyLabel: string;
    /** For the dialogs, whose box is a fixed width the viewport says nothing
     *  about. The columns fold into the device cell rather than being decided by
     *  a breakpoint that would put the table on a scrollbar at every size. */
    compact?: boolean;
    /** The apps signed in on a device of their own (command line, Stream Deck,
     *  TV), rows of their own kind - see `device-session-rows`. */
    deviceSessions?: readonly DeviceSessionView[];
    onSignOutDevice?: (session: DeviceSessionView) => void;
    onPinDevice?: (session: DeviceSessionView, pinned: boolean | null) => void;
    /** Signs out every session of one device. Left out where the reader is not its owner. */
    onSignOutGroup?: (group: DeviceGroup) => void;
    /** Blocks one device. Left out where the reader is not its owner. */
    onBlockGroup?: (group: DeviceGroup) => void;
}) {
    const t = useTranslations("components");
    // Devices folded shut by the reader; every one starts open.
    const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
    // A clock that ticks, so a row stops reading "Active now" once it is not
    // without the page having to be reloaded - and starts when it is.
    const now = useNow();
    const sessionRows = inUseFirst(sessions, now);
    const extensionRows = inUseFirst(extensions, now);
    const groups = groupByDevice(deviceMembers({ sessions, deviceSessions, extensions }));
    const machines = machinesOf([
        ...sessions.map((session) => ({
            id: session.id,
            ip: session.ip,
            os: session.os,
            current: session.current
        })),
        ...extensions.map((extension) => ({
            id: extension.id,
            ip: extension.ip,
            os: extension.os
        })),
        ...deviceSessions.map((device) => ({
            id: device.id,
            ip: device.lastUsedIp ?? device.signedInIp,
            os: device.os,
            hostname: device.hostname
        }))
    ], groups);
    const grouped = new Set(groups.flatMap((group) => group.memberIds));
    // Rows on no device of their own. Under the last device group with nothing
    // between them they read as that device's, so they get a header of their own.
    const looseCount =
        sessions.filter((session) => !grouped.has(session.id)).length +
        extensions.filter((extension) => !grouped.has(extension.id)).length +
        deviceSessions.filter((device) => !grouped.has(device.id)).length +
        clients.length;
    function toggle(key: string) {
        setCollapsed((was) => {
            const next = new Set(was);
            if (next.has(key)) next.delete(key);
            else next.add(key);
            return next;
        });
    }
    function renderExtension(extension: ExtensionSessionView) {
        return (
                    <tr
                        key={`extension-${extension.id}`}
                        className={cn(
                            "border-t border-border",
                            busyId === extension.id && "opacity-60"
                        )}
                    >
                        <td className="w-full max-w-0 px-3 py-2">
                            <div className="flex items-center gap-3">
                                <BrowserMark browser={extension.browser} />
                                <div className="min-w-0">
                                    <p className="flex flex-wrap items-center gap-1.5">
                                        <span className="min-w-0 truncate font-medium">
                                            {extension.browser}
                                        </span>
                                        <span className="min-w-0 truncate text-muted-foreground">
                                            {extension.os}
                                        </span>
                                        <Badge variant="neutral">
                                            {t("sessionsTable.extension")}
                                        </Badge>
                                        <MachineBadge machine={machines.get(extension.id)} />
                                        {inUseNow(extension, now) ? <ActiveNowBadge /> : null}
                                        {(extension.pinToAddress ?? extension.pinnedByRule) ? (
                                            <Badge
                                                title={t("sessionsTable.extensionLockedHint")}
                                            >
                                                {t("sessionsTable.addressLocked")}
                                            </Badge>
                                        ) : null}
                                    </p>
                                    <FoldedColumns
                                        where={t.rich("sessionsTable.whereAndWhen", {
                                            where:
                                                extension.ip ??
                                                t("sessionsTable.addressNotRecorded"),
                                            time: timeTag(extension.lastSeenAt)
                                        })}
                                        host={extension.host}
                                        compact={compact}
                                    />
                                </div>
                            </div>
                        </td>
                        {compact ? null : (
                            <>
                                <td className="hidden whitespace-nowrap px-3 py-2 text-xs xl:table-cell">
                                    {t("sessionsTable.extension")}
                                </td>
                                <td className="hidden whitespace-nowrap px-3 py-2 text-xs xl:table-cell">
                                    <ClientCell
                                        mark={<SystemMark os={extension.os} />}
                                        name={extension.os}
                                        version={null}
                                    />
                                </td>
                                <td className="hidden whitespace-nowrap px-3 py-2 text-xs lg:table-cell">
                                    <DeviceAddress
                                        address={{ ip: extension.ip, publicIp: null }}
                                    />
                                </td>
                                <td className="hidden max-w-[12rem] px-3 py-2 text-xs 2xl:table-cell">
                                    <HostName host={extension.host} />
                                </td>
                                <td className="hidden whitespace-nowrap px-3 py-2 text-xs text-muted-foreground lg:table-cell">
                                    <LastActive iso={extension.lastSeenAt} />
                                </td>
                            </>
                        )}
                        <td className="px-3 py-2">
                            <div className="flex flex-wrap justify-end gap-1">
                                {activityHref ? (
                                    <ActivityLink
                                        href={activityHref(extension)}
                                        device={t("sessionsTable.extensionNamed", {
                                            browser: extension.browser
                                        })}
                                    />
                                ) : null}
                                {onPinExtension ? (
                                    <PinButton
                                        label={t("sessionsTable.extensionNamed", {
                                            browser: extension.browser
                                        })}
                                        pinToAddress={extension.pinToAddress}
                                        pinnedByRule={extension.pinnedByRule}
                                        busy={busyId !== null}
                                        onPin={(pinned) => onPinExtension(extension, pinned)}
                                    />
                                ) : null}
                                {onDisconnect ? (
                                    <Button
                                        variant="ghost"
                                        size="icon"
                                        title={t("sessionsTable.disconnect")}
                                        aria-label={t("sessionsTable.disconnectNamed", {
                                            browser: extension.browser
                                        })}
                                        disabled={busyId !== null}
                                        onClick={() => onDisconnect(extension)}
                                    >
                                        <LogOut className="size-4" />
                                    </Button>
                                ) : null}
                            </div>
                        </td>
                    </tr>
        );
    }
    function renderSession(session: SessionView) {
        return (
                            <tr
                                key={session.id}
                                className={cn(
                                    "border-t border-border",
                                    busyId === session.id && "opacity-60"
                                )}
                            >
                                <td className="w-full max-w-0 px-3 py-2">
                                    <div className="flex items-center gap-3">
                                        {/* The browser's own mark rather than a
                                            generic screen: on a list of six rows it
                                            is what the eye lands on first. */}
                                        <BrowserMark browser={session.browser} />
                                        <div className="min-w-0">
                                            <p className="flex flex-wrap items-center gap-1.5">
                                                {/* min-w-0: a truncating flex item still refuses to
                                                    shrink past its text without it, which is what
                                                    widens the row on a phone. */}
                                                <span
                                                    data-row-name=""
                                                    className="min-w-0 truncate font-medium"
                                                    title={session.name}
                                                >
                                                    {session.name}
                                                </span>
                                                {/* "Brave on Windows" is the App and System
                                                    columns again; said here only where the
                                                    layout drops them. */}
                                                <span
                                                    className={cn(
                                                        "min-w-0 truncate text-muted-foreground",
                                                        !compact && "xl:hidden"
                                                    )}
                                                >
                                                    {session.device}
                                                </span>
                                                {session.current ? (
                                                    <Badge variant="primary">
                                                        {t("sessionsTable.thisDevice")}
                                                    </Badge>
                                                ) : null}
                                                <MachineBadge
                                                    machine={machines.get(session.id)}
                                                    current={session.current}
                                                />
                                                {inUseNow(session, now) ? <ActiveNowBadge /> : null}
                                                {session.locked ? (
                                                    <Badge>{t("sessionsTable.locked")}</Badge>
                                                ) : null}
                                                {/* How it got in, beside what it is: the two questions a
                                                    person scanning this list is asking at once. */}
                                                <Badge
                                                    className="max-w-full"
                                                    title={signInText(t, session.signIn)}
                                                >
                                                    <span className="min-w-0 truncate">
                                                        {signInText(t, session.signIn)}
                                                    </span>
                                                </Badge>
                                                {/* Only where it is actually on. A
                                                    badge on every row saying a session
                                                    is not pinned is a column of "no". */}
                                                {(session.pinToAddress ?? session.pinnedByRule) ? (
                                                    <Badge
                                                        title={t("sessionsTable.sessionLockedHint")}
                                                    >
                                                        {t("sessionsTable.addressLocked")}
                                                    </Badge>
                                                ) : null}
                                            </p>
                                            {/* The columns the narrow layouts drop, folded back in. */}
                                            <FoldedColumns
                                                where={sessionOrigin(
                                                    session,
                                                    t("sessionsTable.unknownLocation"),
                                                    t("deviceAddress.via")
                                                )}
                                                host={session.host}
                                                compact={compact}
                                            />
                                            {compact ? (
                                                <p className="truncate text-xs text-muted-foreground">
                                                    {t.rich("sessionsTable.lastActiveAt", {
                                                        time: timeTag(session.lastSeenAt)
                                                    })}
                                                </p>
                                            ) : null}
                                            {/* Whether this reader may open a session's
                                                history is already settled by activityHref;
                                                the authorizer's link answers to the same. */}
                                            <AuthorizedBy
                                                session={session}
                                                ownHistory={activityHref !== undefined}
                                            />
                                        </div>
                                    </div>
                                </td>
                                {compact ? null : (
                                    <>
                                        <td className="hidden whitespace-nowrap px-3 py-2 text-xs xl:table-cell">
                                            <ClientCell
                                                mark={<BrowserMark browser={session.browser} />}
                                                name={session.browser}
                                                version={session.browserVersion}
                                            />
                                        </td>
                                        <td className="hidden whitespace-nowrap px-3 py-2 text-xs xl:table-cell">
                                            <ClientCell
                                                mark={<SystemMark os={session.os} />}
                                                name={session.os}
                                                version={session.osVersion}
                                            />
                                        </td>
                                        <td className="hidden whitespace-nowrap px-3 py-2 text-xs lg:table-cell">
                                            <DeviceAddress address={session} />
                                        </td>
                                        <td className="hidden max-w-[12rem] px-3 py-2 text-xs 2xl:table-cell">
                                            <HostName host={session.host} />
                                        </td>
                                        <td className="hidden whitespace-nowrap px-3 py-2 text-xs text-muted-foreground lg:table-cell">
                                            <LastActive iso={session.lastSeenAt} />
                                        </td>
                                    </>
                                )}
                                <td className="px-3 py-2">
                                    <div className="flex flex-wrap justify-end gap-1">
                                        {activityHref ? (
                                            <ActivityLink
                                                href={activityHref(session)}
                                                device={session.device}
                                            />
                                        ) : null}
                                        {onPin ? (
                                            <PinButton
                                                label={session.device}
                                                pinToAddress={session.pinToAddress}
                                                pinnedByRule={session.pinnedByRule}
                                                busy={busyId !== null}
                                                onPin={(pinned) => onPin(session, pinned)}
                                            />
                                        ) : null}
                                        <Button
                                            variant="ghost"
                                            size="icon"
                                            title={t("sessionsTable.signOut")}
                                            aria-label={t("sessionsTable.signOutNamed", {
                                                device: session.device
                                            })}
                                            disabled={busyId !== null}
                                            onClick={() => onRevoke(session)}
                                        >
                                            <LogOut className="size-4" />
                                        </Button>
                                    </div>
                                </td>
                            </tr>
        );
    }
    return (
        <div className="overflow-x-auto rounded-lg border border-border">
            <table className="w-full text-sm">
                <thead className="bg-surface/60 text-start text-xs text-muted-foreground">
                    {/* Nothing arrives at md: the navigation rail appears there, so the
                        content area is narrower than it was a breakpoint earlier and a
                        column added then only scrolls the table sideways. */}
                    <tr>
                        {/* w-full max-w-0: without the cap, the folded origin line is
                            nowrap text and sets a floor under the column that no
                            amount of truncating gets below, so the table spills
                            sideways. Capped, the column takes what is left instead. */}
                        <th className="w-full max-w-0 px-3 py-2 font-medium">
                            {t("sessionsTable.device")}
                        </th>
                        {compact ? null : (
                            <>
                                {/* The two halves of what the device claims to be,
                                    each its own column so a list can be scanned down
                                    one of them. They arrive at xl, after the address:
                                    until then the name line already says "Brave on
                                    Windows", and two more columns at lg leave the
                                    Device column too narrow for its name and badges. */}
                                <th className="hidden px-3 py-2 font-medium xl:table-cell">
                                    {t("sessionsTable.app")}
                                </th>
                                <th className="hidden px-3 py-2 font-medium xl:table-cell">
                                    {t("sessionsTable.system")}
                                </th>
                                <th className="hidden px-3 py-2 font-medium lg:table-cell">
                                    {t("sessionsTable.address")}
                                </th>
                                <th className="hidden px-3 py-2 font-medium 2xl:table-cell">
                                    {t("sessionsTable.domain")}
                                </th>
                                <th className="hidden px-3 py-2 font-medium lg:table-cell">
                                    {t("sessionsTable.lastActive")}
                                </th>
                            </>
                        )}
                        <th className="px-3 py-2" />
                    </tr>
                </thead>
                <tbody>
                    {sessions.length === 0 &&
                    extensions.length === 0 &&
                    clients.length === 0 &&
                    deviceSessions.length === 0 ? (
                        <tr>
                            <td
                                colSpan={compact ? 2 : 7}
                                className="px-3 py-8 text-center text-muted-foreground"
                            >
                                {emptyLabel}
                            </td>
                        </tr>
                    ) : (
                        <>
                            {groups.map((group) => {
                                const open = !collapsed.has(group.key);
                                const members = new Set(group.memberIds);
                                return (
                                    <Fragment key={`group-${group.key}`}>
                                        <DeviceGroupRow
                                            group={group}
                                            open={open}
                                            compact={compact}
                                            busy={busyId !== null}
                                            onToggle={() => toggle(group.key)}
                                            onSignOut={onSignOutGroup}
                                            onBlock={onBlockGroup}
                                        />
                                        {open
                                            ? sessionRows
                                                  .filter((session) => members.has(session.id))
                                                  .map(renderSession)
                                            : null}
                                        {open ? (
                                            <DeviceSessionRows
                                                sessions={deviceSessions.filter((device) =>
                                                    members.has(device.id)
                                                )}
                                                machines={machines}
                                                busyId={busyId}
                                                compact={compact}
                                                activityHref={activityHref}
                                                onSignOut={onSignOutDevice}
                                                onPin={onPinDevice}
                                            />
                                        ) : null}
                                        {open
                                            ? extensionRows
                                                  .filter((extension) => members.has(extension.id))
                                                  .map(renderExtension)
                                            : null}
                                    </Fragment>
                                );
                            })}
                            {groups.length > 0 && looseCount > 0 ? (
                                <tr className="border-t border-border bg-surface/40" data-testid="other-sessions">
                                    <td className="w-full max-w-0 px-3 py-2">
                                        <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                                            <span className="min-w-0 truncate font-semibold">
                                                {t("sessionsTable.otherSessions")}
                                            </span>
                                            <Badge variant="neutral">
                                                {t("sessionsTable.deviceGroup.count", { count: looseCount })}
                                            </Badge>
                                        </span>
                                    </td>
                                    {compact ? null : <GroupRowCells />}
                                    <td />
                                </tr>
                            ) : null}
                            {sessionRows
                                .filter((session) => !grouped.has(session.id))
                                .map(renderSession)}
                        </>
                    )}
                    {/* The extensions, between the browsers and the apps: each is
                        a connection Polaris made and watches, so it carries the same
                        columns a session does and the same way of ending it. */}
                    {extensionRows
                        .filter((extension) => !grouped.has(extension.id))
                        .map(renderExtension)}
                    <DeviceSessionRows
                        sessions={deviceSessions.filter((device) => !grouped.has(device.id))}
                        machines={machines}
                        busyId={busyId}
                        compact={compact}
                        activityHref={activityHref}
                        onSignOut={onSignOutDevice}
                        onPin={onPinDevice}
                    />
                    {/* The apps, under the browsers and in the same columns. What
                        a client reports is a name and a type, so the device column
                        is read back out of that name - which is how a row says
                        Brave rather than the build target the extension was
                        compiled for. */}
                    {clients.map((client) => {
                        const device = readClientDevice(client.name);
                        const kind = clientKindText(t, client.kind);
                        // The browser's mark where the name gave one, and what kind
                        // of client it is where it did not. A name that is not a
                        // browser answers `BrowserMark` with the neutral globe, so
                        // the phone, the desktop app and the command line would all
                        // have drawn the same thing - and the mark is what this
                        // column is scanned by.
                        const glyph = device.known ? (
                            <BrowserMark browser={device.browser} />
                        ) : (
                            <ClientKindMark kind={client.kind} />
                        );
                        return (
                            <tr key={`client-${client.id}`} className="border-t border-border">
                                <td className="w-full max-w-0 px-3 py-2">
                                    <div className="flex items-center gap-3">
                                        {glyph}
                                        <div className="min-w-0">
                                            <p className="flex flex-wrap items-center gap-1.5">
                                                <span className="min-w-0 truncate font-medium">
                                                    {device.browser}
                                                </span>
                                                {device.os ? (
                                                    <span
                                                        className={cn(
                                                            "min-w-0 truncate text-muted-foreground",
                                                            !compact && "xl:hidden"
                                                        )}
                                                    >
                                                        {device.os}
                                                    </span>
                                                ) : null}
                                                <Badge
                                                    variant="neutral"
                                                    className={cn("max-w-full", !compact && "xl:hidden")}
                                                    title={kind}
                                                >
                                                    <span className="min-w-0 truncate">{kind}</span>
                                                </Badge>
                                            </p>
                                            {/* The columns the narrow layouts drop,
                                                folded back in, exactly as the rows
                                                above fold theirs. */}
                                            <p
                                                className={cn(
                                                    "truncate text-xs text-muted-foreground",
                                                    !compact && "lg:hidden"
                                                )}
                                            >
                                                {t.rich("sessionsTable.whereAndWhen", {
                                                    where: client.label,
                                                    time: timeTag(client.lastSeenAt)
                                                })}
                                            </p>
                                        </div>
                                    </div>
                                </td>
                                {compact ? null : (
                                    <>
                                        <td className="hidden whitespace-nowrap px-3 py-2 text-xs xl:table-cell">
                                            {kind}
                                        </td>
                                        <td className="hidden whitespace-nowrap px-3 py-2 text-xs xl:table-cell">
                                            {device.os ? (
                                                <ClientCell
                                                    mark={<SystemMark os={device.os} />}
                                                    name={device.os}
                                                    version={null}
                                                />
                                            ) : (
                                                <span className="text-muted-foreground">
                                                    {t("sessionsTable.notRecorded")}
                                                </span>
                                            )}
                                        </td>
                                        {/* Nothing observes a client, so there is no
                                            address and no name it arrived on. Said
                                            rather than left blank: an empty cell
                                            reads as a value that went missing. */}
                                        <td className="hidden whitespace-nowrap px-3 py-2 text-xs text-muted-foreground lg:table-cell">
                                            {t("sessionsTable.notRecorded")}
                                        </td>
                                        <td className="hidden max-w-[12rem] px-3 py-2 text-xs text-muted-foreground 2xl:table-cell">
                                            <span className="block truncate">
                                                {t("sessionsTable.notRecorded")}
                                            </span>
                                        </td>
                                        <td className="hidden whitespace-nowrap px-3 py-2 text-xs text-muted-foreground lg:table-cell">
                                            <LastActive iso={client.lastSeenAt} />
                                        </td>
                                    </>
                                )}
                                <td className="px-3 py-2">
                                    <div className="flex flex-wrap justify-end gap-1">
                                        {/* Disconnecting is not signing out, so it
                                            is not a one-press twin of the button on
                                            the rows above. It leads to the screen
                                            where that act is explained. */}
                                        <Button variant="ghost" size="icon" asChild>
                                            <Link
                                                href="/vault/clients"
                                                title={t("sessionsTable.manageApps")}
                                                aria-label={t("sessionsTable.manageNamed", {
                                                    name: device.browser
                                                })}
                                            >
                                                <PanelRightOpen className="size-4" />
                                            </Link>
                                        </Button>
                                    </div>
                                </td>
                            </tr>
                        );
                    })}
                </tbody>
            </table>
        </div>
    );
}

/**
 * The computer a row runs on (`lib/device-sessions/machines`): its name where a
 * terminal or a Stream Deck on it reported one, "This computer" where it is the
 * one the reader is using. Nothing for the reader's own session unless there is
 * a name to add - it already says "This device".
 */
export function MachineBadge({
    machine,
    current = false,
    named
}: {
    machine: Machine | undefined;
    current?: boolean;
    /** The row's own name, so a terminal called DRAGON is not labeled DRAGON again. */
    named?: string;
}) {
    const t = useTranslations("components");
    if (!machine || (current && !machine.name)) return null;
    if (!machine.here && machine.name === named) return null;
    // A machine only the address points at - its group says otherwise - is
    // worded as the reading it is, so the badge never contradicts the group.
    const words = machine.reading
        ? machine.name
            ? t("sessionsTable.sameNetworkAs", { name: machine.name })
            : t("sessionsTable.sameNetworkAsHere")
        : (machine.name ?? t("sessionsTable.thisComputer"));
    return (
        <Badge
            variant={machine.here && !machine.reading ? "primary" : "neutral"}
            title={machine.reading ? t("sessionsTable.sameNetworkHint") : t("sessionsTable.machineHint")}
            className="min-w-0 max-w-[min(14rem,100%)]"
        >
            <Monitor aria-hidden className="size-3 shrink-0" />
            <span className="min-w-0 truncate">{words}</span>
        </Badge>
    );
}

/** The way to a session's history in the activity log, the same on every kind
 *  of row so none of them is missing it. */
export function ActivityLink({ href, device }: { href: string; device: string }) {
    const t = useTranslations("components");
    return (
        <Button variant="ghost" size="icon" asChild>
            <Link
                href={href}
                title={t("sessionsTable.activity")}
                aria-label={t("sessionsTable.activityFrom", { device })}
            >
                <History className="size-4" />
            </Link>
        </Button>
    );
}

/**
 * The address lock on one session: pressed, it locks or unlocks it.
 *
 * Stored as three answers - locked, unlocked, or "follow the account" - but
 * drawn and pressed as the two a person sees: the icon and its color say
 * whether this session is locked right now, and a press turns that over. The
 * row goes back to following the account whenever the answer it wants is the
 * account's own, so the account-wide setting keeps meaning something and no
 * row is left holding an answer nobody can see. The title says which it is.
 *
 * It used to cycle through all three, colored whenever the row had an answer
 * of its own - so unlocking a session left a purple lock on it.
 */
export function PinButton({
    label,
    pinToAddress,
    pinnedByRule,
    busy,
    onPin
}: {
    /** What the row is called, for the button's accessible name. */
    label: string;
    pinToAddress: boolean | null;
    pinnedByRule: boolean;
    busy: boolean;
    onPin: (pinned: boolean | null) => void;
}) {
    const t = useTranslations("components");
    const state = pinToAddress;
    const effective = state ?? pinnedByRule;
    // The opposite of what holds now, as the account's own answer where that
    // is the same - see above.
    const next = effective ? (pinnedByRule ? false : null) : pinnedByRule ? null : true;
    const says =
        state === null
            ? pinnedByRule
                ? t("sessionsTable.pin.followingLocked")
                : t("sessionsTable.pin.followingUnlocked")
            : state
              ? t("sessionsTable.pin.locked")
              : t("sessionsTable.pin.unlocked");
    const then = effective ? t("sessionsTable.pin.leaveUnlocked") : t("sessionsTable.pin.lockIt");

    return (
        <Button
            variant="ghost"
            size="icon"
            disabled={busy}
            title={t("sessionsTable.pin.title", { says, then })}
            aria-label={t("sessionsTable.pin.label", { label, says })}
            onClick={() => onPin(next)}
        >
            {effective ? (
                <Lock className="size-4 text-primary" />
            ) : (
                <LockOpen className="size-4" />
            )}
        </Button>
    );
}
