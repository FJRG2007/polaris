"use client";

/**
 * The devices this account blocked from the sessions list, each with its
 * Unblock. Shown only when there is one: an empty card saying nothing is
 * blocked answers a question nobody arrived with.
 *
 * Searched and cut on the server and read a page at a time, so a long list of
 * refused devices stays one table rather than a page nobody can scroll.
 */

import { useState } from "react";
import { Ban } from "lucide-react";
import { useRouter } from "next/navigation";
import { unblockDeviceAction } from "./actions";
import { Button, Card, CardBody, cn, settingType } from "@polaris/ui";
import { SystemMark } from "@/components/client-marks";
import { useConfirm } from "@/components/confirm-dialog";
import { RelativeTime } from "@/components/relative-time";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { BlockedDeviceView } from "@/lib/device-sessions/device-block";
import type { Page } from "@/lib/pagination/cursor";
import {
    BLOCKED_DEVICE_FILTER_ALL,
    PLATFORMS,
    type BlockedDeviceFilter
} from "@/lib/account-lists/filters";
import {
    ACTIONS_CELL,
    ACTIONS_ROW,
    CELL,
    PagedTable,
    PagedTableFilter,
    PagedTableToolbar,
    usePagedTable
} from "@/components/paged-list/paged-table";
import { listBlockedDevicesPageAction } from "../list-actions";

/** A row's height before it is measured: a name and the line under it. */
const ROW_ESTIMATE = 53;

export function BlockedDevicesCard({ first }: { first: Page<BlockedDeviceView> }) {
    const t = useTranslations("accountSecurity");
    const tl = useTranslations("components");
    const table = usePagedTable<BlockedDeviceView, BlockedDeviceFilter>({
        cacheKey: "account-blocked-devices",
        load: listBlockedDevicesPageAction,
        filter: BLOCKED_DEVICE_FILTER_ALL,
        first
    });
    const router = useRouter();
    const [confirm, confirmElement] = useConfirm();
    const [busyId, setBusyId] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);

    async function unblock(device: BlockedDeviceView) {
        const ok = await confirm({
            title: t("sessions.blocked.unblockTitle", { device: device.label }),
            description: t("sessions.blocked.unblockDescription", { device: device.label }),
            confirmLabel: t("sessions.blocked.unblockConfirm")
        });
        if (!ok) return;
        setBusyId(device.id);
        setError(null);
        const result = await unblockDeviceAction(device.id);
        setBusyId(null);
        if (result.error) setError(result.error);
        else router.refresh();
    }

    return (
        <Card>
            <CardBody className="flex flex-col gap-3">
                <div>
                    <h2 className="text-sm font-medium">{t("sessions.blocked.title")}</h2>
                    <p className={settingType.hint}>{t("sessions.blocked.hint")}</p>
                </div>
                {error ? <p className={settingType.error}>{error}</p> : null}
                <PagedTableToolbar
                    query={table.query}
                    setQuery={table.setQuery}
                    searchLabel={t("sessions.blocked.search")}
                >
                    <PagedTableFilter
                        label={tl("accountLists.platform.label")}
                        value={table.filter.platform}
                        onChange={(platform) => table.setFilter({ platform })}
                        options={PLATFORMS.map((value) => ({
                            value,
                            label: tl(`accountLists.platform.${value}`)
                        }))}
                    />
                </PagedTableToolbar>
                <PagedTable
                    state={table}
                    columns={[
                        {
                            label: t("sessions.blocked.columns.device"),
                            className: "w-full max-w-0"
                        },
                        { label: t("sessions.blocked.columns.actions"), className: "sr-only" }
                    ]}
                    estimate={ROW_ESTIMATE}
                    getKey={(device) => device.id}
                    noMatch={tl("accountLists.noMatch")}
                    empty={<p className={settingType.hint}>{tl("accountLists.noMatch")}</p>}
                    renderRow={(device, row) => (
                        <tr key={device.id} {...row} className="border-t border-border">
                            <td className={cn(CELL, "w-full max-w-0")}>
                                <div className="flex min-w-0 items-center gap-3">
                                    {device.os ? (
                                        <SystemMark os={device.os} />
                                    ) : (
                                        <Ban
                                            aria-hidden
                                            className="size-4 shrink-0 text-muted-foreground"
                                        />
                                    )}
                                    <div className="min-w-0">
                                        <p
                                            className={cn(settingType.body, "truncate font-medium")}
                                            title={device.label}
                                        >
                                            {device.label}
                                        </p>
                                        <p className={cn(settingType.hint, "truncate")}>
                                            {device.os ? `${device.os} - ` : null}
                                            {t.rich("sessions.blocked.blockedAt", {
                                                time: () => (
                                                    <RelativeTime
                                                        key="time"
                                                        iso={device.createdAt}
                                                    />
                                                )
                                            })}
                                        </p>
                                    </div>
                                </div>
                            </td>
                            <td className={ACTIONS_CELL}>
                                <div className={ACTIONS_ROW}>
                                    <Button
                                        variant="outline"
                                        size="sm"
                                        aria-label={t("sessions.blocked.unblockNamed", {
                                            device: device.label
                                        })}
                                        disabled={busyId !== null}
                                        onClick={() => void unblock(device)}
                                    >
                                        {t("sessions.blocked.unblock")}
                                    </Button>
                                </div>
                            </td>
                        </tr>
                    )}
                />
                {confirmElement}
            </CardBody>
        </Card>
    );
}
