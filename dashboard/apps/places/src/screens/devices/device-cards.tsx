"use client";

/**
 * The cards of the devices screen, the way a home app shows them: an icon, a
 * large power button and the name. A card that switches something on and off
 * does that wherever it is pressed; its icon and its menu open the device, and
 * a card with nothing to switch opens it from anywhere.
 *
 * A unit with several channels (the gangs of a wall switch, or a switch with a
 * backlight) is one wide card with a small toggle for each. Every press goes
 * through the screen's own device act, so it lands at once and is put back if
 * the device refuses it.
 */

import Link from "next/link";
import { useRouter } from "next/navigation";
import { FilterChip } from "./air-controls";
import { usePlacesT } from "../use-places-t";
import * as list from "../../lib/device-list";
import { BatteryMeter } from "./battery-meter";
import * as cards from "../../lib/device-cards";
import * as kinds from "../../lib/device-kinds";
import { useSeenAt } from "./use-device-stream";
import { useLentActions } from "./lent-actions";
import type { RoomView } from "../../lib/room-kinds";
import { memo, type ComponentType, type ReactNode } from "react";
import { batteryLine, batteryLow } from "../../lib/automation-kinds";
import type { HardwareView, ListEntry } from "../../lib/device-list";
import { DeviceControls, DeviceIcon, stateClass } from "./device-panel";
import type { DeviceAction, DeviceCommand, DeviceView } from "../../lib/device-kinds";
import {
    DeviceSwitch,
    PowerButton,
    SwitchShownElsewhere,
    WithReason,
    controlReason
} from "./device-switch";
import {
    BatteryCharging,
    BatteryLow,
    Check,
    DoorOpen,
    Eye,
    HardDrive,
    Lightbulb,
    MoreHorizontal,
    Power,
    Star,
    Video,
    Workflow
} from "lucide-react";
import {
    Badge,
    Button,
    ContextMenu,
    ContextMenuContent,
    ContextMenuItem,
    ContextMenuSeparator,
    ContextMenuSub,
    ContextMenuSubContent,
    ContextMenuSubTrigger,
    ContextMenuTrigger,
    ReorderHandle,
    REORDER_ITEM_CLASS,
    reorderItem,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuSub,
    DropdownMenuSubContent,
    DropdownMenuSubTrigger,
    DropdownMenuTrigger,
    Skeleton,
    cn
} from "@polaris/ui";
import { hostUi } from "@polaris/app-host/client";

const { RelativeTime } = hostUi.relativeTime;

export const GRID_CLASS = "grid grid-flow-row-dense grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5";
/** The same cards, smaller, where a screen shows a few of them among other
 *  things: a room on a place's Overview. Sized to the panel it sits in rather
 *  than the window, so a narrow column still fits two. */
export const COMPACT_GRID_CLASS = "grid grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))] gap-2";
const CARD_CLASS =
    "relative flex min-w-0 flex-col gap-3 rounded-2xl border border-border bg-card p-3";
const COMPACT_CARD_CLASS =
    "relative flex min-w-0 flex-col gap-2 rounded-xl border border-border bg-card p-2.5";
/** The name's own press area, stretched over the whole card. */
const STRETCH = "after:absolute after:inset-0 after:rounded-2xl";
/** What is read rather than pressed sits above that area, so its own `title`
 *  answers a hover, and opens the card like the rest of it. */
const ABOVE = "relative z-10 cursor-pointer";

/** The screen while it is being read, in the shape of what arrives. */
export function DeviceGridSkeleton() {
    return (
        <div className={GRID_CLASS} aria-busy="true">
            {Array.from({ length: 6 }, (_, index) => (
                <Skeleton key={index} className="h-32 rounded-2xl" />
            ))}
        </div>
    );
}

function hardwareHref(hardware: HardwareView): string | null {
    return hardware.kind === "camera"
        ? `/places/cameras?open=${encodeURIComponent(hardware.id)}`
        : hardware.href;
}

interface CardProps {
    canManage: boolean;
    placeId: string;
    rooms: readonly RoomView[] | null;
    favorite: boolean;
    /** Absent where favorites are not kept: the menu then does not offer them. */
    onFavorite?: (keys: readonly string[], favorite: boolean) => void;
    onAssign: (entry: ListEntry, roomId: string | null) => void;
    /** Moving this card among those on screen; absent where the screen is not one
     *  the reader arranges, such as a search. */
    reorder?: CardReorder;
    /** The smaller card, for a screen that shows a few among other things. */
    compact?: boolean;
}

export interface CardReorder {
    move: (key: string, delta: -1 | 1) => void;
    drop: (from: string, to: string) => void;
    /** Where one screen has several grids, the one this card stays in. */
    group?: string;
}

/** The group the cards of a screen with one grid are reordered in. */
const CARD_GROUP = "device-cards";

interface DeviceCardProps extends CardProps {
    /** Whether one of its controls is collected to run with others. */
    picked?: boolean;
    /** One device, or the channels of one unit. */
    entries: readonly cards.DeviceEntry[];
    canControl: boolean;
    busy: DeviceAction | null;
    onOpen: (device: DeviceView) => void;
    onAct: (device: DeviceView, action: DeviceAction, command?: DeviceCommand) => void;
}

/** Whether nothing a card draws has changed, so a push about one device redraws
 *  its card and no other. */
function sameCard(before: DeviceCardProps, after: DeviceCardProps): boolean {
    const keys = Object.keys(after) as (keyof DeviceCardProps)[];
    return keys.every((key) =>
        key === "entries"
            ? before.entries.length === after.entries.length &&
              after.entries.every((entry, index) => entry.device === before.entries[index]?.device)
            : before[key] === after[key]
    );
}

export const DeviceCard = memo(function DeviceCard(props: DeviceCardProps) {
    const { entries, canControl, canManage, placeId, rooms, favorite, busy, compact } = props;
    const { onOpen, onAct, onAssign, onFavorite, reorder, picked } = props;
    const t = usePlacesT();
    const devices = entries.map((entry) => entry.device);
    const device = devices[0]!;
    const lent = useLentActions(device.id);
    const operate = canControl || lent.includes("operate");
    const { title, channels } = cards.channelNames(devices.map((entry) => entry.name));
    const grouped = devices.length > 1;
    const backlight = cards.hasBacklight(device);
    const multi = grouped || backlight;
    const controls = !multi && cards.hasCardControls(device);
    const power = !multi && cards.hasPowerButton(device);
    const measures = ["sensor", "remote"].includes(kinds.deviceKind(device.kind));
    const lit = devices.some((entry) => entry.online && entry.state === "on");
    const dimmed = devices.every((entry) => !entry.online) || ((power || multi) && !lit);
    const entry = entries[0]!;
    // A card that switches something on and off does that wherever it is
    // pressed, like a home app's tile; its icon and its menu still open it.
    const switchAll = (on: boolean) => {
        for (const item of devices) {
            if (controlReason(item, operate, t)) continue;
            if ((item.state === "on") !== on) onAct(item, on ? "turn-on" : "turn-off");
        }
    };
    const toggles = (power || multi) && devices.some((item) => !controlReason(item, operate, t));
    const press = toggles
        ? () => {
              if (busy === null) switchAll(!lit);
          }
        : () => onOpen(device);

    const actions: CardActions = {
        name: title,
        opens:
            devices.length > 1
                ? devices.map((item, index) => ({
                      id: item.id,
                      label: `${t("devicesView.open")} ${channels[index]}`,
                      run: () => onOpen(item)
                  }))
                : [{ id: device.id, label: t("devicesView.open"), run: () => onOpen(device) }],
        favorite,
        toggleFavorite: onFavorite
            ? () =>
                  onFavorite(
                      entries.map((item) => item.key),
                      !favorite
                  )
            : null,
        rooms: canManage ? (rooms ?? []) : null,
        roomId: device.roomId ?? null,
        assign: (roomId) => entries.forEach((item) => onAssign(item, roomId)),
        automation: canManage ? list.automationHref(entry, placeId) : null
    };
    const details = [
        // A compact card sits inside its room's card, which already names the room.
        compact ? null : device.zone,
        device.model,
        device.doorState === "none" ? null : kinds.doorText(device.doorState, t)
    ]
        .filter(Boolean)
        .join(" - ");

    const name = (
        <button
            type="button"
            onClick={press}
            title={title}
            aria-pressed={toggles ? lit : undefined}
            className={cn(
                "line-clamp-2 min-w-0 break-words text-start text-sm font-medium focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-ring",
                STRETCH,
                dimmed && "text-muted-foreground"
            )}
        >
            {title}
        </button>
    );
    const icon = (
        <CardIcon
            cardKey={entry.key}
            name={title}
            reorder={reorder}
            compact={compact}
            onOpen={() => onOpen(device)}
            opens={toggles}
            className={dimmed ? "text-muted-foreground" : "text-foreground"}
        >
            <DeviceIcon kind={device.kind} className={compact ? "size-5" : "size-6"} />
        </CardIcon>
    );
    const master = multi ? (
        <PowerButton
            className="relative z-10"
            on={lit}
            reason={
                devices.every((item) => controlReason(item, operate, t))
                    ? controlReason(device, operate, t)
                    : ""
            }
            label={
                grouped
                    ? t("deviceCards.allName", { name: title })
                    : t("devicePanel.switchName", { name: device.name })
            }
            onChange={switchAll}
        />
    ) : power ? (
        <DeviceSwitch
            round
            className="relative z-10"
            device={device}
            canControl={operate}
            busy={busy !== null}
            onAct={(action) => onAct(device, action)}
        />
    ) : measures ? (
        <span
            onClick={() => onOpen(device)}
            className={cn(
                ABOVE,
                "min-w-0 truncate text-end text-lg font-semibold tabular-nums",
                dimmed && "text-muted-foreground"
            )}
            title={kinds.badgeText(device, t)}
        >
            {kinds.badgeText(device, t)}
        </span>
    ) : null;

    return (
        <CardShell
            actions={actions}
            wide={multi || controls}
            compact={compact}
            cardKey={entry.key}
            group={reorder?.group}
            picked={picked}
        >
            {multi ? (
                <div className="flex min-w-0 items-center gap-3">
                    {icon}
                    <span className="flex min-w-0 flex-1 flex-col">{name}</span>
                    <span className="contents" data-quick-action="">
                        {master}
                    </span>
                </div>
            ) : (
                <>
                    <div className="flex min-w-0 items-start justify-between gap-2">
                        {icon}
                        <span className="contents" data-quick-action="">
                            {master}
                        </span>
                    </div>
                    {name}
                </>
            )}
            {multi && (
                <div className="flex flex-wrap gap-2" data-quick-action="">
                    {devices.map((item, index) => {
                        const on = item.online && item.state === "on";
                        return (
                            <Channel
                                key={item.id}
                                icon={Power}
                                label={grouped ? channels[index]! : kinds.kindText(item.kind, t)}
                                name={
                                    grouped
                                        ? t("devicePanel.switchName", { name: item.name })
                                        : t("deviceCards.channelName", {
                                              channel: kinds.kindText(item.kind, t),
                                              name: item.name
                                          })
                                }
                                on={on}
                                reason={controlReason(item, operate, t)}
                                onChange={(next) => onAct(item, next ? "turn-on" : "turn-off")}
                            />
                        );
                    })}
                    {backlight && (
                        <Channel
                            icon={Lightbulb}
                            label={t("deviceCards.backlight")}
                            name={t("deviceCards.channelName", {
                                channel: t("deviceCards.backlight"),
                                name: title
                            })}
                            on={device.online && device.switchSettings?.indicator !== "off"}
                            reason={controlReason(device, operate, t)}
                            onChange={(next) =>
                                onAct(device, "set-option", {
                                    action: "set-option",
                                    setting: "indicator",
                                    value: next ? "on" : "off"
                                })
                            }
                        />
                    )}
                </div>
            )}
            <div className="mt-auto flex min-w-0 items-end gap-2">
                <div
                    onClick={press}
                    className={cn(ABOVE, "flex min-w-0 flex-1 flex-col gap-1")}
                >
                    <span className="flex min-w-0 flex-wrap items-center gap-1">
                        {!multi && (!measures || !device.online) && (
                            <Badge
                                className={cn("max-w-full truncate", stateClass(device))}
                                title={kinds.badgeText(device, t)}
                            >
                                {kinds.badgeText(device, t)}
                            </Badge>
                        )}
                        <FilterChip air={device.air} />
                        <BatteryMeter device={device} />
                        {batteryLow(device) && (
                            <Badge
                                className="shrink-0 gap-1 border-danger-edge bg-danger-soft text-danger-ink"
                                title={t("devicesView.batteryLowTitle", {
                                    percent: batteryLine(device)
                                })}
                            >
                                <BatteryLow className="size-3 shrink-0" />
                                {t("power.labels.battery")}
                            </Badge>
                        )}
                        {device.placeId === null && (
                            <Badge className="shrink-0 border-border bg-muted text-muted-foreground">
                                {t("devicesView.notPlaced")}
                            </Badge>
                        )}
                    </span>
                    <span
                        className="min-w-0 truncate text-xs text-foreground-subtle"
                        title={details || undefined}
                    >
                        {details}
                        <DeviceFreshness
                            id={device.id}
                            online={device.online}
                            separated={details.length > 0}
                        />
                    </span>
                </div>
                <CardMenu actions={actions} />
            </div>
            {controls && (
                <div className="relative z-10 min-w-0 empty:hidden" data-quick-action="">
                    <SwitchShownElsewhere.Provider value={cards.hasPowerButton(device)}>
                        <DeviceControls
                            device={device}
                            canControl={canControl}
                            busy={busy}
                            onAct={(action, command) => onAct(device, action, command)}
                        />
                    </SwitchShownElsewhere.Provider>
                </div>
            )}
        </CardShell>
    );
}, sameCard);

/** One channel of a unit: its own small toggle, its name and where it is. */
function Channel({
    icon: Icon,
    label,
    name,
    on,
    reason,
    onChange
}: {
    icon: typeof Power;
    label: string;
    name: string;
    on: boolean;
    reason: string;
    onChange: (on: boolean) => void;
}) {
    const t = usePlacesT();
    return (
        <WithReason reason={reason} className="relative z-10 w-24 min-w-0">
            {(describedBy) => (
                <button
                    type="button"
                    role="switch"
                    aria-checked={on}
                    aria-label={name}
                    aria-describedby={describedBy}
                    disabled={reason !== ""}
                    onClick={() => onChange(!on)}
                    className="flex w-full min-w-0 flex-col items-center gap-0.5 rounded-xl p-2 text-center transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
                >
                    <Icon
                        className={cn(
                            "size-6 shrink-0",
                            on ? "text-primary" : "text-muted-foreground"
                        )}
                        aria-hidden="true"
                    />
                    <span
                        className="w-full truncate text-xs font-medium"
                        title={reason ? `${label} - ${reason}` : label}
                    >
                        {label}
                    </span>
                    <span className="text-xs text-muted-foreground">
                        {t(on ? "devices.states.on" : "devices.states.off")}
                    </span>
                </button>
            )}
        </WithReason>
    );
}

/**
 * When a device's state was last confirmed, beside it. A device that is not
 * answering says so in its badge, so this says nothing for it rather than the
 * same thing twice. Subscribed on its own, so the reads that confirm every
 * device move this line and leave the rest of the card alone.
 */
function DeviceFreshness({
    id,
    online,
    separated
}: {
    id: string;
    online: boolean;
    /** Whether something is printed before it on the line. */
    separated: boolean;
}) {
    const t = usePlacesT();
    const at = useSeenAt(id);
    if (!online || !at) return null;
    return (
        <span>
            {separated ? " - " : ""}
            {t("devicesView.updated")} <RelativeTime iso={at} formatStyle="narrow" />
        </span>
    );
}

const HARDWARE_ICONS = { camera: Video, ups: BatteryCharging, nas: HardDrive } as const;

/** A camera, UPS or NAS. Each opens its own screen. */
export function HardwareCard({
    entry,
    canManage,
    placeId,
    rooms,
    roomName,
    favorite,
    onFavorite,
    onAssign,
    reorder
}: CardProps & {
    entry: Extract<ListEntry, { type: "hardware" }>;
    roomName: string | undefined;
}) {
    const t = usePlacesT();
    const router = useRouter();
    const { hardware } = entry;
    const href = hardwareHref(hardware);
    const Icon = HARDWARE_ICONS[hardware.kind];
    const details = [hardware.model, roomName].filter(Boolean).join(" - ");
    const open = () => {
        if (href) router.push(href);
    };
    const kind = t(`devicesView.kinds.${hardware.kind}`);
    const actions: CardActions = {
        name: hardware.name,
        opens: [{ id: hardware.id, label: t("devicesView.open"), run: open }],
        favorite,
        toggleFavorite: onFavorite ? () => onFavorite([entry.key], !favorite) : null,
        rooms: hardware.canArrange ? (rooms ?? []) : null,
        roomId: hardware.roomId,
        assign: (roomId) => onAssign(entry, roomId),
        automation: canManage ? list.automationHref(entry, placeId) : null
    };
    const nameClass = "line-clamp-2 min-w-0 break-words text-sm font-medium";
    return (
        <CardShell actions={actions} wide={false} cardKey={entry.key}>
            <CardIcon cardKey={entry.key} name={hardware.name} reorder={reorder} onOpen={open}>
                <Icon className="size-6" />
            </CardIcon>
            {href ? (
                <Link href={href} title={hardware.name} className={cn(nameClass, STRETCH)}>
                    {hardware.name}
                </Link>
            ) : (
                <span title={hardware.name} className={nameClass}>
                    {hardware.name}
                </span>
            )}
            <div className="mt-auto flex min-w-0 items-end gap-2">
                <div
                    onClick={open}
                    className={cn(href && ABOVE, "flex min-w-0 flex-1 flex-col items-start gap-1")}
                >
                    <Badge
                        className="max-w-full truncate border-border bg-muted text-muted-foreground"
                        title={kind}
                    >
                        {kind}
                    </Badge>
                    {details && (
                        <span
                            className="max-w-full truncate text-xs text-foreground-subtle"
                            title={details}
                        >
                            {details}
                        </span>
                    )}
                </div>
                <CardMenu actions={actions} />
            </div>
        </CardShell>
    );
}

/** What a card's menu offers, the same behind the three dots and a right-click. */
interface CardActions {
    readonly name: string;
    readonly opens: readonly { id: string; label: string; run: () => void }[];
    readonly favorite: boolean;
    /** Null where favorites are not kept here. */
    readonly toggleFavorite: (() => void) | null;
    /** The rooms it can be moved to; null where this reader may not move it. */
    readonly rooms: readonly RoomView[] | null;
    readonly roomId: string | null;
    readonly assign: (roomId: string | null) => void;
    readonly automation: string | null;
}

/** The pieces of one menu kind, so the dots and the right-click draw the same
 *  items from one list. */
interface MenuParts {
    Item: ComponentType<{
        onSelect?: (event: Event) => void;
        disabled?: boolean;
        role?: string;
        "aria-checked"?: boolean;
        children?: ReactNode;
    }>;
    Sub: ComponentType<{ children?: ReactNode }>;
    SubTrigger: ComponentType<{ children?: ReactNode }>;
    SubContent: ComponentType<{ children?: ReactNode }>;
    Separator: ComponentType;
}

const DROPDOWN_PARTS: MenuParts = {
    Item: DropdownMenuItem,
    Sub: DropdownMenuSub,
    SubTrigger: DropdownMenuSubTrigger,
    SubContent: DropdownMenuSubContent,
    Separator: DropdownMenuSeparator
};

const CONTEXT_PARTS: MenuParts = {
    Item: ContextMenuItem,
    Sub: ContextMenuSub,
    SubTrigger: ContextMenuSubTrigger,
    SubContent: ContextMenuSubContent,
    Separator: ContextMenuSeparator
};

function CardMenuItems({ actions, parts }: { actions: CardActions; parts: MenuParts }) {
    const t = usePlacesT();
    const router = useRouter();
    const { Item, Sub, SubTrigger, SubContent, Separator } = parts;
    const room = (id: string | null, label: string) => (
        <Item
            key={id ?? ""}
            role="menuitemradio"
            aria-checked={actions.roomId === id}
            onSelect={() => actions.assign(id)}
        >
            <Check className={cn("size-4 shrink-0", actions.roomId === id ? "" : "opacity-0")} />
            <span className="min-w-0 truncate" title={label}>
                {label}
            </span>
        </Item>
    );
    return (
        <>
            {actions.opens.map((open) => (
                <Item key={open.id} onSelect={open.run}>
                    <Eye className="size-4 shrink-0" />
                    <span className="min-w-0 truncate" title={open.label}>
                        {open.label}
                    </span>
                </Item>
            ))}
            {actions.toggleFavorite && (
                <Item onSelect={actions.toggleFavorite}>
                    <Star className={cn("size-4 shrink-0", actions.favorite && "fill-current")} />
                    {actions.favorite ? t("deviceCards.removeFavorite") : t("deviceCards.addFavorite")}
                </Item>
            )}
            {actions.rooms !== null || actions.automation !== null ? <Separator /> : null}
            {actions.rooms !== null && (
                <Sub>
                    <SubTrigger>
                        <DoorOpen className="size-4 shrink-0" />
                        {t("devicesView.moveToRoom")}
                    </SubTrigger>
                    <SubContent>
                        {room(null, t("devicesView.noRoom"))}
                        {actions.rooms.length > 0 ? <Separator /> : null}
                        {actions.rooms.map((entry) => room(entry.id, entry.name))}
                    </SubContent>
                </Sub>
            )}
            {actions.automation !== null && (
                <Item onSelect={() => router.push(actions.automation as string)}>
                    <Workflow className="size-4 shrink-0" />
                    {t("devicesView.createAutomation")}
                </Item>
            )}
        </>
    );
}

/** The three dots of a card. */
function CardMenu({ actions }: { actions: CardActions }) {
    const t = usePlacesT();
    const label = t("devicesView.moreFor", { name: actions.name });
    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <Button
                    variant="ghost"
                    size="icon"
                    className="relative z-10 -mb-2 -me-2 size-11 shrink-0"
                    aria-label={label}
                    title={label}
                >
                    <MoreHorizontal className="size-4 shrink-0" />
                </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
                <CardMenuItems actions={actions} parts={DROPDOWN_PARTS} />
            </DropdownMenuContent>
        </DropdownMenu>
    );
}

/** A card's icon, which is also what it is dragged by. */
function CardIcon({
    cardKey,
    name,
    reorder,
    compact,
    onOpen,
    opens,
    className,
    children
}: {
    cardKey: string;
    name: string;
    reorder: CardReorder | undefined;
    compact?: boolean;
    onOpen: () => void;
    /** The rest of the card switches it, so the icon is what opens it. */
    opens?: boolean;
    className?: string;
    children: ReactNode;
}) {
    const t = usePlacesT();
    const box = cn(compact ? "size-9" : "size-11", "shrink-0 rounded-xl bg-muted", className);
    if (!reorder && opens)
        return (
            <button
                type="button"
                onClick={onOpen}
                aria-label={t("deviceCards.openName", { name })}
                title={t("deviceCards.openName", { name })}
                className={cn(
                    "relative z-10 inline-flex items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    box
                )}
            >
                {children}
            </button>
        );
    if (!reorder)
        return (
            <span className={cn("inline-flex items-center justify-center", box)}>{children}</span>
        );
    return (
        <ReorderHandle
            group={reorder.group ?? CARD_GROUP}
            id={cardKey}
            label={t(opens ? "deviceCards.openOrMove" : "quickActions.reorder", { name })}
            onMove={(delta) => reorder.move(cardKey, delta)}
            onDrop={(to) => reorder.drop(cardKey, to)}
            onActivate={onOpen}
            className={cn("z-10", box)}
        >
            {children}
        </ReorderHandle>
    );
}

/** A card that also answers a right-click with the same menu as its dots. */
function CardShell({
    actions,
    wide,
    compact,
    cardKey,
    group = CARD_GROUP,
    picked,
    children
}: {
    actions: CardActions;
    wide: boolean;
    compact?: boolean;
    cardKey: string;
    group?: string;
    picked?: boolean;
    children: ReactNode;
}) {
    return (
        <ContextMenu>
            <ContextMenuTrigger asChild>
                <li
                    {...reorderItem(group, cardKey)}
                    className={cn(
                        compact ? COMPACT_CARD_CLASS : CARD_CLASS,
                        REORDER_ITEM_CLASS,
                        wide && "col-span-2",
                        picked && "ring-2 ring-primary"
                    )}
                >
                    {children}
                </li>
            </ContextMenuTrigger>
            <ContextMenuContent>
                <CardMenuItems actions={actions} parts={CONTEXT_PARTS} />
            </ContextMenuContent>
        </ContextMenu>
    );
}
