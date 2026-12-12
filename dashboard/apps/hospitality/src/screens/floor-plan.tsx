"use client";

/**
 * The floor of a room as a drawing: every table in its shape and size with
 * its chairs around it, colored and marked by state (free, seated, not sent,
 * waiting on the kitchen, served, bill asked, paying), with the minutes since
 * the last thing happened, the covers, the waiter and the running total. One
 * SVG scaled to the space it has, so a handheld and a wall tablet draw the
 * same plan crisply; zoom in and out or fit it back.
 *
 * Fast with a hundred tables: each table is a memoized group redrawn only when
 * its own order changes, and one timer per plan moves the clocks.
 */

import { randomUuid } from "@polaris/core/random-uuid";
import { TOUCH, WIDE, WIDE_ICON } from "./touch";
import { useMoney } from "./menu-screen";
import { useHospitalityT } from "./i18n";
import { useHospitalityFormat } from "./format";
import { TABLE_SHAPES } from "../model/order-schemas";
import { Button, Input, Select, cn } from "@polaris/ui";
import type { OrderView, RoomView, TableView } from "../lib/orders";
import {
    memo,
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
    type MouseEvent as ReactMouseEvent,
    type PointerEvent as ReactPointerEvent,
    type ReactNode,
    type RefObject
} from "react";
import {
    chairsOf,
    lastActivity,
    minutesSince,
    servedByOthers,
    snap,
    tableState,
    type TableState
} from "../model/floor";
import { tableFound } from "../model/floor-search";
import {
    clip,
    dragTo,
    editorBox,
    fitLabel,
    freeSpot,
    overlaps,
    planLayout,
    pointerUnits,
    spreadTables,
    type LabelRow
} from "../model/floor-layout";
import {
    Armchair,
    BellRing,
    SprayCan,
    ChefHat,
    Shrink,
    ChevronRight,
    CreditCard,
    Hourglass,
    Maximize,
    Minus,
    Plus,
    Receipt,
    Save,
    Trash2,
    Users,
    UtensilsCrossed,
    X,
    ZoomIn,
    ZoomOut,
    type LucideIcon
} from "lucide-react";

const STATE_STYLE: Record<
    TableState,
    { readonly table: string; readonly chair: string; readonly icon: LucideIcon }
> = {
    // One hue per step of the service, opaque so it stays clean on both themes:
    // waiting (amber), with the kitchen (blue), served (green), bill (violet),
    // paying (fuchsia). Chairs stay neutral - a seat taken is ink, not more
    // color - so the state is read from the table alone. The state is always
    // paired with its own icon too, so color is never the only cue.
    free: {
        table: "fill-background stroke-foreground/40",
        chair: "fill-foreground/45 stroke-foreground/45",
        icon: Armchair
    },
    dirty: {
        table: "fill-stone-200 stroke-stone-500 dark:fill-stone-500/30 dark:stroke-stone-400",
        chair: "fill-foreground/45 stroke-foreground/45",
        icon: SprayCan
    },
    seated: {
        table: "fill-sky-100 stroke-sky-600 dark:fill-sky-500/25 dark:stroke-sky-400",
        chair: "fill-foreground/45 stroke-foreground/45",
        icon: Users
    },
    pending: {
        table: "fill-amber-100 stroke-amber-500 dark:fill-amber-400/25 dark:stroke-amber-400",
        chair: "fill-foreground/45 stroke-foreground/45",
        icon: Hourglass
    },
    kitchen: {
        table: "fill-blue-100 stroke-blue-600 dark:fill-blue-500/25 dark:stroke-blue-400",
        chair: "fill-foreground/45 stroke-foreground/45",
        icon: ChefHat
    },
    served: {
        table: "fill-emerald-100 stroke-emerald-600 dark:fill-emerald-500/25 dark:stroke-emerald-400",
        chair: "fill-foreground/45 stroke-foreground/45",
        icon: UtensilsCrossed
    },
    billed: {
        table: "fill-violet-100 stroke-violet-600 dark:fill-violet-500/30 dark:stroke-violet-400",
        chair: "fill-foreground/45 stroke-foreground/45",
        icon: Receipt
    },
    paying: {
        table: "fill-fuchsia-100 stroke-fuchsia-600 dark:fill-fuchsia-500/30 dark:stroke-fuchsia-400",
        chair: "fill-foreground/45 stroke-foreground/45",
        icon: CreditCard
    }
};

type Box = Pick<TableView, "x" | "y" | "width" | "height" | "shape">;

/** Shape outline of a table in grid units. */
function TableShape({ table, className }: { table: Box; className: string }) {
    if (table.shape === "round") {
        return (
            <ellipse
                data-shape="round"
                className={className}
                cx={table.x + table.width / 2}
                cy={table.y + table.height / 2}
                rx={table.width / 2}
                ry={table.height / 2}
                strokeWidth={0.1}
            />
        );
    }
    return (
        <rect
            data-shape="rect"
            className={className}
            x={table.x}
            y={table.y}
            width={table.width}
            height={table.height}
            rx={0.25}
            strokeWidth={0.1}
        />
    );
}

const TableMark = memo(function TableMark(props: {
    table: TableView;
    order: OrderView | undefined;
    now: number;
    basic: boolean;
    selected: boolean;
    money: (cents: number) => string;
    onPick: (id: string) => void;
    /** A long press: the table's one quick action (clean it, close an empty check). */
    onLongPress: (id: string) => void;
    /** "My tables" is on and someone else serves this one. */
    dimmed?: boolean;
    /** A guest at it is waiting: a round to accept, a call for the waiter or the bill. */
    guest?: boolean;
}) {
    const t = useHospitalityT();
    const format = useHospitalityFormat();
    const { table, order } = props;
    // A free table held for a booking says for whom and when.
    const booking = !order && table.booking ? table.booking : null;
    const press = useRef<{ timer: ReturnType<typeof setTimeout> | null; fired: boolean }>({
        timer: null,
        fired: false
    });
    const cancelPress = () => {
        if (press.current.timer) clearTimeout(press.current.timer);
        press.current.timer = null;
    };
    const state = tableState(order, table);
    const style = STATE_STYLE[state];
    const Icon = style.icon;
    const covers = order?.covers ?? 0;
    const minutes = order
        ? minutesSince(lastActivity(order), props.now)
        : table.dirtySince
          ? minutesSince(Date.parse(table.dirtySince), props.now)
          : null;
    const chairs = chairsOf(table);
    const late = minutes !== null && minutes >= 20 && state !== "served";
    const minutesText = minutes !== null ? t("floor.minutes", { count: minutes }) : null;
    const rows: LabelRow[] = [
        { key: "name", text: table.name, size: props.basic ? 0.75 : 0.6, bold: true, icon: 0.9 }
    ];
    if (order)
        rows.push({
            key: "total",
            text: props.money(order.totals.total),
            size: props.basic ? 0.5 : 0.42,
            minSize: 0.3
        });
    if (booking)
        rows.push({
            key: "booking",
            text: `${format.time(booking.at)} ${booking.name} (${booking.partySize})`,
            short: format.time(booking.at),
            size: props.basic ? 0.45 : 0.38
        });
    if (minutesText)
        rows.push({
            key: "minutes",
            text:
                !props.basic && order?.waiterName
                    ? `${minutesText} - ${order.waiterName}`
                    : minutesText,
            short: minutesText,
            size: 0.36,
            minSize: 0.3
        });
    const fitted = fitLabel(table, rows);
    const label = [
        `${t("floor.table")} ${table.name}`,
        t(`floor.state.${state}`),
        t("floor.seats", { count: table.seats }),
        order ? t("floor.covers", { count: covers }) : null,
        order?.waiterName || null,
        booking
            ? t("floor.booked", {
                  time: format.time(booking.at),
                  name: booking.name,
                  count: booking.partySize
              })
            : null,
        order ? props.money(order.totals.total) : null,
        minutes !== null ? t("floor.minutes", { count: minutes }) : null,
        props.guest ? t("selfOrder.floorBadge") : null
    ]
        .filter(Boolean)
        .join(", ");
    return (
        <g
            role="button"
            tabIndex={0}
            data-hospitality-table={table.id}
            aria-label={label}
            className={
                props.dimmed
                    ? "cursor-pointer opacity-30 outline-none"
                    : "cursor-pointer outline-none"
            }
            onPointerDown={() => {
                cancelPress();
                press.current.fired = false;
                press.current.timer = setTimeout(() => {
                    press.current.fired = true;
                    props.onLongPress(table.id);
                }, 600);
            }}
            onPointerUp={cancelPress}
            onPointerLeave={cancelPress}
            onPointerCancel={cancelPress}
            onContextMenu={(e) => e.preventDefault()}
            onClick={() => {
                // The press already did its action: the tap that ends it opens nothing.
                if (press.current.fired) return void (press.current.fired = false);
                props.onPick(table.id);
            }}
            onKeyDown={(e) => {
                if (e.key !== "Enter" && e.key !== " ") return;
                e.preventDefault();
                props.onPick(table.id);
            }}
        >
            <title>{label}</title>
            {chairs.map((c, i) => (
                // Chairs with someone on them (covers) are filled, the rest outlined.
                <circle
                    key={i}
                    cx={c.cx}
                    cy={c.cy}
                    r={0.28}
                    strokeWidth={0.06}
                    className={i < covers ? style.chair : "fill-background stroke-foreground/30"}
                />
            ))}
            {props.selected ? (
                <TableShape
                    table={{
                        ...table,
                        x: table.x - 0.18,
                        y: table.y - 0.18,
                        width: table.width + 0.36,
                        height: table.height + 0.36
                    }}
                    className="fill-none stroke-primary"
                />
            ) : null}
            <TableShape table={table} className={style.table} />
            {late ? (
                table.shape === "round" ? (
                    <ellipse
                        cx={table.x + table.width / 2}
                        cy={table.y + table.height / 2}
                        rx={table.width / 2 - 0.1}
                        ry={table.height / 2 - 0.1}
                        strokeWidth={0.08}
                        className="pointer-events-none fill-none stroke-red-600 dark:stroke-red-400"
                    />
                ) : (
                    <rect
                        x={table.x + 0.1}
                        y={table.y + 0.1}
                        width={table.width - 0.2}
                        height={table.height - 0.2}
                        rx={0.18}
                        strokeWidth={0.08}
                        className="pointer-events-none fill-none stroke-red-600 dark:stroke-red-400"
                    />
                )
            ) : null}
            {fitted.map((row) => (
                <g key={row.key} data-label-row={row.key}>
                    {row.iconSize > 0 ? (
                        <Icon
                            x={row.left}
                            y={row.y - row.size * 0.92 + (row.size * 1.2 - row.iconSize) / 2}
                            width={row.iconSize}
                            height={row.iconSize}
                            strokeWidth={2.4}
                            className="text-foreground"
                            aria-hidden
                        />
                    ) : null}
                    <text
                        x={
                            row.iconSize > 0
                                ? row.left + row.iconSize + row.size * 0.15
                                : table.x + table.width / 2
                        }
                        y={row.y}
                        textAnchor={row.iconSize > 0 ? "start" : "middle"}
                        fontSize={row.size}
                        className={cn(
                            "tabular-nums",
                            row.bold && "font-semibold",
                            row.key === "booking"
                                ? "fill-sky-800 font-semibold dark:fill-sky-300"
                                : row.key === "minutes" && late
                                  ? "fill-red-700 font-semibold dark:fill-red-400"
                                  : "fill-foreground"
                        )}
                    >
                        {row.text}
                    </text>
                </g>
            ))}
            {props.guest ? (
                <g data-guest-waiting className="pointer-events-none">
                    <circle
                        cx={table.x + table.width}
                        cy={table.y}
                        r={0.42}
                        className="fill-amber-500 stroke-background"
                        strokeWidth={0.08}
                    />
                    <BellRing
                        x={table.x + table.width - 0.26}
                        y={table.y - 0.26}
                        width={0.52}
                        height={0.52}
                        strokeWidth={2.6}
                        className="text-white"
                        aria-hidden
                    />
                </g>
            ) : null}
        </g>
    );
});

const ZOOM_MAX = 4;

/** The zoom this device last used on a room (1: fit), kept in this browser only. */
function useRoomZoom(roomId: string): [number, (zoom: number) => void] {
    const key = `hospitality.floor.zoom.${roomId}`;
    const read = useCallback(() => {
        try {
            const stored = Number(localStorage.getItem(key));
            return Number.isFinite(stored) && stored >= 1 && stored <= ZOOM_MAX ? stored : 1;
        } catch {
            return 1;
        }
    }, [key]);
    const [zoom, setZoomState] = useState(1);
    useEffect(() => setZoomState(read()), [read]);
    const setZoom = useCallback(
        (next: number) => {
            const clamped = Math.min(ZOOM_MAX, Math.max(1, next));
            setZoomState(clamped);
            try {
                localStorage.setItem(key, String(clamped));
            } catch {
                // Storage off (a private window): the zoom just is not remembered.
            }
        },
        [key]
    );
    return [zoom, setZoom];
}

/**
 * Pinch and ctrl + wheel zoom the plan; a mouse drag on the plan pans it (a
 * finger scrolls it natively). A drag never ends as a tap on a table.
 */
function usePanZoom(
    frame: RefObject<HTMLDivElement | null>,
    zoom: number,
    setZoom: (zoom: number) => void
) {
    const zoomRef = useRef(zoom);
    zoomRef.current = zoom;
    const pointers = useRef(new Map<number, { x: number; y: number }>());
    const pinch = useRef<{ distance: number; zoom: number } | null>(null);
    const pan = useRef<{ x: number; y: number; left: number; top: number; moved: boolean } | null>(
        null
    );
    const dragged = useRef(false);
    useEffect(() => {
        const node = frame.current;
        if (!node) return;
        // Not passive: ctrl + wheel would otherwise zoom the whole page.
        const wheel = (e: WheelEvent) => {
            if (!e.ctrlKey) return;
            e.preventDefault();
            setZoom(zoomRef.current * (e.deltaY < 0 ? 1.1 : 1 / 1.1));
        };
        node.addEventListener("wheel", wheel, { passive: false });
        return () => node.removeEventListener("wheel", wheel);
    }, [frame, setZoom]);
    const spread = () => {
        const [a, b] = [...pointers.current.values()];
        return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
    };
    return {
        onPointerDown: (e: ReactPointerEvent<HTMLDivElement>) => {
            pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
            dragged.current = false;
            if (pointers.current.size === 2)
                pinch.current = { distance: spread(), zoom: zoomRef.current };
            else if (e.pointerType === "mouse" && frame.current)
                pan.current = {
                    x: e.clientX,
                    y: e.clientY,
                    left: frame.current.scrollLeft,
                    top: frame.current.scrollTop,
                    moved: false
                };
        },
        onPointerMove: (e: ReactPointerEvent<HTMLDivElement>) => {
            if (!pointers.current.has(e.pointerId)) return;
            pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
            const p = pinch.current;
            if (p && pointers.current.size === 2 && p.distance > 0) {
                dragged.current = true;
                setZoom(p.zoom * (spread() / p.distance));
                return;
            }
            const d = pan.current;
            if (d && frame.current) {
                const dx = e.clientX - d.x;
                const dy = e.clientY - d.y;
                if (!d.moved && Math.hypot(dx, dy) < 6) return;
                d.moved = true;
                dragged.current = true;
                frame.current.scrollLeft = d.left - dx;
                frame.current.scrollTop = d.top - dy;
            }
        },
        onPointerUp: (e: ReactPointerEvent<HTMLDivElement>) => {
            pointers.current.delete(e.pointerId);
            if (pointers.current.size < 2) pinch.current = null;
            pan.current = null;
        },
        onPointerCancel: (e: ReactPointerEvent<HTMLDivElement>) => {
            pointers.current.delete(e.pointerId);
            pinch.current = null;
            pan.current = null;
        },
        // A pan or a pinch that ends over a table does not open it.
        onClickCapture: (e: ReactMouseEvent<HTMLDivElement>) => {
            if (!dragged.current) return;
            dragged.current = false;
            e.stopPropagation();
            e.preventDefault();
        }
    };
}

/** Zoom buttons beside a plan's tools; "fit" puts the whole room back on screen. */
function ZoomBar({
    zoom,
    setZoom,
    children
}: {
    zoom: number;
    setZoom: (z: number) => void;
    children?: ReactNode;
}) {
    const t = useHospitalityT();
    return (
        <div className="flex min-w-0 flex-wrap items-center gap-2">
            {children}
            <div className="ms-auto flex min-w-0 max-w-full flex-wrap items-center justify-end gap-1">
                <Button
                    className={cn(TOUCH, WIDE_ICON)}
                    variant="outline"
                    size="icon"
                    aria-label={t("floor.zoomOut")}
                    title={t("floor.zoomOut")}
                    disabled={zoom <= 1}
                    onClick={() => setZoom(Math.max(1, zoom / 1.25))}
                >
                    <ZoomOut aria-hidden />
                </Button>
                <Button className={cn(TOUCH, WIDE)} variant="outline" onClick={() => setZoom(1)}>
                    <Maximize aria-hidden /> {t("floor.fit")}
                </Button>
                <Button
                    className={cn(TOUCH, WIDE_ICON)}
                    variant="outline"
                    size="icon"
                    aria-label={t("floor.zoomIn")}
                    title={t("floor.zoomIn")}
                    disabled={zoom >= ZOOM_MAX}
                    onClick={() => setZoom(Math.min(ZOOM_MAX, zoom * 1.25))}
                >
                    <ZoomIn aria-hidden />
                </Button>
            </div>
        </div>
    );
}

/**
 * The one-tap actions a room offers on its floor: every table left to clean
 * (Clean), and every check with nothing ordered and nothing paid (Close).
 */
export interface QuickAction {
    readonly table: TableView;
    /** The empty check to close; absent for a table to clean. */
    readonly order: OrderView | undefined;
    readonly kind: "clean" | "close";
}

/**
 * A row of buttons that scrolls sideways. While some are out of view the
 * visible edge fades and an arrow says there are more (and scrolls to them),
 * so the last tables to clean are not missed for being off screen.
 */
export function ScrollRow(props: { label: string; moreLabel: string; children: ReactNode }) {
    const row = useRef<HTMLDivElement>(null);
    const [more, setMore] = useState(false);
    useEffect(() => {
        const el = row.current;
        if (!el) return;
        const check = () => setMore(el.scrollLeft + el.clientWidth < el.scrollWidth - 1);
        check();
        el.addEventListener("scroll", check, { passive: true });
        const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(check);
        observer?.observe(el);
        return () => {
            el.removeEventListener("scroll", check);
            observer?.disconnect();
        };
    }, [props.children]);
    return (
        <div className="flex min-w-0 items-center gap-1">
            <div
                ref={row}
                className={cn(
                    "flex min-w-0 flex-1 gap-2 overflow-x-auto",
                    more && "[mask-image:linear-gradient(to_right,black_80%,transparent)]"
                )}
                role="group"
                aria-label={props.label}
            >
                {props.children}
            </div>
            {more ? (
                <Button
                    variant="ghost"
                    className={cn("shrink-0", TOUCH)}
                    aria-label={props.moreLabel}
                    title={props.moreLabel}
                    onClick={() =>
                        row.current?.scrollBy({
                            left: row.current.clientWidth * 0.8,
                            behavior: "smooth"
                        })
                    }
                >
                    <ChevronRight aria-hidden />
                </Button>
            ) : null}
        </div>
    );
}

export function quickActions(
    tables: readonly TableView[],
    byTable: ReadonlyMap<string | null, OrderView>
): QuickAction[] {
    return tables.flatMap((x): QuickAction[] => {
        const order = byTable.get(x.id);
        const state = tableState(order, x);
        if (state === "dirty") return [{ table: x, order: undefined, kind: "clean" }];
        if (order && state === "seated" && order.paid === 0)
            return [{ table: x, order, kind: "close" }];
        return [];
    });
}

/** The live plan: fits the room to the screen, zooms, and opens a table on tap. */
export function FloorPlan(props: {
    currency: string;
    room: RoomView;
    byTable: Map<string | null, OrderView>;
    basic: boolean;
    selected: string | null;
    onPick: (id: string) => void;
    onClean: (tableId: string) => void;
    onCloseEmpty: (order: OrderView) => void;
    /** "My tables": the signed-in waiter's id; tables others serve step back. */
    mine?: string | null;
    /** Tables where a guest waits on the staff (self-order). */
    guest?: ReadonlySet<string>;
    /** What the floor search holds: tables it does not find step back. */
    query?: string;
}) {
    const t = useHospitalityT();
    const money = useMoney(props.currency);
    const [zoom, setZoom] = useRoomZoom(props.room.id);
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), 30_000);
        return () => clearInterval(timer);
    }, []);
    // The space the plan has, so a crowded room scrolls at a tappable size instead of shrinking.
    const frame = useRef<HTMLDivElement>(null);
    const [space, setSpace] = useState<{ width: number; height: number } | null>(null);
    useEffect(() => {
        const node = frame.current;
        if (!node || typeof ResizeObserver === "undefined") return;
        const observer = new ResizeObserver(() =>
            setSpace({ width: node.clientWidth, height: node.clientHeight })
        );
        observer.observe(node);
        return () => observer.disconnect();
    }, []);
    // Tables spread so no two (with their chairs) meet, fitted to the space at this zoom.
    const layout = useMemo(
        () => planLayout(props.room.tables, space, zoom),
        [props.room.tables, space, zoom]
    );
    const { box, scale } = layout;
    const gestures = usePanZoom(frame, zoom, setZoom);
    const counts = useMemo(() => {
        let free = 0;
        let covers = 0;
        for (const x of props.room.tables) {
            const order = props.byTable.get(x.id);
            if (order) covers += order.covers;
            else free++;
        }
        return { free, covers };
    }, [props.room.tables, props.byTable]);
    // The floor's quick actions, as big buttons over the plan: what to clean, what to close.
    const quick = useMemo(
        () => quickActions(props.room.tables, props.byTable),
        [props.room.tables, props.byTable]
    );
    const longPress = (id: string) => {
        const action = quick.find((q) => q.table.id === id);
        if (action?.kind === "clean") props.onClean(id);
        else if (action?.order) props.onCloseEmpty(action.order);
        else props.onPick(id);
    };
    return (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
            <ZoomBar zoom={zoom} setZoom={setZoom}>
                <span
                    className="min-w-0 truncate text-sm text-muted-foreground 2xl:text-base"
                    title={t("floor.tapHint")}
                >
                    {/* An empty floor says what to do with it; once checks are open, the count is what is read. */}
                    {props.byTable.size === 0
                        ? t("floor.tapHint")
                        : t("floor.summary", { free: counts.free, covers: counts.covers })}
                </span>
            </ZoomBar>
            {quick.length > 0 ? (
                <ScrollRow label={t("floor.quick")} moreLabel={t("floor.moreQuick")}>
                    {quick.map((q) => {
                        const label = t(
                            q.kind === "clean" ? "floor.cleanTable" : "floor.closeTable",
                            { name: q.table.name }
                        );
                        return (
                            <Button
                                key={q.table.id}
                                className={`shrink-0 ${TOUCH} ${WIDE}`}
                                variant="outline"
                                title={label}
                                onClick={() =>
                                    q.order
                                        ? props.onCloseEmpty(q.order)
                                        : props.onClean(q.table.id)
                                }
                            >
                                {q.kind === "clean" ? <SprayCan aria-hidden /> : <X aria-hidden />}
                                <span className="max-w-40 truncate">{label}</span>
                            </Button>
                        );
                    })}
                </ScrollRow>
            ) : null}
            <div
                ref={frame}
                {...gestures}
                data-primary-action
                className="flex min-h-60 min-w-0 flex-1 touch-pan-x touch-pan-y overflow-auto rounded-lg border bg-background"
            >
                <svg
                    viewBox={`${box.x} ${box.y} ${box.width} ${box.height}`}
                    preserveAspectRatio="xMidYMid meet"
                    className={cn(
                        "m-auto block shrink-0 touch-manipulation select-none",
                        !scale && "h-full w-full"
                    )}
                    style={
                        scale ? { width: box.width * scale, height: box.height * scale } : undefined
                    }
                    role="group"
                    aria-label={props.room.name}
                >
                    {layout.tables.map((x) => (
                        <TableMark
                            key={x.id}
                            table={x}
                            order={props.byTable.get(x.id)}
                            now={now}
                            basic={props.basic}
                            selected={props.selected === x.id}
                            money={money}
                            onPick={props.onPick}
                            onLongPress={longPress}
                            dimmed={
                                servedByOthers(props.byTable.get(x.id), props.mine) ||
                                !tableFound(props.query ?? "", x, props.byTable.get(x.id))
                            }
                            guest={props.guest?.has(x.id) ?? false}
                        />
                    ))}
                </svg>
            </div>
            <ul
                className="flex min-w-0 flex-wrap gap-x-3 gap-y-1 text-xs text-foreground 2xl:gap-x-5 2xl:text-sm"
                aria-label={t("floor.legend")}
            >
                {(Object.keys(STATE_STYLE) as TableState[]).map((s) => {
                    const Icon = STATE_STYLE[s].icon;
                    return (
                        <li key={s} className="flex items-center gap-1">
                            <svg
                                viewBox="0 0 1 1"
                                className="size-3 shrink-0 2xl:size-4"
                                aria-hidden
                            >
                                <rect
                                    width={1}
                                    height={1}
                                    rx={0.2}
                                    className={STATE_STYLE[s].table}
                                    strokeWidth={0.15}
                                />
                            </svg>
                            <Icon className="size-3.5 shrink-0 2xl:size-5" aria-hidden />
                            {t(`floor.state.${s}`)}
                        </li>
                    );
                })}
            </ul>
        </div>
    );
}

export type FloorDraft = Omit<TableView, "id" | "roomId" | "dirtySince"> & { id: string | null };
type Draft = FloorDraft & { key: string };

/** The size a shape starts at, in grid units. */
const SIZES: Record<string, readonly [number, number]> = {
    square: [2, 2],
    round: [2, 2],
    long: [4, 2]
};

/**
 * Drag tables into place with a finger or a mouse (snapped to half a unit),
 * add, reshape, resize, rename, set the chairs; Save writes the whole room. A
 * table goes where it is let go: it only slides when it would stand on another
 * table. Chairs that meet are allowed (the live plan spaces those tables out
 * by the same factor, keeping the arrangement). Dragging the empty floor
 * scrolls it, with a finger as well as a mouse.
 */
export function FloorEditor(props: {
    room: RoomView;
    onSave: (name: string, tables: FloorDraft[]) => void;
}) {
    const t = useHospitalityT();
    const format = useHospitalityFormat();
    const [name, setName] = useState(props.room.name);
    const [tables, setTables] = useState<Draft[]>(() =>
        props.room.tables.map((x) => ({ ...x, key: x.id }))
    );
    const [picked, setPicked] = useState<string | null>(null);
    const [zoom, setZoom] = useState(1);
    const drag = useRef<{ key: string; dx: number; dy: number } | null>(null);
    const [dragging, setDragging] = useState(false);
    const pan = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
    const svg = useRef<SVGSVGElement>(null);
    const frame = useRef<HTMLDivElement>(null);
    // The floor drawn: fixed while a table is dragged, so the drawing never
    // rescales under the finger; it grows once the table is let go near an edge.
    const [box, setBox] = useState(() => editorBox(props.room.tables));
    useEffect(() => {
        if (dragging) return;
        setBox((current) => {
            const next = editorBox(tables, current);
            return next.width === current.width && next.height === current.height ? current : next;
        });
    }, [tables, dragging]);
    const update = (key: string, patch: Partial<Draft>) =>
        setTables((all) => all.map((x) => (x.key === key ? { ...x, ...patch } : x)));
    /** A change that makes a table bigger (or moves it): only when it would stand on another does it slide to the nearest clear spot. */
    const settle = (key: string, patch: Partial<Draft> = {}) =>
        setTables((all) => {
            const table = all.find((x) => x.key === key);
            if (!table) return all;
            const next = { ...table, ...patch };
            const spot = freeSpot(
                next,
                all.filter((x) => x.key !== key)
            );
            return all.map((x) => (x.key === key ? { ...next, ...spot } : x));
        });
    const clashing = useMemo(
        () =>
            new Set(
                overlaps(tables)
                    .flat()
                    .map((i) => tables[i]!.key)
            ),
        [tables]
    );
    const spaceOut = () =>
        setTables((all) => {
            const spread = spreadTables(all).map((x) => ({ ...x, x: snap(x.x), y: snap(x.y) }));
            // Snapping can bring two back together: each then slides to a clear spot.
            const placed: Draft[] = [];
            for (const x of spread) placed.push({ ...x, ...freeSpot(x, placed) });
            return placed;
        });
    const current = tables.find((x) => x.key === picked) ?? null;
    const trimmed = name.trim();
    const blocked =
        clashing.size > 0 ? t("floor.overlap") : trimmed ? null : t("floor.roomNameRequired");

    const addTable = () => {
        const key = randomUuid();
        setTables((all) => {
            const fresh: Draft = {
                id: null,
                key,
                name: String(all.length + 1),
                x: 1,
                y: 1,
                width: 2,
                height: 2,
                shape: "square",
                seats: 4
            };
            return [...all, { ...fresh, ...freeSpot(fresh, all) }];
        });
        setPicked(key);
    };

    /** A pointer position in grid units. */
    const unitsAt = (clientX: number, clientY: number) => {
        const rect = svg.current?.getBoundingClientRect();
        return rect ? pointerUnits({ x: clientX, y: clientY }, rect, box) : null;
    };
    const letGo = () => {
        // Let go on top of another table: it slides to the nearest clear spot.
        if (drag.current) settle(drag.current.key);
        drag.current = null;
        pan.current = null;
        setDragging(false);
    };

    return (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
            <ZoomBar zoom={zoom} setZoom={setZoom}>
                <Input
                    className="w-48 min-w-0"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    maxLength={60}
                    aria-label={t("floor.roomName")}
                    aria-invalid={!trimmed || undefined}
                />
                <Button className={TOUCH} variant="outline" onClick={addTable}>
                    <Plus aria-hidden /> {t("floor.addTable")}
                </Button>
                {clashing.size > 0 ? (
                    <Button className={TOUCH} variant="outline" onClick={spaceOut}>
                        <Shrink aria-hidden /> {t("floor.spaceOut")}
                    </Button>
                ) : null}
                <Button
                    className={TOUCH}
                    disabled={blocked !== null}
                    title={blocked ?? undefined}
                    onClick={() =>
                        props.onSave(
                            trimmed,
                            tables.map(({ key: _key, ...x }) => x)
                        )
                    }
                >
                    <Save aria-hidden /> {t("actions.save")}
                </Button>
            </ZoomBar>
            {current ? (
                <div className="flex min-w-0 flex-wrap items-center gap-2 rounded-lg border p-2">
                    <Input
                        className="w-24"
                        value={current.name}
                        maxLength={12}
                        onChange={(e) => update(current.key, { name: e.target.value })}
                        aria-label={t("floor.tableName")}
                    />
                    <Select
                        aria-label={t("floor.shape.label")}
                        value={current.shape}
                        onValueChange={(shape) => {
                            const [width, height] = SIZES[shape] ?? [2, 2];
                            settle(current.key, { shape, width, height });
                        }}
                        options={TABLE_SHAPES.map((s) => ({
                            value: s,
                            label: t(`floor.shape.${s}`)
                        }))}
                    />
                    <Stepper
                        label={t("floor.width")}
                        shown={format.number(current.width)}
                        value={current.width}
                        onChange={(width) => settle(current.key, { width })}
                    />
                    <Stepper
                        label={t("floor.depth")}
                        shown={format.number(current.height)}
                        value={current.height}
                        onChange={(height) => settle(current.key, { height })}
                    />
                    <Stepper
                        label={t("floor.chairs")}
                        shown={t("floor.seats", { count: current.seats })}
                        value={current.seats}
                        step={1}
                        max={60}
                        onChange={(seats) => settle(current.key, { seats })}
                    />
                    <Button
                        className={TOUCH}
                        variant="ghost"
                        onClick={() => {
                            setTables((all) => all.filter((x) => x.key !== current.key));
                            setPicked(null);
                        }}
                    >
                        <Trash2 aria-hidden /> {t("floor.removeTable")}
                    </Button>
                </div>
            ) : (
                <p className="text-sm text-muted-foreground">{t("floor.editHint")}</p>
            )}
            {blocked ? (
                <p className="text-sm font-medium text-danger-ink" role="status">
                    {blocked}
                </p>
            ) : null}
            <div
                ref={frame}
                className="relative min-h-80 min-w-0 flex-1 overflow-auto rounded-lg border border-dashed"
            >
                {tables.length === 0 ? (
                    // A new room starts empty: the first thing to do in it is right in the middle.
                    <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center p-4">
                        <div className="pointer-events-auto flex max-w-sm flex-col items-center gap-2 rounded-lg border bg-background p-4 text-center shadow-sm">
                            <p className="text-sm font-medium text-foreground">
                                {t("floor.emptyRoom")}
                            </p>
                            <p className="text-sm text-muted-foreground">
                                {t("floor.emptyRoomHint")}
                            </p>
                            <Button className={TOUCH} onClick={addTable}>
                                <Plus aria-hidden /> {t("floor.addTable")}
                            </Button>
                        </div>
                    </div>
                ) : null}
                <svg
                    ref={svg}
                    viewBox={`0 0 ${box.width} ${box.height}`}
                    preserveAspectRatio="xMinYMin meet"
                    className="block h-full w-full touch-none select-none"
                    style={
                        zoom > 1 ? { width: `${zoom * 100}%`, height: `${zoom * 100}%` } : undefined
                    }
                    onPointerMove={(e) => {
                        const p = pan.current;
                        if (p && frame.current) {
                            frame.current.scrollLeft = p.left - (e.clientX - p.x);
                            frame.current.scrollTop = p.top - (e.clientY - p.y);
                            return;
                        }
                        const d = drag.current;
                        const at = d ? unitsAt(e.clientX, e.clientY) : null;
                        const table = d ? tables.find((x) => x.key === d.key) : undefined;
                        if (!d || !at || !table) return;
                        update(d.key, dragTo(table, { x: at.x - d.dx, y: at.y - d.dy }, box));
                    }}
                    onPointerUp={letGo}
                    onPointerCancel={letGo}
                >
                    <defs>
                        <pattern
                            id="hospitality-grid"
                            width={1}
                            height={1}
                            patternUnits="userSpaceOnUse"
                        >
                            <path
                                d="M 1 0 L 0 0 0 1"
                                className="fill-none stroke-border"
                                strokeWidth={0.03}
                            />
                        </pattern>
                    </defs>
                    <rect
                        width={box.width}
                        height={box.height}
                        fill="url(#hospitality-grid)"
                        onPointerDown={(e) => {
                            setPicked(null);
                            if (!frame.current) return;
                            svg.current?.setPointerCapture?.(e.pointerId);
                            pan.current = {
                                x: e.clientX,
                                y: e.clientY,
                                left: frame.current.scrollLeft,
                                top: frame.current.scrollTop
                            };
                        }}
                    />
                    {tables.map((x) => (
                        <g
                            key={x.key}
                            data-table={x.name}
                            className="cursor-grab active:cursor-grabbing"
                            onPointerDown={(e) => {
                                const at = unitsAt(e.clientX, e.clientY);
                                if (!at) return;
                                svg.current?.setPointerCapture?.(e.pointerId);
                                drag.current = { key: x.key, dx: at.x - x.x, dy: at.y - x.y };
                                setDragging(true);
                                setPicked(x.key);
                            }}
                        >
                            {chairsOf(x).map((c, i) => (
                                <circle
                                    key={i}
                                    cx={c.cx}
                                    cy={c.cy}
                                    r={0.28}
                                    strokeWidth={0.06}
                                    className="fill-muted stroke-border"
                                />
                            ))}
                            <TableShape
                                table={x}
                                className={
                                    clashing.has(x.key)
                                        ? "fill-danger-soft stroke-danger-ink"
                                        : picked === x.key
                                          ? "fill-primary/15 stroke-primary"
                                          : "fill-background stroke-foreground/40"
                                }
                            />
                            <text
                                x={x.x + x.width / 2}
                                y={x.y + x.height / 2 + 0.2}
                                textAnchor="middle"
                                fontSize={0.6}
                                className="pointer-events-none fill-foreground font-semibold"
                            >
                                {clip(x.name, Math.max(3, Math.floor(x.width * 2.4)))}
                            </text>
                        </g>
                    ))}
                </svg>
            </div>
        </div>
    );
}

/** Minus, the value, plus, with 56 px targets; sizes go in half units. */
function Stepper(props: {
    label: string;
    shown: string;
    value: number;
    step?: number;
    max?: number;
    onChange: (value: number) => void;
}) {
    const step = props.step ?? 0.5;
    const max = props.max ?? 12;
    return (
        <span className="flex shrink-0 items-center gap-1" role="group" aria-label={props.label}>
            <Button
                className={TOUCH}
                variant="outline"
                size="icon"
                aria-label={`${props.label}: -`}
                disabled={props.value <= step}
                onClick={() => props.onChange(Math.max(step, props.value - step))}
            >
                <Minus aria-hidden />
            </Button>
            <span className="flex min-w-16 flex-col text-center text-xs leading-tight">
                <span className="text-muted-foreground">{props.label}</span>
                <span className="text-sm tabular-nums">{props.shown}</span>
            </span>
            <Button
                className={TOUCH}
                variant="outline"
                size="icon"
                aria-label={`${props.label}: +`}
                disabled={props.value >= max}
                onClick={() => props.onChange(Math.min(max, props.value + step))}
            >
                <Plus aria-hidden />
            </Button>
        </span>
    );
}
