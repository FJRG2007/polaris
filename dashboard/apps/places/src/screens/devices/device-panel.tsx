"use client";

/**
 * One device: where it is, what it is doing, and everything it has done.
 *
 * The three questions in the order they are asked. The state and the controls are
 * at the top, because nine times out of ten somebody opened this to lock or
 * switch something. The month of use is under them, because the second question
 * about anything in a building is always "is this normal". The history is last
 * and is the longest, since it is the one people read rather than glance at.
 *
 * A device that reads the room - a dehumidifier, a purifier, an air conditioner,
 * a sensor - is usually left on, so its readings move above the month of use.
 * That order is `deviceSectionOrder`, never this file.
 *
 * The chart counts uses rather than openings on the sensor: an unlock followed by
 * the door swinging is one person arriving, and counting both would double every
 * quiet week.
 *
 * Which controls it gets is `actionsFor`, never this file. A door has three
 * buttons and a socket has a switch, and the moment a screen decides that for
 * itself is the moment a lock somewhere grows an "On".
 */

import { OnNetwork } from "../on-network";
import { ruleToneClass } from "@polaris/ui/automation-rules";
import * as actions from "../actions";
import * as kinds from "../../lib/device-kinds";
import { batteryLine, batteryLow } from "../../lib/automation-kinds";
import { useLentActions } from "./lent-actions";
import { usePlacesT } from "../use-places-t";
import { placesRefusalText } from "../../lib/refusal-text";
import { useCallback, useEffect, useMemo, useState } from "react";
import type {
    DeviceAction,
    DeviceCommand,
    DeviceEventView,
    DeviceView
} from "../../lib/device-kinds";
import { DeviceSwitch } from "./device-switch";
import { AirControls, FilterChip } from "./air-controls";
import { ClimateControls } from "./climate-controls";
import { LightControls } from "./light-controls";
import { ApplianceControls } from "./appliance-controls";
import { TvControls } from "./tv-controls";
import type { RemoteAct } from "./tv-remote";
import { LitterControls } from "./litter-controls";
import { SwitchSettings } from "./switch-settings";
import { ProfileControls } from "./profile-controls";
import { DeviceReadings, deviceMeasures } from "./device-readings";
import { deviceSectionOrder } from "../../lib/reading-kinds";
import Link from "next/link";
import { automationHref, networksFor } from "../../lib/device-list";
import type { AccountNetwork } from "../../lib/network-details";
import {
    Badge,
    Button,
    Dialog,
    DialogContent,
    DialogTitle,
    EmptyState,
    LanDetails,
    Skeleton,
    TimeSeriesChart,
    cn
} from "@polaris/ui";
import {
    AirVent,
    BatteryLow,
    Cat,
    CookingPot,
    Pause,
    Play,
    RotateCcw,
    Sparkles,
    Trash2,
    DoorClosed,
    DoorOpen,
    Droplets,
    Gauge,
    Gamepad2,
    Lightbulb,
    Loader2,
    Lock,
    LockOpen,
    Palette,
    Pencil,
    Share2,
    Speaker,
    Workflow,
    Plug,
    Power,
    PowerOff,
    Square,
    Sun,
    Thermometer,
    ToggleRight,
    Refrigerator,
    Tv,
    WashingMachine,
    Wind
} from "lucide-react";
import { hostUi } from "@polaris/app-host/client";
import { AutoOffShortcut } from "../automations/auto-off-shortcut";

const { ShareDialog } = hostUi.accessShareDialog;
const { useDisplayFormat } = hostUi.displayFormat;

/** The icon on each control, so the buttons are told apart at a glance rather
 *  than only read. */
const ACTION_ICONS: Record<DeviceAction, typeof Lock> = {
    lock: Lock,
    unlock: LockOpen,
    unlatch: DoorOpen,
    "turn-on": Power,
    "turn-off": PowerOff,
    // Drawn by the air conditioner's own controls, never as a button of their
    // own; listed so every action has a glyph.
    "set-mode": AirVent,
    "set-temperature": AirVent,
    "set-fan": AirVent,
    "set-option": AirVent,
    "set-swing": AirVent,
    "set-humidity": Droplets,
    "set-brightness": Sun,
    "set-color-temp": Thermometer,
    "set-color": Palette,
    stop: Square,
    clean: Sparkles,
    pause: Pause,
    resume: Play,
    dump: Trash2,
    "reset-deodorizer": RotateCcw,
    // Drawn by the TV remote, never as buttons of their own.
    press: Gamepad2,
    launch: Gamepad2
};

/** What each sort of device looks like in a list. A row of doors and a row of
 *  sockets are read at a glance rather than by name, and the icon is what makes
 *  that possible once a place holds both. */
const KIND_ICONS: Record<kinds.DeviceKind, typeof Lock> = {
    lock: DoorClosed,
    opener: DoorOpen,
    climate: AirVent,
    air: Wind,
    dehumidifier: Droplets,
    switch: ToggleRight,
    outlet: Plug,
    light: Lightbulb,
    remote: Gamepad2,
    sensor: Gauge,
    appliance: CookingPot,
    litter: Cat,
    machine: WashingMachine,
    equipment: Refrigerator,
    tv: Tv,
    speaker: Speaker
};

/** The one button that gets the weight. Locking up is what people came to
 *  press; the others are the correction. */
const PRIMARY_ACTIONS: readonly DeviceAction[] = ["lock"];

export function DeviceIcon({ kind, className }: { kind: string; className?: string }) {
    const Icon = KIND_ICONS[kinds.deviceKind(kind)];
    return <Icon className={className} />;
}

/** A tone as a chip's colors, for anything else that reads in the same tones -
 *  an automation's last run. The colors themselves live with the rule pieces,
 *  so a device state and a run outcome never disagree about what jammed looks
 *  like. */
export function toneClass(tone: kinds.DeviceTone): string {
    return ruleToneClass(tone);
}

/** A device nobody can reach has no state worth coloring: whatever it was doing
 *  when it last answered is not what it is doing now. */
export function stateClass(device: DeviceView): string {
    if (!device.online) return toneClass("muted");
    return toneClass(kinds.DEVICE_STATE_TONES[device.state]);
}

/** How the state reads on the badge. Deliberately not a color on its own: a
 *  color is the glance and the word is the answer. */
function StatePill({ device }: { device: DeviceView }) {
    const t = usePlacesT();
    return (
        <Badge className={cn("gap-1.5", stateClass(device))}>
            {device.state === "moving" && <Loader2 className="size-3 animate-spin" />}
            {kinds.badgeText(device, t)}
        </Badge>
    );
}

/** The controls, which are the reason most people open this. */
export function DeviceControls({
    device,
    canControl: resident,
    busy,
    onAct,
    detailed = false,
    className
}: {
    device: DeviceView;
    canControl: boolean;
    busy: DeviceAction | null;
    onAct: RemoteAct;
    /** The panel's version, where a kind has more than fits on a row. */
    detailed?: boolean;
    className?: string;
}) {
    const t = usePlacesT();
    // A visitor's grant decides button by button: a key lent to open the door
    // draws Open and not Lock. Everything a switch or a light does is `operate`.
    const lent = useLentActions(device.id);
    const allowed = (action: DeviceAction): boolean =>
        resident || lent.includes(kinds.grantActionFor(action));
    const canControl = resident || lent.includes("operate");
    if (kinds.deviceKind(device.kind) === "light" && device.light) {
        // The switch as any light has it, with what this one also dims, warms
        // and colors beneath it.
        return (
            <div className={cn("flex min-w-0 flex-col gap-3", className)}>
                <DeviceControls
                    device={{ ...device, light: null }}
                    canControl={canControl}
                    busy={busy}
                    onAct={onAct}
                    detailed={detailed}
                />
                {detailed ? (
                    <LightControls device={device} canControl={canControl} onAct={onAct} />
                ) : null}
            </div>
        );
    }
    if (kinds.deviceKind(device.kind) === "climate") {
        return (
            <ClimateControls
                device={device}
                canControl={canControl}
                busy={busy}
                onAct={onAct}
                detailed={detailed}
                className={className}
            />
        );
    }
    if (kinds.isAirKind(device.kind)) {
        return (
            <AirControls
                device={device}
                canControl={canControl}
                busy={busy}
                onAct={onAct}
                detailed={detailed}
                className={className}
            />
        );
    }
    if (kinds.deviceKind(device.kind) === "litter") {
        return (
            <LitterControls
                device={device}
                canControl={canControl}
                busy={busy}
                onAct={onAct}
                detailed={detailed}
                className={className}
            />
        );
    }
    if (kinds.deviceKind(device.kind) === "tv") {
        return (
            <TvControls
                device={device}
                canControl={canControl}
                busy={busy}
                onAct={onAct}
                detailed={detailed}
                className={className}
            />
        );
    }
    if (kinds.isProfileKind(kinds.deviceKind(device.kind))) {
        // Drawn from what the appliance says it has: its switch where it has
        // one, then every setting and reading in its profile.
        return (
            <ProfileControls
                device={device}
                canControl={canControl}
                busy={busy}
                onAct={onAct}
                detailed={detailed}
                className={className}
            />
        );
    }
    if (kinds.deviceKind(device.kind) === "appliance") {
        return (
            <ApplianceControls
                device={device}
                canControl={canControl}
                busy={busy}
                onAct={onAct}
                detailed={detailed}
                className={className}
            />
        );
    }
    if (
        kinds.isSwitchable(device.kind) &&
        detailed &&
        kinds.hasSwitchSettings(device.switchSettings)
    ) {
        // The switch as any switch has it, with the settings this one reports
        // beneath it.
        return (
            <div className={cn("flex min-w-0 flex-col gap-3", className)}>
                <DeviceSwitch
                    device={device}
                    canControl={canControl}
                    busy={busy !== null}
                    onAct={onAct}
                />
                <SwitchSettings device={device} canControl={canControl} busy={busy} onAct={onAct} />
            </div>
        );
    }
    if (kinds.isSwitchable(device.kind)) {
        return (
            <DeviceSwitch
                device={device}
                canControl={canControl}
                busy={busy !== null}
                onAct={onAct}
                className={className}
            />
        );
    }
    const actions = kinds.actionsFor(device.kind).filter(allowed);
    if (actions.length === 0 && !resident) return null;
    // Nothing to press on something that only measures. Left silent rather than
    // explained: a row of buttons that is not there needs no note, and a sentence
    // under every sensor in a house would be thirty sentences.
    if (kinds.actionsFor(device.kind).length === 0) return null;
    // A door taken off the controls says so where the buttons would be, rather
    // than showing nothing and leaving somebody looking for them.
    if (!device.controllable) {
        return (
            <p className={cn("text-xs text-muted-foreground", className)}>
                {t("devicePanel.watchOnly")}
            </p>
        );
    }
    return (
        <div className={cn("flex flex-wrap gap-2", className)}>
            {actions.map((action) => {
                const Icon = ACTION_ICONS[action];
                // A socket that is already on has nothing to be told. The button
                // stays where it is, so the pair does not jump about as it is
                // pressed, and says by being flat that this is the state it is in.
                const settled = kinds.settledState(action);
                const already = settled !== null && device.state === settled;
                return (
                    <Button
                        key={action}
                        size="sm"
                        variant={
                            PRIMARY_ACTIONS.includes(action) && !already ? "primary" : "outline"
                        }
                        disabled={busy !== null || !device.online || already}
                        onClick={() => onAct(action)}
                    >
                        {busy === action ? (
                            <Loader2 className="size-4 animate-spin" />
                        ) : (
                            <Icon className="size-4" />
                        )}
                        {kinds.actionText(action, t)}
                    </Button>
                );
            })}
        </div>
    );
}

export function DevicePanel({
    device,
    canControl,
    canManage,
    placeId,
    networks = [],
    devices = [],
    sharedAccount = false,
    onClose,
    onAct,
    onEdit
}: {
    device: DeviceView | null;
    canControl: boolean;
    canManage: boolean;
    /** The place on screen, for a device not placed in one of its own.
     *  Required: without it the header has no automation button to offer. */
    placeId: string;
    /** The connected accounts' addresses, for whoever manages them. */
    networks?: readonly AccountNetwork[];
    /** The other devices, to tell an account's own address from a hub's. */
    devices?: readonly DeviceView[];
    /** The device's account reaches others too, more than the screen holds. */
    sharedAccount?: boolean;
    onClose: () => void;
    onAct: (device: DeviceView, action: DeviceAction, command?: DeviceCommand) => Promise<void>;
    onEdit: (device: DeviceView) => void;
}) {
    const format = useDisplayFormat();
    const t = usePlacesT();
    const [events, setEvents] = useState<DeviceEventView[] | null>(null);
    const [used, setUsed] = useState<number[] | null>(null);
    const [busy, setBusy] = useState<DeviceAction | null>(null);
    /** Whether the sharing dialog is up. Held here rather than in the screen
     *  above, because what is being shared is whatever this panel is showing. */
    const [sharing, setSharing] = useState(false);
    const [error, setError] = useState("");
    const deviceId = device?.id ?? null;
    const reached = device ? networksFor(device, networks, devices) : null;
    const lan = reached && {
        ...reached,
        shared: reached.shared || (sharedAccount && reached.networks.length > 0)
    };
    const automationPlace = device?.placeId ?? placeId;
    const automation =
        device && canManage && automationPlace
            ? automationHref(
                  { type: "device", key: `device:${device.id}`, device },
                  automationPlace
              )
            : null;

    const load = useCallback(async () => {
        if (!deviceId) return;
        const [history, usage] = await Promise.all([
            actions.deviceHistoryAction(deviceId, 200),
            actions.deviceUsageAction(deviceId)
        ]);
        setEvents(history.events ?? []);
        setUsed(usage.used ?? []);
    }, [deviceId]);

    useEffect(() => {
        if (!deviceId) {
            setEvents(null);
            setUsed(null);
            return;
        }
        setEvents(null);
        setUsed(null);
        setError("");
        void load();
    }, [deviceId, load]);

    /** Readings above the month of use for a device that reads the room. */
    const order = useMemo(() => {
        if (!device) return [];
        const off = device.readingsOff ?? [];
        const shown = deviceMeasures(device).filter((measure) => !off.includes(measure));
        return deviceSectionOrder(device.kind, shown);
    }, [device]);

    const days = useMemo(
        () => kinds.bucketUsage(used ?? [], format.preferences.timeZone, kinds.USAGE_DAYS),
        [used, format.preferences.timeZone]
    );

    /** Whether it landed; a refusal is shown here. */
    const act = async (action: DeviceAction, command?: DeviceCommand): Promise<boolean> => {
        if (!device) return false;
        setBusy(action);
        setError("");
        try {
            await onAct(device, action, command);
            // The account's own log is where the entry comes from, and it arrives
            // a moment behind the press, so the history is asked again rather than
            // written to here. A remote's key leaves no entry.
            if (action !== "press") await load();
            return true;
        } catch (caught) {
            setError(caught instanceof Error ? caught.message : t("devicePanel.failed"));
            return false;
        } finally {
            setBusy(null);
        }
    };

    return (
        <Dialog open={device !== null} onOpenChange={(next) => (next ? undefined : onClose())}>
            <DialogContent className="flex max-h-[92vh] w-[min(46rem,96vw)] max-w-[min(46rem,96vw)] flex-col gap-0 overflow-hidden p-0">
                {device && (
                    <>
                        <header className="flex flex-wrap items-center gap-3 border-b border-border py-3 ps-5 pe-14">
                            <DialogTitle className="text-sm font-medium">{device.name}</DialogTitle>
                            <StatePill device={device} />
                            <FilterChip air={device.air} />
                            {device.doorState !== "none" && (
                                <span className="text-xs text-muted-foreground">
                                    {kinds.doorText(device.doorState, t)}
                                </span>
                            )}
                            {canManage && (
                                <div className="ms-auto flex items-center gap-1">
                                    {automation && (
                                        <Button
                                            asChild
                                            size="sm"
                                            variant="ghost"
                                            aria-label={t("devicesView.createAutomation")}
                                            title={t("devicesView.createAutomation")}
                                        >
                                            <Link href={automation}>
                                                <Workflow className="size-4" />
                                            </Link>
                                        </Button>
                                    )}
                                    {/* Lending one door is the thing people came
                                        to a connected lock for. It sits beside
                                        Edit rather than inside it: taking a key
                                        back is urgent, and it should never be
                                        behind a form. */}
                                    <Button
                                        size="sm"
                                        variant="ghost"
                                        aria-label={t("cameras.shareName", { name: device.name })}
                                        title={t("cameras.share")}
                                        onClick={() => setSharing(true)}
                                    >
                                        <Share2 className="size-4" />
                                    </Button>
                                    <Button
                                        size="sm"
                                        variant="ghost"
                                        aria-label={t("devicePanel.editName", {
                                            name: device.name
                                        })}
                                        title={t("devicePanel.edit")}
                                        onClick={() => onEdit(device)}
                                    >
                                        <Pencil className="size-4" />
                                    </Button>
                                </div>
                            )}
                        </header>

                        <ShareDialog
                            open={sharing}
                            onOpenChange={setSharing}
                            subject="place.device"
                            subjectId={device.id}
                            name={device.name}
                            // A door is exactly the thing worth lending for an
                            // afternoon, four times.
                            bounded
                        />

                        <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto overscroll-contain p-5">
                            {order.map((section) => {
                                switch (section) {
                                    case "controls":
                                        return (
                                            <section key={section} className="flex flex-col gap-3">
                                                <DeviceControls
                                                    device={device}
                                                    canControl={canControl}
                                                    busy={busy}
                                                    onAct={act}
                                                    detailed
                                                />
                                                <p className="text-xs text-foreground-subtle">
                                                    {[
                                                        device.zone,
                                                        device.model,
                                                        device.firmware &&
                                                            t("devicePanel.firmware", {
                                                                version: device.firmware
                                                            }),
                                                        device.batteryPercent !== null &&
                                                            `${t("devicePanel.battery", {
                                                                percent: device.batteryPercent
                                                            })} (${t("devicePanel.batteryLine", {
                                                                percent: batteryLine(device)
                                                            })})`,
                                                        device.stateAt &&
                                                            t("devicePanel.readAt", {
                                                                time: format.time(device.stateAt)
                                                            })
                                                    ]
                                                        .filter(Boolean)
                                                        .join(" - ")}
                                                </p>
                                                {/* Whether it answers here or only through its
                                                    maker, for a make reached both ways. */}
                                                {device.reach && (
                                                    <p className="text-xs text-foreground-subtle">
                                                        {kinds.reachText(device.reach, t)}
                                                    </p>
                                                )}
                                                {lan && lan.networks.length > 0 && (
                                                    <div className="flex min-w-0 flex-col gap-1">
                                                        {lan.networks.map((network) => (
                                                            <LanDetails
                                                                key={network.id}
                                                                details={network.details}
                                                                labels={{
                                                                    address: t("network.address"),
                                                                    mac: t("network.mac")
                                                                }}
                                                            />
                                                        ))}
                                                        <OnNetwork
                                                            mac={lan.networks[0]!.details.mac}
                                                            address={
                                                                lan.networks[0]!.details.address
                                                            }
                                                        />
                                                        {lan.shared && (
                                                            <p className="text-xs text-foreground-subtle">
                                                                {t("devicesView.sharedAddress", {
                                                                    account:
                                                                        lan.networks[0]?.label ?? ""
                                                                })}
                                                            </p>
                                                        )}
                                                    </div>
                                                )}
                                                {batteryLow(device) && (
                                                    <p className="flex items-center gap-1.5 text-xs text-danger">
                                                        <BatteryLow className="size-3.5 shrink-0" />
                                                        {t("devicePanel.batteryLow")}
                                                    </p>
                                                )}
                                                {error && (
                                                    <p
                                                        role="alert"
                                                        className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger-ink"
                                                    >
                                                        {error}
                                                    </p>
                                                )}
                                            </section>
                                        );
                                    case "auto-off":
                                        return (
                                            <AutoOffShortcut
                                                key={`${section}:${device.id}`}
                                                device={device}
                                                devices={devices}
                                                canManage={canManage}
                                                canControl={canControl}
                                            />
                                        );
                                    case "used":
                                        return (
                                            <section
                                                key={section}
                                                className="flex flex-col gap-2 border-t border-border pt-4"
                                            >
                                                <h3 className="text-sm font-medium">
                                                    {t("devicePanel.used")}
                                                </h3>
                                                {used === null ? (
                                                    <Skeleton className="h-32 w-full" />
                                                ) : (
                                                    <TimeSeriesChart
                                                        label={t("devicePanel.usage", {
                                                            days: kinds.USAGE_DAYS
                                                        })}
                                                        points={days.map((day) => ({
                                                            t: day.t,
                                                            v: day.count
                                                        }))}
                                                        from={days[0]?.t ?? Date.now()}
                                                        to={days[days.length - 1]?.t ?? Date.now()}
                                                        summary="sum"
                                                        formatTime={(at) => format.date(at)}
                                                        format={(value) =>
                                                            String(Math.round(value))
                                                        }
                                                    />
                                                )}
                                            </section>
                                        );
                                    case "readings":
                                        return (
                                            <DeviceReadings
                                                key={`${section}:${device.id}`}
                                                device={device}
                                            />
                                        );
                                    case "history":
                                        return (
                                            <section
                                                key={section}
                                                className="flex flex-col gap-2 border-t border-border pt-4"
                                            >
                                                <h3 className="text-sm font-medium">
                                                    {t("devicePanel.history")}
                                                </h3>
                                                {events === null ? (
                                                    <div className="flex flex-col gap-2">
                                                        <Skeleton className="h-6 w-full" />
                                                        <Skeleton className="h-6 w-4/5" />
                                                        <Skeleton className="h-6 w-3/5" />
                                                    </div>
                                                ) : events.length === 0 ? (
                                                    <EmptyState
                                                        title={t("devicePanel.emptyTitle")}
                                                        description={t("devicePanel.emptyBody")}
                                                    />
                                                ) : (
                                                    <ul className="divide-y divide-border rounded-lg border border-border">
                                                        {events.map((event) => (
                                                            <li
                                                                key={event.id}
                                                                className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 px-3 py-2"
                                                            >
                                                                <span
                                                                    className={cn(
                                                                        "text-sm",
                                                                        event.outcome === "ok"
                                                                            ? ""
                                                                            : "text-danger"
                                                                    )}
                                                                >
                                                                    {kinds.describeEvent(
                                                                        event,
                                                                        t,
                                                                        (note) =>
                                                                            placesRefusalText(
                                                                                t,
                                                                                note
                                                                            )
                                                                    )}
                                                                </span>
                                                                <span className="text-xs tabular-nums text-foreground-subtle">
                                                                    {format.dateTime(event.at)}
                                                                </span>
                                                            </li>
                                                        ))}
                                                    </ul>
                                                )}
                                            </section>
                                        );
                                }
                            })}
                        </div>
                    </>
                )}
            </DialogContent>
        </Dialog>
    );
}
