"use client";

/**
 * Account > Sessions, one physical device at a time: everything signed in on it
 * in the table the page has always used for its rows (so every press - sign
 * out, address lock, activity, sign out or block the device - is the same
 * one), what its native apps reported about the computer, how its rows were
 * proven to share it, and every address it has been seen at.
 *
 * Searched, cut and paged by the server, by device: a device's rows always
 * arrive together, and the next page is asked for as the end scrolls in.
 */

import type { Page } from "@/lib/pagination/cursor";
import { Badge, cn, settingType } from "@polaris/ui";
import { useState, type ComponentProps } from "react";
import { RelativeTime } from "@/components/relative-time";
import { SessionsTable } from "@/components/sessions-table";
import { countryName } from "@/components/map/country-name";
import { listSessionDevicesPageAction } from "../list-actions";
import { DeviceHeading } from "./device-heading";
import { ChevronDown, ChevronRight, MapPin } from "lucide-react";
import { useLocale, useTranslations } from "@/components/i18n/i18n-provider";
import type { SessionDeviceView } from "@/lib/account-lists/session-devices";
import {
    PagedTable,
    PagedTableFilter,
    PagedTableToolbar,
    usePagedTable
} from "@/components/paged-list/paged-table";
import {
    DEVICE_APPS,
    DEVICE_BROWSERS,
    PLATFORMS,
    SEEN_WITHIN,
    SESSION_DEVICE_FILTER_ALL,
    WHICH_DEVICE,
    type SessionDeviceFilter
} from "@/lib/account-lists/filters";

/** What every device's rows are drawn with: the page's own handlers. */
type RowProps = Omit<
    ComponentProps<typeof SessionsTable>,
    "sessions" | "extensions" | "clients" | "deviceSessions" | "emptyLabel"
>;

/** A browser family as a name: "chrome" reads "Chrome". */
function titleCase(word: string): string {
    return word.charAt(0).toUpperCase() + word.slice(1);
}

/** The joining proofs, in the order they are said. */
const PROOF_ORDER = ["browser", "machine", "key", "phone"] as const;

export function DeviceList({
    first,
    countries,
    rows
}: {
    first?: Page<SessionDeviceView>;
    /** The countries the account's devices were seen from, for the country cut. */
    countries: string[];
    rows: RowProps;
}) {
    const t = useTranslations("accountSecurity");
    const tc = useTranslations("components");
    const locale = useLocale();
    const table = usePagedTable<SessionDeviceView, SessionDeviceFilter>({
        cacheKey: "account-session-devices",
        load: listSessionDevicesPageAction,
        filter: SESSION_DEVICE_FILTER_ALL,
        first
    });
    const cut = <K extends keyof SessionDeviceFilter>(key: K, value: SessionDeviceFilter[K]) =>
        table.setFilter({ ...table.filter, [key]: value });

    return (
        <div className="flex min-w-0 flex-col gap-3">
            <PagedTableToolbar
                query={table.query}
                setQuery={table.setQuery}
                searchLabel={t("sessions.devices.search")}
            >
                <PagedTableFilter
                    label={t("sessions.devices.which")}
                    value={table.filter.which}
                    onChange={(value) => cut("which", value)}
                    options={WHICH_DEVICE.map((value) => ({
                        value,
                        label: t(`sessions.trusted.list.whichOptions.${value}`)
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
                    label={t("sessions.devices.browser")}
                    value={table.filter.browser}
                    onChange={(value) => cut("browser", value)}
                    options={DEVICE_BROWSERS.map((value) => ({
                        value,
                        label: t(`sessions.devices.browsers.${value}`)
                    }))}
                />
                <PagedTableFilter
                    label={t("sessions.devices.app")}
                    value={table.filter.app}
                    onChange={(value) => cut("app", value)}
                    options={DEVICE_APPS.map((value) => ({
                        value,
                        label: t(`sessions.devices.apps.${value}`)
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
                {countries.length > 0 ? (
                    <PagedTableFilter
                        label={t("sessions.devices.country")}
                        value={table.filter.country}
                        onChange={(value) => cut("country", value)}
                        options={[
                            { value: "all", label: t("sessions.devices.anyCountry") },
                            ...countries.map((code) => ({
                                value: code,
                                label: countryName(code.toUpperCase(), locale)
                            }))
                        ]}
                    />
                ) : null}
            </PagedTableToolbar>

            <PagedTable
                state={table}
                columns={[{ label: t("sessions.devices.column"), className: "w-full max-w-0" }]}
                estimate={160}
                getKey={(device) => device.id}
                empty={<p className={settingType.hint}>{t("sessions.active.empty")}</p>}
                noMatch={t("sessions.devices.noMatch")}
                renderRow={(device, row) => (
                    <tr key={device.id} {...row} className="border-t border-border align-top">
                        <td className="w-full max-w-0 px-2 py-2">
                            <DeviceBlock device={device} rows={rows} />
                        </td>
                    </tr>
                )}
            />
        </div>
    );
}

/** One device: its rows, what it reported, how it is known, where it has been. */
function DeviceBlock({ device, rows }: { device: SessionDeviceView; rows: RowProps }) {
    const t = useTranslations("accountSecurity");
    const [open, setOpen] = useState(false);
    const proofs = PROOF_ORDER.filter((kind) => device.proofs.includes(kind));
    const reported = [
        device.osVersion,
        device.label,
        ...device.appVersions.map((entry) =>
            t("sessions.devices.appVersion", {
                app: t(`sessions.devices.apps.${entry.app}`),
                version: entry.version
            })
        )
    ].filter((value): value is string => Boolean(value));
    const rowCount =
        device.sessions.length +
        device.extensions.length +
        device.deviceSessions.length +
        device.clients.length;

    return (
        <div className="flex min-w-0 flex-col gap-2">
            <DeviceHeading device={device} />
            {rowCount > 0 ? (
                <SessionsTable
                    {...rows}
                    sessions={device.sessions}
                    extensions={device.extensions}
                    clients={device.clients}
                    deviceSessions={device.deviceSessions}
                    emptyLabel={t("sessions.active.empty")}
                />
            ) : null}
            <div className="flex min-w-0 flex-col gap-1 px-1">
                {reported.length > 0 ? (
                    <p className={cn(settingType.hint, "min-w-0 break-words")}>
                        {t("sessions.devices.reported", { facts: reported.join(" - ") })}
                    </p>
                ) : null}
                {proofs.length > 0 && rowCount > 1 ? (
                    <p className={cn(settingType.hint, "min-w-0 break-words")}>
                        {t("sessions.devices.provenBy", {
                            proofs: proofs
                                .map((kind) => t(`sessions.devices.proofs.${kind}`))
                                .join(", ")
                        })}
                    </p>
                ) : null}
                {device.lookalike ? (
                    <p className={cn(settingType.hint, "min-w-0 break-words")}>
                        {t("sessions.devices.lookalike", {
                            device:
                                device.lookalike.label ??
                                ([device.lookalike.os, ...device.lookalike.browsers.map(titleCase)]
                                    .filter(Boolean)
                                    .join(" - ") ||
                                    t("sessions.devices.anotherDevice")),
                            score: device.lookalike.score
                        })}
                    </p>
                ) : null}
                {device.addressCount > 0 ? (
                    <button
                        type="button"
                        className={cn(
                            settingType.hint,
                            "inline-flex w-fit items-center gap-1 rounded-sm underline-offset-2 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        )}
                        aria-expanded={open}
                        onClick={() => setOpen((was) => !was)}
                    >
                        {open ? (
                            <ChevronDown className="size-3.5" />
                        ) : (
                            <ChevronRight className="size-3.5" />
                        )}
                        <MapPin className="size-3.5" />
                        {t("sessions.devices.addresses", { count: device.addressCount })}
                    </button>
                ) : null}
                {open ? <AddressHistory device={device} /> : null}
            </div>
        </div>
    );
}

/** Every address the device was seen at, newest first, with where it moved from. */
function AddressHistory({ device }: { device: SessionDeviceView }) {
    const t = useTranslations("accountSecurity");
    const locale = useLocale();
    return (
        <ol className="flex min-w-0 flex-col gap-1 border-s border-border ps-3">
            {device.addresses.map((address) => (
                <li key={address.ip} className={cn(settingType.small, "min-w-0")}>
                    <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span className="select-all break-all font-mono">{address.ip}</span>
                        {address.country ? (
                            <Badge variant="neutral">
                                {countryName(address.country.toUpperCase(), locale)}
                            </Badge>
                        ) : null}
                        {address.movedFrom ? (
                            <span className="min-w-0 break-all text-muted-foreground">
                                {t("sessions.devices.movedFrom", { address: address.movedFrom })}
                            </span>
                        ) : null}
                    </p>
                    <p className="text-muted-foreground">
                        {t.rich("sessions.devices.seenBetween", {
                            first: <RelativeTime key="first" iso={address.firstSeenAt} />,
                            last: <RelativeTime key="last" iso={address.lastSeenAt} />
                        })}
                    </p>
                </li>
            ))}
            {device.addressCount > device.addresses.length ? (
                <li className={cn(settingType.hint)}>
                    {t("sessions.devices.olderAddresses", {
                        count: device.addressCount - device.addresses.length
                    })}
                </li>
            ) : null}
        </ol>
    );
}
