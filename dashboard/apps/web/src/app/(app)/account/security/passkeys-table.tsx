"use client";

/**
 * The passkeys and security keys on the account, as a table that holds any
 * number of them: searched and cut on the server, read a page at a time and
 * drawn only where it is on screen. The rows, their columns and their two
 * buttons are the ones the card always had.
 */

import type { Page } from "@/lib/pagination/cursor";
import { RelativeTime } from "@/components/relative-time";
import type { PasskeyView } from "@/lib/passkey-directory";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { BrowserMark, SystemMark } from "@/components/client-marks";
import { KeyRound, Trash2, Usb } from "lucide-react";
import { Badge, Button, cn, EmptyState, settingType, Switch, removingRow } from "@polaris/ui";
import {
    PASSKEY_FILTER_ALL,
    PASSKEY_KINDS,
    PASSKEY_STATES,
    PLATFORMS,
    USED_WITHIN,
    type PasskeyFilter
} from "@/lib/account-lists/filters";
import {
    ACTIONS_CELL,
    ACTIONS_ROW,
    PagedTable,
    PagedTableFilter,
    PagedTableToolbar,
    usePagedTable
} from "@/components/paged-list/paged-table";
import type { SettingLock } from "./setting-card";
import { listPasskeysPageAction } from "../list-actions";

/** A row's height before it is measured: a name and the line folded under it. */
const ROW_ESTIMATE = 57;

export function PasskeysTable({
    first,
    lock,
    keepReason,
    relating,
    removing,
    removingId,
    onToggle,
    onRemove
}: {
    first: Page<PasskeyView>;
    lock?: SettingLock;
    /** Why turning one more off is refused, or null when it is not. */
    keepReason: string | null;
    /** Whether this browser signs in on the main host's related hosts too. */
    relating: boolean;
    removing: boolean;
    removingId: string | null;
    onToggle: (passkey: PasskeyView) => void;
    onRemove: (passkey: PasskeyView) => void;
}) {
    const t = useTranslations("accountSecurity");
    const tl = useTranslations("components");
    const table = usePagedTable<PasskeyView, PasskeyFilter>({
        cacheKey: "account-passkeys",
        load: listPasskeysPageAction,
        filter: PASSKEY_FILTER_ALL,
        first
    });
    const cut = <K extends keyof PasskeyFilter>(key: K, value: PasskeyFilter[K]) =>
        table.setFilter({ ...table.filter, [key]: value });

    // Each column waits for the width that actually holds it, and nothing
    // arrives at md: that is where the navigation rail appears, so the content
    // area is narrower there than it was a breakpoint earlier.
    const columns = [
        // w-full max-w-0: the line folded under the name is nowrap text, and
        // uncapped it sets a floor under this column that no truncating gets below.
        { label: t("passkeys.columns.name"), className: "w-full max-w-0" },
        { label: t("passkeys.columns.addedFrom"), className: "hidden lg:table-cell" },
        { label: t("passkeys.columns.address"), className: "hidden 2xl:table-cell" },
        { label: t("passkeys.columns.worksOn"), className: "hidden xl:table-cell" },
        { label: t("passkeys.columns.added"), className: "hidden 2xl:table-cell" },
        { label: t("passkeys.columns.lastUsed"), className: "hidden lg:table-cell" },
        { label: t("passkeys.columns.actions"), className: "sr-only" }
    ];

    return (
        <div className="flex min-w-0 flex-col gap-2">
            <PagedTableToolbar
                query={table.query}
                setQuery={table.setQuery}
                searchLabel={t("passkeys.list.search")}
            >
                <PagedTableFilter
                    label={t("passkeys.list.kind")}
                    value={table.filter.kind}
                    onChange={(value) => cut("kind", value)}
                    options={PASSKEY_KINDS.map((value) => ({
                        value,
                        label: t(`passkeys.list.kinds.${value}`)
                    }))}
                />
                <PagedTableFilter
                    label={t("passkeys.list.state")}
                    value={table.filter.state}
                    onChange={(value) => cut("state", value)}
                    options={PASSKEY_STATES.map((value) => ({
                        value,
                        label: t(`passkeys.list.states.${value}`)
                    }))}
                />
                <PagedTableFilter
                    label={tl("accountLists.used.label")}
                    value={table.filter.used}
                    onChange={(value) => cut("used", value)}
                    options={USED_WITHIN.map((value) => ({
                        value,
                        label: tl(`accountLists.used.${value}`)
                    }))}
                />
                <PagedTableFilter
                    label={tl("accountLists.platform.label")}
                    value={table.filter.platform}
                    onChange={(value) => cut("platform", value)}
                    options={PLATFORMS.map((value) => ({
                        value,
                        label: tl(`accountLists.platform.${value}`)
                    }))}
                />
            </PagedTableToolbar>
            <PagedTable
                state={table}
                columns={columns}
                estimate={ROW_ESTIMATE}
                getKey={(passkey) => passkey.id}
                noMatch={tl("accountLists.noMatch")}
                empty={
                    <EmptyState
                        icon={<KeyRound />}
                        title={t("passkeys.empty")}
                        description={t("passkeys.list.emptyBody")}
                    />
                }
                renderRow={(passkey, row) => (
                    <tr
                        key={passkey.id}
                        {...row}
                        inert={removingId === passkey.id || undefined}
                        className={cn(
                            "border-t border-border",
                            passkey.disabledAt && "bg-surface/40 text-muted-foreground",
                            removingId === passkey.id && removingRow
                        )}
                    >
                        <td className="w-full max-w-0 px-3 py-2">
                            <div className="flex items-center gap-3">
                                {passkey.kind === "securityKey" ? (
                                    <Usb className="size-4 shrink-0 text-muted-foreground" />
                                ) : (
                                    <KeyRound className="size-4 shrink-0 text-muted-foreground" />
                                )}
                                <div className="min-w-0">
                                    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                                        <p className="min-w-0 truncate" title={passkey.name}>
                                            {passkey.name}
                                        </p>
                                        {passkey.kind === "securityKey" ? (
                                            <Badge variant="neutral" className="shrink-0">
                                                {t("passkeys.list.kinds.securityKey")}
                                            </Badge>
                                        ) : null}
                                        {passkey.disabledAt ? (
                                            <Badge variant="neutral" className="shrink-0">
                                                {t("passkeys.toggle.status")}
                                            </Badge>
                                        ) : null}
                                    </div>
                                    {passkey.disabledAt ? (
                                        <p className={cn(settingType.hint, "truncate")}>
                                            {t("passkeys.toggle.since")}{" "}
                                            <RelativeTime iso={passkey.disabledAt} />
                                        </p>
                                    ) : null}
                                    <p className={cn(settingType.hint, "truncate lg:hidden")}>
                                        {t("passkeys.browserOn", {
                                            browser: passkey.browser,
                                            os: passkey.os
                                        })}
                                    </p>
                                </div>
                            </div>
                        </td>
                        <td
                            className={cn(
                                settingType.hint,
                                "hidden whitespace-nowrap px-3 py-2 lg:table-cell"
                            )}
                        >
                            <PasskeyOrigin passkey={passkey} />
                        </td>
                        <td
                            className={cn(
                                settingType.hint,
                                "hidden whitespace-nowrap px-3 py-2 2xl:table-cell"
                            )}
                        >
                            {passkey.ip ? (
                                <span className="font-mono">{passkey.ip}</span>
                            ) : (
                                t("passkeys.notRecorded")
                            )}
                        </td>
                        <td
                            className={cn(
                                settingType.hint,
                                "hidden max-w-[12rem] px-3 py-2 xl:table-cell"
                            )}
                        >
                            {[...passkey.hosts, ...(relating ? passkey.relatedHosts : [])].map(
                                (host) => (
                                    <span
                                        key={host}
                                        className="block truncate font-mono"
                                        title={host}
                                    >
                                        {host}
                                    </span>
                                )
                            )}
                        </td>
                        <td
                            className={cn(
                                settingType.hint,
                                "hidden whitespace-nowrap px-3 py-2 2xl:table-cell"
                            )}
                        >
                            <RelativeTime iso={passkey.addedAt} />
                        </td>
                        <td
                            className={cn(
                                settingType.hint,
                                "hidden whitespace-nowrap px-3 py-2 lg:table-cell"
                            )}
                        >
                            {passkey.lastUsedAt ? (
                                <RelativeTime iso={passkey.lastUsedAt} />
                            ) : (
                                t("passkeys.neverUsed")
                            )}
                        </td>
                        <td className={ACTIONS_CELL}>
                            <div className={ACTIONS_ROW}>
                                <span
                                    className="inline-flex"
                                    title={
                                        lock?.reason ??
                                        (passkey.disabledAt
                                            ? t("passkeys.toggle.enable")
                                            : (keepReason ?? t("passkeys.toggle.disable")))
                                    }
                                >
                                    <Switch
                                        checked={!passkey.disabledAt}
                                        aria-label={
                                            passkey.disabledAt
                                                ? t("passkeys.toggle.enableNamed", {
                                                      name: passkey.name
                                                  })
                                                : t("passkeys.toggle.disableNamed", {
                                                      name: passkey.name
                                                  })
                                        }
                                        disabled={
                                            Boolean(lock) ||
                                            (!passkey.disabledAt && keepReason !== null)
                                        }
                                        onChange={() => onToggle(passkey)}
                                    />
                                </span>
                                <Button
                                    variant="ghost"
                                    size="icon"
                                    aria-label={t("passkeys.removeNamed", { name: passkey.name })}
                                    title={t("passkeys.remove")}
                                    disabled={removing || Boolean(lock)}
                                    onClick={() => onRemove(passkey)}
                                >
                                    <Trash2 className="size-4" />
                                </Button>
                            </div>
                        </td>
                    </tr>
                )}
            />
        </div>
    );
}

/**
 * Where a passkey came from, with the browser and system marks the sessions table
 * draws. A row whose origin was filled in on a later sign-in says so, rather than
 * passing that sign-in off as where the passkey was added.
 */
function PasskeyOrigin({ passkey }: { passkey: PasskeyView }) {
    const t = useTranslations("accountSecurity");
    if (passkey.browser === "Unknown browser" && passkey.os === "Unknown OS") {
        return <span>{t("passkeys.originUnknown")}</span>;
    }
    return (
        <span className="flex min-w-0 flex-col gap-0.5">
            <span className="flex items-center gap-2">
                <span className="flex min-w-0 items-center gap-1.5">
                    <BrowserMark browser={passkey.browser} />
                    <span className="truncate" title={passkey.browser}>
                        {passkey.browser}
                    </span>
                </span>
                <span className="flex min-w-0 items-center gap-1.5">
                    <SystemMark os={passkey.os} />
                    <span className="truncate" title={passkey.os}>
                        {passkey.os}
                    </span>
                </span>
            </span>
            {passkey.originSeenAt ? (
                <span className={settingType.hint} title={t("passkeys.firstSeenHint")}>
                    {t("passkeys.firstSeen")} <RelativeTime iso={passkey.originSeenAt} />
                </span>
            ) : null}
        </span>
    );
}
