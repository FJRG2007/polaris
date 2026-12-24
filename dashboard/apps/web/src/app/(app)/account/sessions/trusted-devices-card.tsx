"use client";

/**
 * The browsers your account has stopped asking for a code.
 *
 * Ticking "remember this device" at the challenge buys that browser a run of
 * signing in on the password alone - as long as the account's security profile
 * keeps, none while it always asks for the second step - and until now the
 * account could only be told how many such passes existed and offered to end
 * every one of them. That is the wrong control for the case it exists for: the
 * phone that was left in a taxi is one device, and ending its pass should not
 * mean answering a code on the laptop for the next month.
 *
 * So each pass is a row that can be ended on its own. The device labels come
 * from the user-agent the browser sent, exactly as in the session table above -
 * a hint, never a fact - which is why the address, the domain and the dates are
 * shown beside them: those are what somebody can actually recognize a device by.
 *
 * A pass granted before Polaris recorded any of that still appears, unnamed. A
 * device nobody can put a name to is the first one worth ending, not the one to
 * leave off the list.
 *
 * Opening a row is the other half of it. Ending a pass is not the only thing
 * somebody wants to do about a device they have recognized, and what else it can
 * reach - what it has signed in, what it holds a passkey for - is not something
 * a row has room for. The name opens that; the row keeps the one-click way to
 * end the pass, since that is the case this list exists for.
 *
 * Searched and cut on the server and read a page at a time, so the list stays
 * one table however many browsers were remembered.
 */

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { NamespaceTranslator } from "@/lib/i18n/types";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { DeviceDialog } from "./device-dialog";
import { useConfirm } from "@/components/confirm-dialog";
import { RelativeTime } from "@/components/relative-time";
import { Badge, Button, Card, CardBody, cn, EmptyState, settingType } from "@polaris/ui";
import type { Page } from "@/lib/pagination/cursor";
import {
    PASS_EXPIRY,
    PLATFORMS,
    SEEN_WITHIN,
    TRUSTED_DEVICE_FILTER_ALL,
    WHICH_DEVICE,
    type TrustedDeviceFilter
} from "@/lib/account-lists/filters";
import {
    ACTIONS_CELL,
    ACTIONS_ROW,
    PagedTable,
    PagedTableFilter,
    PagedTableToolbar,
    usePagedTable
} from "@/components/paged-list/paged-table";
import { listTrustedDevicesPageAction } from "../list-actions";

/** A row's height before it is measured: a name and the line folded under it. */
const ROW_ESTIMATE = 53;
import type { TrustedDeviceRow } from "@/lib/session-directory";
import { addressLine, DeviceAddress } from "@/components/device-address";
import { forgetTrustedDeviceAction, forgetTrustedDevicesAction } from "./actions";
import { PanelRightOpen, ShieldOff, ShieldQuestion, Smartphone } from "lucide-react";

/** Where a pass was granted, as one line, for the layouts too narrow to hold the
 *  columns. */
function origin(
    device: TrustedDeviceRow,
    t: NamespaceTranslator<"accountSecurity">,
    via: string
): string {
    return (
        [addressLine(device, via), device.host].filter(Boolean).join(" - ") ||
        t("passkeys.notRecorded")
    );
}

export function TrustedDevicesCard({
    first,
    total
}: {
    /** The first page, rendered with the screen. */
    first: Page<TrustedDeviceRow>;
    /** How many passes the account holds, for "forget all". */
    total: number;
}) {
    const router = useRouter();
    const t = useTranslations("accountSecurity");
    const tc = useTranslations("components");
    const table = usePagedTable<TrustedDeviceRow, TrustedDeviceFilter>({
        cacheKey: "account-trusted-devices",
        load: listTrustedDevicesPageAction,
        filter: TRUSTED_DEVICE_FILTER_ALL,
        first
    });
    const cut = <K extends keyof TrustedDeviceFilter>(key: K, value: TrustedDeviceFilter[K]) =>
        table.setFilter({ ...table.filter, [key]: value });
    const [confirm, confirmElement] = useConfirm();
    const [busyId, setBusyId] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [opened, setOpened] = useState<TrustedDeviceRow | null>(null);

    async function forget(device: TrustedDeviceRow) {
        const ok = await confirm({
            title: t("sessions.trusted.forgetTitle"),
            description: t("sessions.trusted.forgetDescription", { device: device.device }),
            confirmLabel: t("sessions.trusted.forgetConfirm"),
            danger: true
        });
        if (!ok) return;
        setBusyId(device.id);
        setError(null);
        const result = await forgetTrustedDeviceAction(device.id);
        setBusyId(null);
        if (result.error) setError(result.error);
        else router.refresh();
    }

    async function forgetAll() {
        const ok = await confirm({
            title: t("sessions.trusted.forgetAllTitle"),
            description: t("sessions.trusted.forgetAllDescription", { count: total }),
            confirmLabel: t("sessions.trusted.forgetAll"),
            danger: true
        });
        if (!ok) return;
        setBusyId("all");
        setError(null);
        await forgetTrustedDevicesAction();
        setBusyId(null);
        router.refresh();
    }

    return (
        <Card>
            <CardBody className="flex flex-col gap-3">
                <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                        <h2 className="text-sm font-medium">{t("sessions.trusted.title")}</h2>
                        <p className={settingType.hint}>{t("sessions.trusted.description")}</p>
                    </div>
                    {total > 1 ? (
                        <Button
                            variant="outline"
                            size="sm"
                            disabled={busyId !== null}
                            onClick={() => void forgetAll()}
                        >
                            <ShieldOff className="size-4" />
                            {t("sessions.trusted.forgetAll")}
                        </Button>
                    ) : null}
                </div>

                {error ? <p className={settingType.error}>{error}</p> : null}

                <PagedTableToolbar
                    query={table.query}
                    setQuery={table.setQuery}
                    searchLabel={t("sessions.trusted.list.search")}
                >
                    <PagedTableFilter
                        label={t("sessions.trusted.list.which")}
                        value={table.filter.which}
                        onChange={(value) => cut("which", value)}
                        options={WHICH_DEVICE.map((value) => ({
                            value,
                            label: t(`sessions.trusted.list.whichOptions.${value}`)
                        }))}
                    />
                    <PagedTableFilter
                        label={tc("accountLists.seen.label")}
                        value={table.filter.seen}
                        onChange={(value) => cut("seen", value)}
                        options={SEEN_WITHIN.map((value) => ({
                            value,
                            label: tc(`accountLists.seen.${value}`)
                        }))}
                    />
                    <PagedTableFilter
                        label={tc("accountLists.platform.label")}
                        value={table.filter.platform}
                        onChange={(value) => cut("platform", value)}
                        options={PLATFORMS.map((value) => ({
                            value,
                            label: tc(`accountLists.platform.${value}`)
                        }))}
                    />
                    <PagedTableFilter
                        label={t("sessions.trusted.list.expiry")}
                        value={table.filter.expiry}
                        onChange={(value) => cut("expiry", value)}
                        options={PASS_EXPIRY.map((value) => ({
                            value,
                            label: t(`sessions.trusted.list.expiryOptions.${value}`)
                        }))}
                    />
                </PagedTableToolbar>

                {/* Each column waits for the width that holds it, and nothing arrives at
                    md: that is where the navigation rail appears, so the content area is
                    narrower there than a breakpoint earlier. The first column is capped
                    (w-full max-w-0) because the folded origin line under the name is
                    nowrap and would otherwise set a floor under it. */}
                <PagedTable
                    state={table}
                    columns={[
                        {
                            label: t("sessions.trusted.columns.device"),
                            className: "w-full max-w-0"
                        },
                        {
                            label: t("sessions.trusted.columns.address"),
                            className: "hidden lg:table-cell"
                        },
                        {
                            label: t("sessions.trusted.columns.domain"),
                            className: "hidden xl:table-cell"
                        },
                        {
                            label: t("sessions.trusted.columns.remembered"),
                            className: "hidden 2xl:table-cell"
                        },
                        {
                            label: t("sessions.trusted.columns.until"),
                            className: "hidden 2xl:table-cell"
                        },
                        { label: t("sessions.trusted.columns.actions"), className: "sr-only" }
                    ]}
                    estimate={ROW_ESTIMATE}
                    getKey={(device) => device.id}
                    noMatch={tc("accountLists.noMatch")}
                    empty={<EmptyState bare title={t("sessions.trusted.empty")} />}
                    renderRow={(device, row) => {
                        const named = device.rememberedAt !== null;
                        return (
                            <tr
                                key={device.id}
                                {...row}
                                className={cn(
                                    "border-t border-border",
                                    busyId === device.id && "opacity-60"
                                )}
                            >
                                <td className="w-full max-w-0 px-3 py-2">
                                    <div className="flex items-center gap-3">
                                        {named ? (
                                            <Smartphone className="size-4 shrink-0 text-muted-foreground" />
                                        ) : (
                                            <ShieldQuestion className="size-4 shrink-0 text-muted-foreground" />
                                        )}
                                        <div className="min-w-0">
                                            <p className="flex flex-wrap items-center gap-1.5">
                                                <button
                                                    type="button"
                                                    className="min-w-0 truncate text-start hover:underline"
                                                    onClick={() => setOpened(device)}
                                                >
                                                    {named
                                                        ? device.device
                                                        : t("sessions.trusted.rememberedEarlier")}
                                                </button>
                                                {device.current ? (
                                                    <Badge variant="primary">
                                                        {t("sessions.trusted.thisDevice")}
                                                    </Badge>
                                                ) : null}
                                            </p>
                                            <p
                                                className={cn(
                                                    settingType.hint,
                                                    "truncate lg:hidden"
                                                )}
                                            >
                                                {origin(device, t, tc("deviceAddress.via"))}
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
                                    <DeviceAddress address={device} />
                                </td>
                                <td
                                    className={cn(
                                        settingType.hint,
                                        "hidden max-w-[12rem] px-3 py-2 xl:table-cell"
                                    )}
                                >
                                    <span className="block truncate">
                                        {device.host ?? t("passkeys.notRecorded")}
                                    </span>
                                </td>
                                <td
                                    className={cn(
                                        settingType.hint,
                                        "hidden whitespace-nowrap px-3 py-2 2xl:table-cell"
                                    )}
                                >
                                    {device.rememberedAt ? (
                                        <RelativeTime iso={device.rememberedAt} />
                                    ) : (
                                        t("passkeys.notRecorded")
                                    )}
                                </td>
                                <td
                                    className={cn(
                                        settingType.hint,
                                        "hidden whitespace-nowrap px-3 py-2 2xl:table-cell"
                                    )}
                                >
                                    <RelativeTime iso={device.expiresAt} tense="future" />
                                </td>
                                <td className={ACTIONS_CELL}>
                                    <div className={ACTIONS_ROW}>
                                        <Button
                                            variant="ghost"
                                            size="icon"
                                            title={t("sessions.trusted.openTitle")}
                                            aria-label={
                                                named
                                                    ? t("sessions.trusted.openNamed", {
                                                          device: device.device
                                                      })
                                                    : t("sessions.trusted.openThis")
                                            }
                                            onClick={() => setOpened(device)}
                                        >
                                            <PanelRightOpen className="size-4" />
                                        </Button>
                                        <Button
                                            variant="ghost"
                                            size="icon"
                                            title={t("sessions.trusted.forgetButton")}
                                            aria-label={
                                                named
                                                    ? t("sessions.trusted.stopNamed", {
                                                          device: device.device
                                                      })
                                                    : t("sessions.trusted.stopThis")
                                            }
                                            disabled={busyId !== null}
                                            onClick={() => void forget(device)}
                                        >
                                            <ShieldOff className="size-4" />
                                        </Button>
                                    </div>
                                </td>
                            </tr>
                        );
                    }}
                />
            </CardBody>

            <DeviceDialog
                device={opened}
                onOpenChange={(open) => {
                    if (!open) setOpened(null);
                }}
                onChanged={() => router.refresh()}
            />

            {confirmElement}
        </Card>
    );
}
