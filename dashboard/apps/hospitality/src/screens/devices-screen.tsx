"use client";
/**
 * The venue's linked handhelds, terminals, kitchen screens and customer
 * screens: link one with the code it shows and the role it plays, change the
 * role, rename it, or unlink it (it stops working at once). A device acts for
 * this venue only, within its role, and never with the session of whoever
 * linked it. The list is the table every Polaris list is drawn as (account
 * sessions, API keys) and follows the live channel, so a device that links or
 * is unlinked elsewhere shows here without a reload.
 */
import { HINT, TOUCH } from "./touch";
import type { DeviceLimits, DeviceView } from "../lib/devices";
import { useHospitalityFormat } from "./format";
import { readMenuAction } from "../actions/catalog";
import { useHospitalityLive } from "./live-client";
import { LanAddressPanel } from "./lan-address";
import { DeviceLimitsDialog } from "./device-limits-dialog";
import { DeviceStationDialog, stationName } from "./device-station-dialog";
import type { Station } from "../model/stations";
import { readStationsAction } from "../actions/stations";
import { LoadFailed, NoVenue } from "./states";
import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { USER_CODE_LENGTH, codeFromLink } from "../model/device-link";
import { unwrap, useHospitalityT } from "./i18n";
import { chosenVenue } from "./venue-choice";
import type { StaffMode } from "../model/staff-mode";
import { DEFAULT_DEVICE_ROLE, DEVICE_ROLES, type DeviceRole } from "../model/device-roles";
import {
    ChefHat,
    Gauge,
    Link2,
    Pin,
    Loader2,
    Monitor,
    MoreHorizontal,
    Pencil,
    Smartphone,
    Store,
    TabletSmartphone,
    Unlink
} from "lucide-react";
import {
    approveDeviceAction,
    listDevicesAction,
    renameDeviceAction,
    revokeDeviceAction,
    setDeviceLimitsAction,
    setDeviceRoleAction,
    setDeviceStationAction
} from "../actions/devices";
import {
    Badge,
    Button,
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
    Input,
    Select,
    Skeleton,
    cn,
    settingType,
    useToast,
    CodeInput,
    removingRow,
    useUiStrings
} from "@polaris/ui";

const DEVICES_TOPIC = ["devices"] as const;
/** A device approved here appears once it has collected its token; the list asks again this often meanwhile. */
const WAIT_POLL_MS = 2_000;
/** How long a code stays good: past this the device will not come, and the list stops waiting. */
const WAIT_MAX_MS = 5 * 60_000;

/** The roles a staff member works on, so the list says how each asks who is serving. */
const STAFFED: ReadonlySet<DeviceRole> = new Set(["handheld", "pos"]);

const ROLE_ICON: Record<DeviceRole, typeof Smartphone> = {
    handheld: Smartphone,
    pos: Store,
    kds: ChefHat,
    customer: Monitor,
    kiosk: TabletSmartphone
};

export function DevicesScreen() {
    const t = useHospitalityT();
    const toast = useToast();
    const format = useHospitalityFormat();
    const [venueId, setVenueId] = useState<string | null | undefined>(undefined);
    // How the venue asks who is serving, and whether it uses a customer screen at all (off: not offered when linking).
    const [venue, setVenue] = useState<{ staffMode: StaffMode; customerScreen: boolean } | null>(
        null
    );
    const [devices, setDevices] = useState<DeviceView[] | undefined>(undefined);
    // Arrived from the QR a device shows: its code is already in the field, and the caret waits on the name.
    const scanned = codeFromLink(useSearchParams()?.get("code"));
    const [code, setCode] = useState(scanned);
    const [name, setName] = useState("");
    const nameField = useRef<HTMLInputElement>(null);
    useEffect(() => {
        if (!scanned) return;
        setCode(scanned);
        nameField.current?.focus();
    }, [scanned]);
    const [role, setRole] = useState<DeviceRole>(DEFAULT_DEVICE_ROLE);
    useEffect(() => {
        if (role === "customer" && venue?.customerScreen === false) setRole(DEFAULT_DEVICE_ROLE);
    }, [role, venue]);
    const [linking, setLinking] = useState(false);
    const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
    const [unlinking, setUnlinking] = useState(false);
    const words = useUiStrings();
    const [revoking, setRevoking] = useState<DeviceView | null>(null);
    const [limiting, setLimiting] = useState<DeviceView | null>(null);
    const [pinning, setPinning] = useState<DeviceView | null>(null);
    // Read once a kitchen screen is pinned, so its row names the station; without them the row says it is pinned.
    const [stations, setStations] = useState<Station[]>([]);
    const anyPinned = devices?.some((d) => d.role === "kds" && d.stationId) === true;
    useEffect(() => {
        if (!venueId || !anyPinned) return;
        let live = true;
        unwrap(() => readStationsAction({ venueId }), t("errors.loadFailed"))
            .then((answer) => live && setStations(answer.stations))
            .catch(() => live && setStations([]));
        return () => {
            live = false;
        };
    }, [venueId, anyPinned, t]);
    const pinnedTo = (d: DeviceView) => {
        const station = stations.find((s) => s.id === d.stationId);
        return station
            ? t("kitchen.pinned", { name: stationName(station, t) })
            : t("devices.pin.pinned");
    };
    const [failed, setFailed] = useState<string | null>(null);
    // A code approved here whose device has not collected its token yet: the ids listed when it was approved.
    const [waiting, setWaiting] = useState<{
        name: string;
        known: ReadonlySet<string>;
        since: number;
    } | null>(null);
    const fail = (caught: Error) =>
        toast.show({ title: t("errors.saveFailed"), body: caught.message });

    const load = useCallback(() => {
        unwrap(() => readMenuAction({ venueId: chosenVenue() }), t("errors.loadFailed"))
            .then((answer) => {
                setVenueId(answer.menu.venueId);
                const current = answer.menu.venues.find((v) => v.id === answer.menu.venueId);
                setVenue(
                    current
                        ? {
                              staffMode: current.staffMode,
                              customerScreen: current.customerScreen?.enabled !== false
                          }
                        : null
                );
                setFailed(null);
                if (!answer.menu.venueId) return setDevices([]);
                return unwrap(
                    () => listDevicesAction({ venueId: answer.menu.venueId }),
                    t("errors.loadFailed")
                ).then((x) => setDevices(x.devices));
            })
            .catch((caught: Error) => setFailed(caught.message));
    }, [t]);
    useEffect(load, [load]);
    useHospitalityLive(venueId ?? null, load, DEVICES_TOPIC);
    // The approved device only exists once it asks again (a few seconds later), so the list keeps
    // asking until it shows - it never depends on the live channel reaching this screen.
    useEffect(() => {
        if (!waiting) return;
        const timer = setInterval(
            () => (Date.now() - waiting.since > WAIT_MAX_MS ? setWaiting(null) : load()),
            WAIT_POLL_MS
        );
        return () => clearInterval(timer);
    }, [waiting, load]);
    useEffect(() => {
        if (waiting && devices?.some((d) => !waiting.known.has(d.id))) setWaiting(null);
    }, [devices, waiting]);

    // A venue without a customer screen is not offered one; a device already linked as one keeps it until changed.
    const roleOptions = (current?: DeviceRole) =>
        DEVICE_ROLES.filter(
            (r) => r !== "customer" || venue?.customerScreen !== false || r === current
        ).map((r) => ({ value: r, label: t(`devices.roles.${r}`) }));
    const seen = (at: string | null) => (at ? format.dateTime(at) : t("devices.neverSeen"));
    const ready = code.trim().length > 0 && name.trim().length > 0 && !linking;

    const link = () => {
        if (!ready || !venueId) return;
        setLinking(true);
        unwrap(
            () => approveDeviceAction({ userCode: code.trim(), venueId, name: name.trim(), role }),
            t("errors.saveFailed")
        )
            .then(() => {
                toast.show({ title: t("devices.linked", { name: name.trim() }) });
                setWaiting({
                    name: name.trim(),
                    known: new Set((devices ?? []).map((d) => d.id)),
                    since: Date.now()
                });
                setCode("");
                setName("");
                load();
            })
            .catch(fail)
            .finally(() => setLinking(false));
    };

    /** Optimistic: the row shows the new role at once and goes back if the server refuses. */
    const changeRole = (device: DeviceView, next: DeviceRole) => {
        if (next === device.role) return;
        setDevices((all) => all?.map((d) => (d.id === device.id ? { ...d, role: next } : d)));
        unwrap(
            () => setDeviceRoleAction({ id: device.id, role: next }),
            t("errors.saveFailed")
        ).catch((caught: Error) => {
            setDevices((all) =>
                all?.map((d) => (d.id === device.id ? { ...d, role: device.role } : d))
            );
            fail(caught);
        });
    };

    /** Optimistic: the row shows the new limits at once and goes back if the server refuses. */
    const changeLimits = (device: DeviceView, limits: DeviceLimits) => {
        setLimiting(null);
        const restore = {
            maxOpenTables: device.maxOpenTables,
            maxDiscountBp: device.maxDiscountBp
        };
        setDevices((all) => all?.map((d) => (d.id === device.id ? { ...d, ...limits } : d)));
        unwrap(
            () => setDeviceLimitsAction({ id: device.id, ...limits }),
            t("errors.saveFailed")
        ).catch((caught: Error) => {
            setDevices((all) => all?.map((d) => (d.id === device.id ? { ...d, ...restore } : d)));
            fail(caught);
        });
    };
    /** Optimistic: the row shows the pin at once and goes back if the server refuses. */
    const pinTo = (device: DeviceView, stationId: string | null) => {
        setPinning(null);
        setDevices((all) => all?.map((d) => (d.id === device.id ? { ...d, stationId } : d)));
        unwrap(
            () => setDeviceStationAction({ id: device.id, stationId }),
            t("errors.saveFailed")
        ).catch((caught: Error) => {
            setDevices((all) =>
                all?.map((d) => (d.id === device.id ? { ...d, stationId: device.stationId } : d))
            );
            fail(caught);
        });
    };
    const limitsText = (d: DeviceView) =>
        [
            d.maxOpenTables !== null
                ? t("devices.limits.tablesShort", { count: d.maxOpenTables })
                : null,
            d.maxDiscountBp !== null
                ? t("devices.limits.discountShort", { max: d.maxDiscountBp / 100 })
                : null
        ]
            .filter(Boolean)
            .join(" · ");

    if (failed && venueId === undefined) return <LoadFailed message={failed} onRetry={load} />;
    if (venueId === null) return <NoVenue manager />;

    return (
        <div className="mx-auto flex w-full min-w-0 max-w-4xl flex-col gap-8 p-4 sm:p-6">
            <section
                className="flex min-w-0 flex-col gap-3"
                aria-labelledby="hospitality-link-device"
            >
                <div className="flex min-w-0 flex-col gap-1">
                    <h2 id="hospitality-link-device" className="text-base font-semibold">
                        {t("devices.linkTitle")}
                    </h2>
                    <p className={HINT}>{t("devices.linkHint")}</p>
                </div>
                <div className="grid min-w-0 gap-3 rounded-lg border p-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,12rem)_auto] sm:items-end">
                    <label className="flex min-w-0 max-w-sm flex-col gap-1.5 sm:col-span-full">
                        <span className={cn(settingType.title)}>{t("devices.code")}</span>
                        <CodeInput
                            autoFocus={false}
                            length={USER_CODE_LENGTH}
                            alphabet="alphanumeric"
                            group={4}
                            value={code}
                            aria-label={t("devices.code")}
                            onValueChange={setCode}
                        />
                    </label>
                    <label className="flex min-w-0 flex-col gap-1.5">
                        <span className={cn(settingType.title)}>{t("devices.name")}</span>
                        <Input
                            ref={nameField}
                            value={name}
                            maxLength={60}
                            placeholder={t("devices.namePlaceholder")}
                            onChange={(e) => setName(e.target.value)}
                            onKeyDown={(e) => e.key === "Enter" && link()}
                        />
                    </label>
                    <label className="flex min-w-0 flex-col gap-1.5">
                        <span className={cn(settingType.title)}>{t("devices.role")}</span>
                        <Select
                            aria-label={t("devices.role")}
                            value={role}
                            onValueChange={(v) => setRole(v as DeviceRole)}
                            options={roleOptions()}
                        />
                    </label>
                    <Button
                        className={TOUCH}
                        data-primary-action
                        disabled={!ready || !venueId}
                        onClick={link}
                    >
                        <Link2 aria-hidden /> {t("devices.link")}
                    </Button>
                </div>
                <p className={HINT}>{t(`devices.roleHints.${role}`)}</p>
            </section>

            <LanAddressPanel />

            <section className="flex min-w-0 flex-col gap-3" aria-labelledby="hospitality-linked">
                <div className="flex min-w-0 items-baseline justify-between gap-3">
                    <h2 id="hospitality-linked" className="text-base font-semibold">
                        {t("devices.listTitle")}
                    </h2>
                    {devices && devices.length > 0 ? (
                        <span className={HINT}>
                            {t("devices.count", { count: devices.length })}
                        </span>
                    ) : null}
                </div>
                <div className="overflow-x-auto rounded-lg border border-border">
                    <table className={cn(settingType.body, "w-full")}>
                        <thead
                            className={cn(
                                settingType.small,
                                "bg-surface/60 text-start text-muted-foreground"
                            )}
                        >
                            <tr>
                                <th
                                    scope="col"
                                    className="w-full max-w-0 px-3 py-2 text-start font-medium"
                                >
                                    {t("devices.columns.device")}
                                </th>
                                <th
                                    scope="col"
                                    className="hidden px-3 py-2 text-start font-medium sm:table-cell"
                                >
                                    {t("devices.columns.role")}
                                </th>
                                <th
                                    scope="col"
                                    className="hidden px-3 py-2 text-start font-medium md:table-cell"
                                >
                                    {t("devices.columns.lastSeen")}
                                </th>
                                <th
                                    scope="col"
                                    className="hidden px-3 py-2 text-start font-medium lg:table-cell"
                                >
                                    {t("devices.columns.linked")}
                                </th>
                                <th scope="col" className="px-3 py-2">
                                    <span className="sr-only">{t("devices.columns.actions")}</span>
                                </th>
                            </tr>
                        </thead>
                        <tbody>
                            {waiting ? (
                                <tr className="border-t border-border first:border-t-0">
                                    <td colSpan={5} className="px-3 py-2.5">
                                        <span
                                            role="status"
                                            className="flex min-w-0 items-center gap-2"
                                        >
                                            <Loader2
                                                className="size-4 shrink-0 animate-spin text-muted-foreground"
                                                aria-hidden
                                            />
                                            <span className="min-w-0 truncate">
                                                {t("devices.waitingDevice", { name: waiting.name })}
                                            </span>
                                        </span>
                                    </td>
                                </tr>
                            ) : null}
                            {devices === undefined ? (
                                [0, 1].map((i) => (
                                    <tr key={i} className="border-t border-border">
                                        <td colSpan={5} className="px-3 py-2.5">
                                            <Skeleton className="h-8 w-full" />
                                        </td>
                                    </tr>
                                ))
                            ) : devices.length === 0 && !waiting ? (
                                <tr>
                                    <td colSpan={5} className="px-3 py-10 text-center">
                                        <p className="font-medium">{t("devices.none")}</p>
                                        <p className={cn(HINT, "mx-auto mt-1 max-w-sm")}>
                                            {t("devices.noneHint")}
                                        </p>
                                    </td>
                                </tr>
                            ) : (
                                devices.map((d) => {
                                    const Icon = ROLE_ICON[d.role];
                                    return (
                                        <tr
                                            key={d.id}
                                            inert={(unlinking && revoking?.id === d.id) || undefined}
                                            className={cn(
                                                "border-t border-border",
                                                unlinking && revoking?.id === d.id && removingRow
                                            )}
                                        >
                                            <td className="w-full max-w-0 px-3 py-2">
                                                <div className="flex min-w-0 items-center gap-3">
                                                    <Icon
                                                        aria-hidden
                                                        className="size-4 shrink-0 text-muted-foreground"
                                                    />
                                                    <div className="min-w-0">
                                                        <button
                                                            type="button"
                                                            className={`block max-w-full truncate text-start font-medium hover:underline ${TOUCH}`}
                                                            title={d.name}
                                                            onClick={() =>
                                                                setRenaming({
                                                                    id: d.id,
                                                                    name: d.name
                                                                })
                                                            }
                                                        >
                                                            {d.name}
                                                        </button>
                                                        <p
                                                            className={cn(
                                                                HINT,
                                                                "truncate md:hidden"
                                                            )}
                                                        >
                                                            {t("devices.lastSeen", {
                                                                when: seen(d.lastSeenAt)
                                                            })}
                                                        </p>
                                                        {limitsText(d) ? (
                                                            <button
                                                                type="button"
                                                                className={cn(
                                                                    HINT,
                                                                    "block max-w-full truncate text-start hover:underline"
                                                                )}
                                                                title={limitsText(d)}
                                                                onClick={() => setLimiting(d)}
                                                            >
                                                                {limitsText(d)}
                                                            </button>
                                                        ) : null}
                                                        {d.role === "kds" && d.stationId ? (
                                                            <button
                                                                type="button"
                                                                className={cn(
                                                                    HINT,
                                                                    "block max-w-full truncate text-start hover:underline"
                                                                )}
                                                                title={pinnedTo(d)}
                                                                onClick={() => setPinning(d)}
                                                            >
                                                                {pinnedTo(d)}
                                                            </button>
                                                        ) : null}
                                                        {venue && STAFFED.has(d.role) ? (
                                                            <p className={cn(HINT, "truncate")}>
                                                                {t("devices.staffMode", {
                                                                    mode: t(
                                                                        `staff.modes.${venue.staffMode}`
                                                                    )
                                                                })}
                                                            </p>
                                                        ) : null}
                                                        {/* On a handheld the role goes under the name, so the name keeps the row's width. */}
                                                        <div className="mt-1 w-40 max-w-full sm:hidden">
                                                            <Select
                                                                aria-label={t("devices.roleOf", {
                                                                    name: d.name
                                                                })}
                                                                value={d.role}
                                                                onValueChange={(v) =>
                                                                    changeRole(d, v as DeviceRole)
                                                                }
                                                                options={roleOptions(d.role)}
                                                            />
                                                        </div>
                                                    </div>
                                                </div>
                                            </td>
                                            <td className="hidden px-3 py-2 sm:table-cell">
                                                <div className="w-40">
                                                    <Select
                                                        aria-label={t("devices.roleOf", {
                                                            name: d.name
                                                        })}
                                                        value={d.role}
                                                        onValueChange={(v) =>
                                                            changeRole(d, v as DeviceRole)
                                                        }
                                                        options={roleOptions(d.role)}
                                                    />
                                                </div>
                                            </td>
                                            <td className="hidden whitespace-nowrap px-3 py-2 text-muted-foreground md:table-cell">
                                                {d.lastSeenAt ? (
                                                    seen(d.lastSeenAt)
                                                ) : (
                                                    <Badge>{t("devices.neverSeen")}</Badge>
                                                )}
                                            </td>
                                            <td className="hidden whitespace-nowrap px-3 py-2 text-muted-foreground lg:table-cell">
                                                {format.dateTime(d.createdAt)}
                                            </td>
                                            <td className="px-3 py-2 text-end">
                                                <DropdownMenu>
                                                    <DropdownMenuTrigger asChild>
                                                        <Button
                                                            variant="ghost"
                                                            size="icon"
                                                            className={TOUCH}
                                                            aria-label={t("devices.actionsFor", {
                                                                name: d.name
                                                            })}
                                                        >
                                                            <MoreHorizontal aria-hidden />
                                                        </Button>
                                                    </DropdownMenuTrigger>
                                                    <DropdownMenuContent align="end">
                                                        <DropdownMenuItem
                                                            onSelect={() =>
                                                                setRenaming({
                                                                    id: d.id,
                                                                    name: d.name
                                                                })
                                                            }
                                                        >
                                                            <Pencil aria-hidden />{" "}
                                                            {t("devices.rename")}
                                                        </DropdownMenuItem>
                                                        <DropdownMenuItem
                                                            onSelect={() => setLimiting(d)}
                                                        >
                                                            <Gauge aria-hidden />{" "}
                                                            {t("devices.limits.menu")}
                                                        </DropdownMenuItem>
                                                        {d.role === "kds" ? (
                                                            <DropdownMenuItem
                                                                onSelect={() => setPinning(d)}
                                                            >
                                                                <Pin aria-hidden />{" "}
                                                                {t("devices.pin.menu")}
                                                            </DropdownMenuItem>
                                                        ) : null}
                                                        <DropdownMenuItem
                                                            className="text-danger"
                                                            onSelect={() => setRevoking(d)}
                                                        >
                                                            <Unlink aria-hidden />{" "}
                                                            {t("devices.unlink")}
                                                        </DropdownMenuItem>
                                                    </DropdownMenuContent>
                                                </DropdownMenu>
                                            </td>
                                        </tr>
                                    );
                                })
                            )}
                        </tbody>
                    </table>
                </div>
            </section>

            {renaming ? (
                <Dialog open onOpenChange={(open) => !open && setRenaming(null)}>
                    <DialogContent className="sm:max-w-sm">
                        <DialogHeader>
                            <DialogTitle>{t("devices.rename")}</DialogTitle>
                        </DialogHeader>
                        <div className="flex flex-col gap-3">
                            <Input
                                aria-label={t("devices.name")}
                                value={renaming.name}
                                maxLength={60}
                                onChange={(e) => setRenaming({ ...renaming, name: e.target.value })}
                            />
                            <Button
                                className={TOUCH}
                                disabled={
                                    !renaming.name.trim() ||
                                    renaming.name.trim() ===
                                        devices?.find((d) => d.id === renaming.id)?.name
                                }
                                onClick={() =>
                                    unwrap(
                                        () =>
                                            renameDeviceAction({
                                                id: renaming.id,
                                                name: renaming.name.trim()
                                            }),
                                        t("errors.saveFailed")
                                    )
                                        .then(() => {
                                            setRenaming(null);
                                            load();
                                        })
                                        .catch(fail)
                                }
                            >
                                {t("devices.save")}
                            </Button>
                        </div>
                    </DialogContent>
                </Dialog>
            ) : null}
            {limiting ? (
                <DeviceLimitsDialog
                    device={limiting}
                    onClose={() => setLimiting(null)}
                    onSave={(limits) => changeLimits(limiting, limits)}
                />
            ) : null}
            {pinning && venueId ? (
                <DeviceStationDialog
                    device={pinning}
                    venueId={venueId}
                    onClose={() => setPinning(null)}
                    onSave={(stationId) => pinTo(pinning, stationId)}
                />
            ) : null}
            {revoking ? (
                <Dialog open onOpenChange={(open) => !open && setRevoking(null)}>
                    <DialogContent className="sm:max-w-sm">
                        <DialogHeader>
                            <DialogTitle>
                                {t("devices.unlinkTitle", { name: revoking.name })}
                            </DialogTitle>
                        </DialogHeader>
                        <div className="flex flex-col gap-3">
                            <p className="text-sm text-muted-foreground">
                                {t("devices.unlinkHint")}
                            </p>
                            <div className="flex gap-2">
                                <Button
                                    className={`flex-1 ${TOUCH}`}
                                    variant="outline"
                                    onClick={() => setRevoking(null)}
                                >
                                    {t("devices.cancel")}
                                </Button>
                                <Button
                                    className={`flex-1 ${TOUCH}`}
                                    variant="danger"
                                    disabled={unlinking}
                                    onClick={() => {
                                        setUnlinking(true);
                                        unwrap(
                                            () => revokeDeviceAction({ id: revoking.id }),
                                            t("errors.saveFailed")
                                        )
                                            .then(() => {
                                                setRevoking(null);
                                                load();
                                            })
                                            .catch(fail)
                                            .finally(() => setUnlinking(false));
                                    }}
                                >
                                    {unlinking && <Loader2 className="size-4 animate-spin" />}
                                    {unlinking ? words.deleting : t("devices.unlink")}
                                </Button>
                            </div>
                        </div>
                    </DialogContent>
                </Dialog>
            ) : null}
        </div>
    );
}
