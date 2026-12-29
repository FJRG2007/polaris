"use client";

/**
 * Service: the floor of a venue with each table's state, and the order of the
 * table tapped. On a phone or handheld the floor fills the screen and a table
 * opens its order over it (one hand, thumb at the bottom); on a tablet or a
 * desktop the floor and the order sit side by side.
 *
 * What a waiter taps goes on the order at once and is sent in the background;
 * if the server refuses, the line comes back off with the reason. The server
 * prices every line and computes every total.
 */

import { useLatest } from "./latest";
import { customRateBp, customRates, defaultCustomClass, type CustomItem } from "../model/custom-item";
import { ReceiptQrButton, useReceiptQrOffer } from "./receipt-qr";
import {
    CategoryChips,
    CategoryRail,
    PdaTabs,
    ProductTile,
    QuantityStrip,
    type PdaPane
} from "./pda-browse";
import { ProductCardsSkeleton } from "./skeleton-shapes";
import { HINT, TOUCH, TOUCH_ROW, TOUCH_TALL, WIDE } from "./touch";
import { categoryColor } from "./swatch";
import { FloorEditor, FloorPlan } from "./floor-plan";
import { NoRooms, RoomTools } from "./room-tools";
import { GuestRequests, waitingTables } from "./guest-requests";
import type { GuestQueue } from "../lib/self-order";
import { useMoney } from "./menu-screen";
import { DiscountDialog, PayDialog } from "./till-screen";
import { CustomItemDialog, LineDialog, MoveDialog, OpenPriceDialog } from "./order-dialogs";
import { BarTabDialog } from "./bar-tab-dialog";
import { isBarTab } from "../model/bar-tabs";
import { SetMenuDialog, dishFrom } from "./set-menu-picker";
import { ApprovalDialog } from "./approval-dialog";
import { HandoverDialog } from "./handover-dialog";
import { AllergiesDialog, AllergyBanner, ClashMark } from "./allergy-banner";
import { allergenClash, type Allergen } from "../model/allergens";
import { useReasons } from "./reason-picker";
import {
    chooseModifiers,
    modifierLabel,
    type ChoiceContext,
    type ModifierChoiceGroup
} from "../model/modifiers";
import { BuffetBar, tillContext, tillGroups } from "./extras-till";
import { upsellFor } from "../model/menu-days";
import {
    chooseSet,
    SET_STATUS,
    setAllergens,
    setStatus,
    type SetMenu,
    type SetPick
} from "../model/set-menus";
import { mostSoldFirst, repeatRound } from "../model/rounds";
import { offeredTips } from "../model/tenders";
import { exactCodeMatch, searchProducts } from "../model/product-search";
import { ORDER_SENT_EVENT } from "../model/staff-mode";
import {
    CameraScanButton,
    Highlight,
    NoMatch,
    ProductSearch,
    useBarcodeScanner
} from "./product-search";
import { COURSE_KEYS, courseKey, firesNow, nextCourse } from "../model/courses";
import { minutesSince } from "../model/floor";
import { useDeviceCan, useMayCorrect } from "./device-grants";
import {
    markBilledAction,
    printBillAction,
    printReceiptAction,
    reopenBillAction,
    reopenOrderAction,
    walkOutAction
} from "../actions/till";
import type { KitchenPrint } from "../lib/printing";
import { useKitchenPrintNotice, usePaidNotice, usePrintNotice } from "./print-notice";
import { PrintJobs } from "./print-jobs";
import { useInvoiceOffer } from "./invoice-dialog";
import { lineGross, lineTotal, orderTotals } from "../model/pricing";
import type { MenuView, ProductView } from "../lib/catalog";
import { useHospitalityLive, useHospitalityMode } from "./live-client";
import { MessageButton, MessageStrip, useFloorMessages } from "./station-messages";
import { readCache, unwrap, useHospitalityT, writeCache } from "./i18n";
import { chosenVenue } from "./venue-choice";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Bike } from "lucide-react";
import {
    Beer,
    ArrowLeft,
    LayoutGrid,
    ArrowRightLeft,
    BadgePercent,
    Ban,
    BellRing,
    CopyPlus,
    Euro,
    ListX,
    MessageSquareText,
    Split,
    PackageCheck,
    ShoppingBag,
    SprayCan,
    Minus,
    MoreHorizontal,
    Move,
    Plus,
    Users,
    Percent,
    Receipt,
    Repeat,
    RotateCcw,
    Send,
    ChefHat,
    SkipForward,
    StickyNote,
    Trash2,
    TriangleAlert,
    User,
    UserRoundCog,
    UserX,
    X
} from "lucide-react";
import type {
    LineView,
    OrderView,
    PaidPickup,
    RoomView,
    ServiceArea,
    ServiceView,
    TableView
} from "../lib/orders";
import { areaOfRoom, draftPrice, minimumLeft, onSaleAt } from "../model/check-view";
import { venueZone } from "../model/availability";
import { OffersDialog, type ManualOffer } from "./offers-dialog";
import { CheckCustomerDialog } from "./check-customer";
import { FloorSearch } from "./floor-search";
import { GettingStarted } from "./getting-started";
import { checkFound, floorMatch, tableFound } from "../model/floor-search";
import {
    Badge,
    Button,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
    EmptyState,
    Select,
    cn,
    settingType,
    useToast,
    removingRow
} from "@polaris/ui";
import {
    callOrderAction,
    collectOrderAction,
    markTableCleanAction,
    readServiceScreenAction,
    remakeLineAction,
    removeLineAction,
    setAllergiesAction,
    setCoversAction,
    setLineSeatAction,
    restoreLineAction,
    saveFloorAction,
    voidOrderAction
} from "../actions/orders";
import { refusedAny, sendOrQueue, useOfflineQueue } from "./offline";
import { queuedForCheck } from "../model/offline-queue";
import { LoadFailed, NoVenue } from "./states";
import { DeliveryDialog } from "./delivery-dialog";
import { BAR_BUTTON, OrderActionBar, type BarAction } from "./order-action-bar";
import { KitchenNotesSheet } from "./kitchen-notes-sheet";
import { CheckNoteSheet, type CheckNote } from "./check-note-sheet";
import { BillSplitDialog } from "./bill-split-dialog";
import { newPlan, planShares, type SplitPlan } from "../model/bill-split";
import * as bar from "../model/order-actions";
import { DeliveryStrip, detailsOf } from "./delivery-parts";
import type { DeliveryDetails } from "../model/delivery-schemas";
import {
    addressLine,
    belowMinimum,
    NO_TERMS,
    toFreeDelivery,
    type DeliveryTerms
} from "../model/delivery";
import { editDeliveryAction } from "../actions/delivery";

const COURSES = COURSE_KEYS;
const LINE_STATUSES = ["pending", "sent", "ready", "served", "void"] as const;

function lineStatus(status: string): (typeof LINE_STATUSES)[number] {
    return (LINE_STATUSES as readonly string[]).includes(status)
        ? (status as (typeof LINE_STATUSES)[number])
        : "sent";
}

export function ServiceScreen({ manager }: { manager: boolean }) {
    const t = useHospitalityT();
    const toast = useToast();
    const [mode] = useHospitalityMode();
    const basic = mode === "basic";
    // Offered after paying, so they outlive the order panel that closes on payment.
    const invoices = useInvoiceOffer();
    const receiptQrs = useReceiptQrOffer();
    const [menu, setMenu] = useState<MenuView | null>(() => readCache<MenuView>("menu"));
    const [service, setService] = useState<ServiceView | null>(() =>
        readCache<ServiceView>("service")
    );
    const [roomId, setRoomId] = useState<string | null>(null);
    const [tableId, setTableId] = useState<string | null>(null);
    /** The takeaway order open in the panel (its id, made here before the order exists). */
    const [takeawayId, setTakeawayId] = useState<string | null>(null);
    /** A delivery being taken: its details ride with the check's first round. */
    const [deliveryDraft, setDeliveryDraft] = useState<DeliveryDetails | null>(null);
    const [askingDelivery, setAskingDelivery] = useState(false);
    /** A bar tab being opened: the name or the place at the bar it goes by, sent with its first round. */
    const [tabDraft, setTabDraft] = useState<string | null>(null);
    const [askingTab, setAskingTab] = useState(false);
    const [editing, setEditing] = useState(false);
    const [handing, setHanding] = useState(false);
    const [failed, setFailed] = useState<string | null>(null);
    const [me, setMe] = useState<string | null>(() => readCache<string>("me"));
    const [mineOnly, setMineOnly] = useState(false);
    /** What the floor search holds: tables and checks it does not find step back or leave the strip. */
    const [query, setQuery] = useState("");
    const venueId = menu?.venueId ?? null;
    // What the kitchen and the bar said to the floor ("no queda pan"), and the waiter's own word to them.
    const [floorMessages, reloadMessages] = useFloorMessages(venueId);
    // Guests waiting on the staff (self-order): their tables get a mark on the plan.
    const [guestQueue, setGuestQueue] = useState<GuestQueue | null>(null);
    const guestTables = useMemo(() => waitingTables(guestQueue), [guestQueue]);

    // One request for everything this screen draws; the cached copy shows meanwhile.
    const latest = useLatest();
    const load = useCallback(() => {
        latest(unwrap(() => readServiceScreenAction({ venueId: chosenVenue() }), t("errors.loadFailed")))
            .then((answer) => {
                setMenu(answer.menu);
                setFailed(null);
                writeCache("menu", answer.menu);
                setMe(answer.me ?? null);
                writeCache("me", answer.me ?? null);
                if (!answer.service) return;
                setService(answer.service);
                writeCache("service", answer.service);
            })
            .catch((caught: Error) => setFailed(caught.message));
    }, [t, latest]);
    useEffect(load, [load]);
    useHospitalityLive(venueId, load);

    const room = service?.rooms.find((r) => r.id === roomId) ?? service?.rooms[0] ?? null;
    const byTable = useMemo(
        () => new Map((service?.orders ?? []).map((o) => [o.tableId, o])),
        [service]
    );
    const table =
        service?.rooms.flatMap((r) => r.tables).find((x) => x.id === tableId) ??
        (takeawayId ? takeawayTable(takeawayId) : null);
    const takeaways = useMemo(
        () => (service?.orders ?? []).filter((o) => o.pickupNo !== null),
        [service]
    );
    const deliveries = useMemo(
        () => (service?.orders ?? []).filter((o) => o.channel === "delivery"),
        [service]
    );
    /** The people at the bar: open checks with no table, no number to call and no address (a "cuenta de barra"). */
    const barTabs = useMemo(() => (service?.orders ?? []).filter(isBarTab), [service]);
    /** Paid at the counter, not collected yet: still on the strip until it is handed over. */
    const paidPickups = service?.pickups ?? [];
    const [paidId, setPaidId] = useState<string | null>(null);
    const paidPickup = paidPickups.find((p) => p.id === paidId) ?? null;

    // `?table=4`, as the launcher's "table 4" opens it: that table picked once the floor is read.
    const params = useSearchParams();
    const askedTable = params?.get("table")?.trim().slice(0, 60) ?? "";
    // `?floor=edit`, as the price areas link here when there are no rooms yet: a manager lands in Edit floor.
    const askedEdit = manager && params?.get("floor") === "edit";
    useEffect(() => {
        if (askedEdit) setEditing(true);
    }, [askedEdit]);
    /** Rooms shown at once while a change to them is saved; null reads the server's back. */
    const showRooms = useCallback(
        (rooms: RoomView[] | null) => {
            if (rooms === null) load();
            else setService((was) => was && { ...was, rooms });
        },
        [load]
    );
    const pickedAsked = useRef("");
    useEffect(() => {
        if (!service || !askedTable || pickedAsked.current === askedTable) return;
        pickedAsked.current = askedTable;
        const wanted = askedTable.toLowerCase();
        for (const r of service.rooms) {
            const found = r.tables.find((x) => x.name.trim().toLowerCase() === wanted);
            if (!found) continue;
            setRoomId(r.id);
            setTableId(found.id);
            setTakeawayId(null);
            setPaidId(null);
            return;
        }
        toast.show({ title: t("chat.tableUnknown", { name: askedTable }) });
    }, [service, askedTable, t, toast]);

    const pick = (next: {
        table?: string | null;
        takeaway?: string | null;
        paid?: string | null;
        delivery?: DeliveryDetails | null;
        tab?: string | null;
    }) => {
        setTableId(next.table ?? null);
        setTakeawayId(next.takeaway ?? null);
        setPaidId(next.paid ?? null);
        setDeliveryDraft(next.delivery ?? null);
        setTabDraft(next.tab ?? null);
    };
    const busy = useMemo(
        () => new Set((service?.orders ?? []).flatMap((o) => (o.tableId ? [o.tableId] : []))),
        [service]
    );

    // One tap from the floor: a table left to clean is clean, a check nobody ordered on is closed.
    const clean = useCallback(
        (id: string) => {
            unwrap(() => markTableCleanAction({ tableId: id }), t("errors.saveFailed"))
                .then(load)
                .catch((caught: Error) =>
                    toast.show({ title: t("errors.saveFailed"), body: caught.message })
                );
        },
        [load, t, toast]
    );
    const closeEmpty = useCallback(
        (order: OrderView) => {
            unwrap(
                () => voidOrderAction({ orderId: order.id, version: order.version }),
                t("errors.saveFailed")
            )
                .then(() => {
                    toast.show({ title: t("void.closed") });
                    load();
                })
                .catch((caught: Error) =>
                    toast.show({ title: t("errors.saveFailed"), body: caught.message })
                );
        },
        [load, t, toast]
    );

    // A hand-over shows the new name at once; the reload after it puts the truth (or the old name) back.
    const patchWaiter = useCallback((ids: string[], name: string | null) => {
        if (name === null) return;
        setService(
            (was) =>
                was && {
                    ...was,
                    orders: was.orders.map((o) =>
                        ids.includes(o.id) ? { ...o, waiterName: name } : o
                    )
                }
        );
    }, []);

    // A venue that is not set up yet has no floor to wait for: say so, and point a manager at where it is set up.
    if (menu && !venueId) return <NoVenue manager={manager} onReady={load} />;
    if (failed && (!menu || !service)) return <LoadFailed message={failed} onRetry={load} />;
    if (!menu || !service) {
        return <ProductCardsSkeleton className="p-4" />;
    }
    if (!venueId) return <NoVenue manager={manager} />;
    if (!room)
        return (
            <NoRooms
                venueId={venueId}
                manager={manager}
                onAdded={(id) => {
                    setRoomId(id);
                    setEditing(true);
                    load();
                }}
            />
        );

    // The search narrows what is already on screen; nothing is asked of the server.
    const searching = !editing && query.trim().replace(/#/g, "") !== "";
    const shownTabs = searching ? barTabs.filter((o) => checkFound(query, o)) : barTabs;
    const shownDeliveries = searching ? deliveries.filter((o) => checkFound(query, o)) : deliveries;
    const shownTakeaways = searching ? takeaways.filter((o) => checkFound(query, o)) : takeaways;
    const shownPaid = searching
        ? paidPickups.filter((p) => floorMatch(query, [], p.pickupNo))
        : paidPickups;
    const foundHere = searching
        ? room.tables.filter((x) => tableFound(query, x, byTable.get(x.id)))
        : [];
    /** Tables the search finds in the other rooms: one tap opens the room and the table. */
    const foundElsewhere = searching
        ? service.rooms
              .filter((r) => r.id !== room.id)
              .flatMap((r) =>
                  r.tables
                      .filter((x) => tableFound(query, x, byTable.get(x.id)))
                      .map((x) => ({ room: r, table: x }))
              )
        : [];
    // A delivery with a pickup number sits in both lists: counted once.
    const checksFound = [
        ...new Map(
            [...shownTabs, ...shownDeliveries, ...shownTakeaways].map((o) => [o.id, o])
        ).values()
    ];
    const foundCount =
        foundHere.length + foundElsewhere.length + checksFound.length + shownPaid.length;
    /** Enter in the search: the one thing it finds opens; true when it did. */
    const takeOnlyMatch = () => {
        if (!searching || foundCount !== 1) return false;
        const elsewhere = foundElsewhere[0];
        if (foundHere[0]) pick({ table: foundHere[0].id });
        else if (elsewhere) {
            setRoomId(elsewhere.room.id);
            pick({ table: elsewhere.table.id });
        } else if (checksFound[0]) pick({ takeaway: checksFound[0].id });
        else if (shownPaid[0]) pick({ paid: shownPaid[0].id });
        return true;
    };

    return (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col md:flex-row">
            <section
                className={cn(
                    "min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-hidden p-3 sm:p-4",
                    table || paidPickup ? "hidden" : "flex"
                )}
            >
                <PrintJobs venueId={venueId} />
                {manager && !editing ? (
                    <GettingStarted venueId={venueId} onEditFloor={() => setEditing(true)} />
                ) : null}
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <div
                        className="flex min-w-0 max-w-full gap-1 overflow-x-auto rounded-lg bg-muted/60 p-1"
                        role="group"
                        aria-label={t("floor.rooms")}
                    >
                        {service.rooms.map((r) => (
                            <Button
                                className={cn(
                                    TOUCH,
                                    WIDE,
                                    r.id === room.id &&
                                        "bg-background text-foreground shadow-sm hover:bg-background"
                                )}
                                key={r.id}
                                variant="ghost"
                                size={basic ? "lg" : "md"}
                                aria-pressed={r.id === room.id}
                                onClick={() => setRoomId(r.id)}
                            >
                                <span className="max-w-40 truncate" title={r.name}>
                                    {r.name}
                                </span>
                            </Button>
                        ))}
                    </div>
                    {editing ? null : (
                        <FloorSearch value={query} onChange={setQuery} onSubmit={takeOnlyMatch} />
                    )}
                    {editing && manager ? (
                        <RoomTools
                            venueId={venueId}
                            rooms={service.rooms}
                            room={room}
                            byTable={byTable}
                            onRooms={showRooms}
                            onPick={setRoomId}
                        />
                    ) : null}
                    {editing ? null : (
                        <Button
                            className={cn(TOUCH, WIDE)}
                            variant="outline"
                            size={basic ? "lg" : "md"}
                            onClick={() => pick({ takeaway: crypto.randomUUID() })}
                        >
                            <ShoppingBag aria-hidden /> {t("takeaway.new")}
                        </Button>
                    )}
                    {editing ? null : (
                        <Button
                            className={cn(TOUCH, WIDE)}
                            variant="outline"
                            size={basic ? "lg" : "md"}
                            onClick={() => setAskingTab(true)}
                        >
                            <Beer aria-hidden /> {t("barTabs.new")}
                        </Button>
                    )}
                    {editing
                        ? null
                        : shownTabs.map((o) => (
                              <Button
                                  className={cn(TOUCH, WIDE)}
                                  key={o.id}
                                  variant={o.id === takeawayId ? "secondary" : "ghost"}
                                  size={basic ? "lg" : "md"}
                                  aria-label={t("barTabs.title", {
                                      name: o.label || t("barTabs.noName")
                                  })}
                                  title={o.label}
                                  onClick={() => pick({ takeaway: o.id })}
                              >
                                  <Beer className="text-muted-foreground" aria-hidden />
                                  <span className="max-w-28 truncate">
                                      {o.label || t("barTabs.noName")}
                                  </span>
                              </Button>
                          ))}
                    {editing ? null : (
                        <Button
                            className={cn(TOUCH, WIDE)}
                            variant="outline"
                            size={basic ? "lg" : "md"}
                            onClick={() => setAskingDelivery(true)}
                        >
                            <Bike aria-hidden /> {t("delivery.new")}
                        </Button>
                    )}
                    {editing
                        ? null
                        : shownDeliveries.map((o) => (
                              <Button
                                  className={cn(TOUCH, WIDE)}
                                  key={o.id}
                                  variant={o.id === takeawayId ? "secondary" : "ghost"}
                                  size={basic ? "lg" : "md"}
                                  aria-label={t("delivery.title", {
                                      name: o.delivery?.name ?? o.label
                                  })}
                                  title={o.delivery?.address ?? o.label}
                                  onClick={() => pick({ takeaway: o.id })}
                              >
                                  <Bike aria-hidden />
                                  <span className="max-w-28 truncate">
                                      {o.delivery?.name ?? o.label}
                                  </span>
                              </Button>
                          ))}
                    {editing
                        ? null
                        : shownTakeaways.map((o) => (
                              <Button
                                  className={cn(TOUCH, WIDE)}
                                  key={o.id}
                                  variant={o.id === takeawayId ? "secondary" : "ghost"}
                                  size={basic ? "lg" : "md"}
                                  aria-label={t(o.readyAt ? "takeaway.readyNo" : "takeaway.no", {
                                      no: o.pickupNo ?? 0
                                  })}
                                  onClick={() => pick({ takeaway: o.id })}
                              >
                                  {o.readyAt ? (
                                      <BellRing
                                          className="text-green-700 dark:text-green-400"
                                          aria-hidden
                                      />
                                  ) : null}
                                  <span className="tabular-nums">#{o.pickupNo}</span>
                              </Button>
                          ))}
                    {editing
                        ? null
                        : foundElsewhere.slice(0, 12).map(({ room: r, table: x }) => (
                              <Button
                                  className={cn(TOUCH, WIDE)}
                                  key={x.id}
                                  variant="ghost"
                                  size={basic ? "lg" : "md"}
                                  aria-label={t("floor.searchOtherRoom", {
                                      table: x.name,
                                      room: r.name
                                  })}
                                  title={t("floor.searchOtherRoom", {
                                      table: x.name,
                                      room: r.name
                                  })}
                                  onClick={() => {
                                      setRoomId(r.id);
                                      pick({ table: x.id });
                                  }}
                              >
                                  <span className="max-w-28 truncate">{x.name}</span>
                                  <span className="max-w-24 truncate text-muted-foreground">
                                      {r.name}
                                  </span>
                              </Button>
                          ))}
                    {editing
                        ? null
                        : shownPaid.map((p) => (
                              <Button
                                  className={cn(TOUCH, WIDE)}
                                  key={p.id}
                                  variant={p.id === paidId ? "secondary" : "ghost"}
                                  size={basic ? "lg" : "md"}
                                  aria-label={t(
                                      p.readyAt ? "takeaway.paidReadyNo" : "takeaway.paidNo",
                                      { no: p.pickupNo }
                                  )}
                                  onClick={() => pick({ paid: p.id })}
                              >
                                  {p.readyAt ? (
                                      <BellRing
                                          className="text-green-700 dark:text-green-400"
                                          aria-hidden
                                      />
                                  ) : (
                                      <Euro className="text-muted-foreground" aria-hidden />
                                  )}
                                  <span className="tabular-nums">#{p.pickupNo}</span>
                              </Button>
                          ))}
                    <div className="ms-auto flex min-w-0 max-w-full flex-wrap items-center justify-end gap-1">
                        {me &&
                        !editing &&
                        (mineOnly || service.orders.some((o) => o.waiterId === me)) ? (
                            <Button
                                className={cn(TOUCH, WIDE)}
                                variant={mineOnly ? "secondary" : "ghost"}
                                aria-pressed={mineOnly}
                                onClick={() => setMineOnly(!mineOnly)}
                            >
                                <User aria-hidden /> {t("floor.mine")}
                            </Button>
                        ) : null}
                        {!editing ? (
                            <MessageButton
                                venueId={venueId}
                                at="floor"
                                messages={floorMessages}
                                onSent={reloadMessages}
                            />
                        ) : null}
                        {service.orders.length > 0 && !editing ? (
                            <Button
                                className={cn(TOUCH, WIDE)}
                                variant="ghost"
                                onClick={() => setHanding(true)}
                            >
                                <UserRoundCog aria-hidden /> {t("handover.title")}
                            </Button>
                        ) : null}
                        {manager ? (
                            <Button
                                className={cn(TOUCH, WIDE)}
                                variant="ghost"
                                onClick={() => setEditing(!editing)}
                            >
                                <Move aria-hidden /> {editing ? t("floor.done") : t("floor.edit")}
                            </Button>
                        ) : null}
                    </div>
                </div>
                {searching && foundCount === 0 ? (
                    <NoMatch
                        query={query.trim()}
                        text={t("floor.searchNone", { query: query.trim() })}
                        onClear={() => setQuery("")}
                    />
                ) : null}
                {!editing ? (
                    <MessageStrip
                        at="floor"
                        messages={floorMessages}
                        onChange={reloadMessages}
                        sound
                    />
                ) : null}
                {!editing ? (
                    <GuestRequests
                        venueId={venueId}
                        currency={menu.venues.find((v) => v.id === venueId)?.currency ?? "EUR"}
                        onQueue={setGuestQueue}
                        onChanged={load}
                    />
                ) : null}
                {editing ? (
                    <FloorEditor
                        key={room.id}
                        room={room}
                        onSave={(name, tables) =>
                            unwrap(
                                () => saveFloorAction({ venueId, roomId: room.id, name, tables }),
                                t("errors.saveFailed")
                            )
                                .then(() => {
                                    setEditing(false);
                                    load();
                                })
                                .catch((caught: Error) =>
                                    toast.show({
                                        title: t("errors.saveFailed"),
                                        body: caught.message
                                    })
                                )
                        }
                    />
                ) : room.tables.length === 0 ? (
                    <EmptyState
                        title={t("floor.emptyRoom")}
                        description={manager ? t("floor.emptyRoomHint") : undefined}
                        action={
                            manager ? (
                                <Button className={TOUCH} onClick={() => setEditing(true)}>
                                    <Move aria-hidden /> {t("floor.edit")}
                                </Button>
                            ) : undefined
                        }
                    />
                ) : (
                    <FloorPlan
                        zone={service?.zone}
                        currency={menu.venues.find((v) => v.id === venueId)?.currency ?? "EUR"}
                        room={room}
                        byTable={byTable}
                        basic={basic}
                        selected={tableId}
                        onPick={(id) => pick({ table: id })}
                        onClean={clean}
                        onCloseEmpty={closeEmpty}
                        mine={mineOnly ? me : null}
                        guest={guestTables}
                        query={searching ? query : ""}
                    />
                )}
            </section>
            {table ? (
                <OrderPanel
                    key={table.id}
                    venueId={venueId}
                    table={table}
                    takeaway={takeawayId}
                    tab={tabDraft}
                    delivery={deliveryDraft}
                    deliveryTerms={service.deliveryTerms}
                    order={
                        takeawayId
                            ? service.orders.find((o) => o.id === takeawayId)
                            : byTable.get(table.id)
                    }
                    menu={menu}
                    basic={basic}
                    manager={manager}
                    rooms={service.rooms}
                    areas={service.areas}
                    offers={service.manualOffers ?? []}
                    offerCodes={service.offerCodes ?? false}
                    orders={service.orders}
                    onOptimistic={patchWaiter}
                    busy={busy}
                    onMoved={(id) => {
                        pick({ table: id });
                        load();
                    }}
                    onClose={() => pick({})}
                    onChanged={load}
                    onPaidTakeaway={(id) => pick({ paid: id })}
                    onInvoice={invoices.offer}
                    onReceiptQr={receiptQrs.offer}
                    tillOpen={service.tillOpen}
                />
            ) : null}
            {paidPickup && !table ? (
                <PaidPickupPanel
                    key={paidPickup.id}
                    pickup={paidPickup}
                    currency={menu.venues.find((v) => v.id === venueId)?.currency ?? "EUR"}
                    onChanged={load}
                    onClose={() => pick({})}
                />
            ) : null}
            {invoices.dialog}
            {receiptQrs.dialog}
            {handing ? (
                <HandoverDialog
                    venueId={venueId}
                    orders={service.orders}
                    onOptimistic={patchWaiter}
                    onDone={load}
                    onClose={() => setHanding(false)}
                />
            ) : null}
            {askingTab ? (
                <BarTabDialog
                    taken={barTabs.map((o) => o.label)}
                    onClose={() => setAskingTab(false)}
                    onDone={(label) => {
                        setAskingTab(false);
                        pick({ takeaway: crypto.randomUUID(), tab: label });
                    }}
                />
            ) : null}
            {askingDelivery ? (
                <DeliveryDialog
                    venueId={venueId}
                    onClose={() => setAskingDelivery(false)}
                    onDone={(details) => {
                        setAskingDelivery(false);
                        pick({ takeaway: crypto.randomUUID(), delivery: details });
                    }}
                />
            ) : null}
        </div>
    );
}

interface Draft {
    readonly id: string;
    readonly product: ProductView;
    quantity: number;
    course: number;
    /** "Send later": stays on the check until its course is fired by hand. */
    held?: boolean;
    /** The guest it is for (1, 2...), 0 when shared. */
    seat: number;
    modifierIds: string[];
    /** The words typed for "Other" options, by option id. */
    modifierTexts?: Record<string, string>;
    note: string;
    /** The dishes chosen when the product is a set menu. */
    set: SetPick[];
    /** The amount typed at the till for a product priced at sale. */
    price?: number;
    /** An item that is not on the menu (model/custom-item); `product` only stands in for it here. */
    custom?: CustomItem;
}

/** The stand-in a custom item is drawn and priced from: no product of the menu, no options. */
function customProduct(id: string, custom: CustomItem, taxRateBp: number): ProductView {
    return {
        id: `custom:${id}`,
        categoryId: "",
        name: custom.name,
        description: "",
        price: 0,
        menuPrice: 0,
        taxRateBp,
        ownTaxRateBp: taxRateBp,
        taxClass: custom.taxClass,
        allergens: [],
        sku: null,
        station: custom.route,
        imageUrl: null,
        modifiers: [],
        available: true,
        sold: 0,
        openPrice: true
    };
}

/**
 * A draft's options priced from its product, as the server will price them:
 * a set menu's are the dishes chosen with their supplements.
 */
function draftModifiers(
    d: Draft,
    products: readonly ProductView[],
    groups: readonly ModifierChoiceGroup[],
    context: ChoiceContext
) {
    const own = chooseModifiers(groups, d.modifierIds, context, d.modifierTexts);
    if (d.product.setMenu) {
        const byId = new Map(products.map((p) => [p.id, p]));
        const choice = chooseSet(
            d.product.setMenu,
            d.set,
            (id) => dishFrom(byId.get(id)),
            new Date().getDay()
        );
        // Its own options (a wine pairing) ride on it after the supplements.
        return choice.ok ? [...choice.supplements, ...(own.ok ? own.modifiers : [])] : [];
    }
    return own.ok ? own.modifiers : [];
}

/** A product that is a set menu, with its courses. */
function isSetMenu(product: ProductView): product is ProductView & { readonly setMenu: SetMenu } {
    return Boolean(product.setMenu);
}

function OrderPanel(props: {
    venueId: string;
    table: TableView;
    /** Set for a takeaway: the order's id, and no table behind it. */
    takeaway?: string | null;
    /** A bar tab not opened yet: the name it goes by (its id is `takeaway`). */
    tab?: string | null;
    /** A delivery not taken yet: who, where and when, sent with its first round. */
    delivery?: DeliveryDetails | null;
    /** The venue's delivery terms, for a delivery not taken yet. */
    deliveryTerms?: DeliveryTerms;
    order: OrderView | undefined;
    menu: MenuView;
    basic: boolean;
    manager: boolean;
    rooms: RoomView[];
    /** The venue's areas: a table in one sells at its prices and surcharge. */
    areas?: ServiceArea[];
    offers: ManualOffer[];
    offerCodes: boolean;
    orders: OrderView[];
    onOptimistic: (orderIds: string[], name: string | null) => void;
    busy: ReadonlySet<string>;
    onMoved: (tableId: string) => void;
    onClose: () => void;
    onChanged: () => void;
    /** A takeaway just paid: the screen shows it as waiting to be collected. */
    onPaidTakeaway?: (orderId: string) => void;
    /** Opens the invoice dialog for a check just paid. */
    onInvoice?: (orderId: string, ticketNo: string | null) => void;
    /** Opens the receipt QR for a dine-in check just settled. */
    onReceiptQr?: (orderId: string, ticketNo: string | null) => void;
    /** From the service read: false means Pay has to open the till first. */
    tillOpen?: boolean;
}) {
    const t = useHospitalityT();
    const toast = useToast();
    const notice = usePrintNotice();
    const paidNotice = usePaidNotice();
    const venue = props.menu.venues.find((v) => v.id === props.venueId);
    const money = useMoney(venue?.currency ?? "EUR");
    const [chosen, setCategory] = useState(props.menu.categories[0]?.id ?? null);
    // The menu can arrive after the panel opened (a cached copy first, or none):
    // a category that is not on it now falls back to the first one there is.
    const category = props.menu.categories.some((c) => c.id === chosen)
        ? chosen
        : (props.menu.categories[0]?.id ?? null);
    const [drafts, setDrafts] = useState<Draft[]>([]);
    /** The venue's delivery-only brands: a takeaway or a delivery not sent yet can sell as one. */
    const brands = (props.areas ?? []).filter((a) => a.brand);
    const [brandId, setBrandId] = useState<string | null>(null);
    /** The brand this check sells as: the one it was opened with, or the one picked before the first round. */
    const brand = props.takeaway
        ? (brands.find((a) => a.id === (props.order ? props.order.areaId : brandId)) ?? null)
        : null;
    /** The area this table sells at; null for the venue's own prices (and a takeaway with no brand). */
    const area = props.takeaway ? brand : areaOfRoom(props.rooms, props.areas, props.table.roomId);
    /** A check at the bar: no table, no number, eaten here - it opens by name, takes rounds, moves to a table. */
    const barTab =
        Boolean(props.takeaway) &&
        !props.delivery &&
        (props.tab != null || (props.order !== undefined && isBarTab(props.order)));
    // The groups each product offers here and what is sold out or priced apart where this check is (screens/extras-till).
    const context = tillContext(props.menu, props.venueId, area?.id ?? null);
    const groupsOf = (product: ProductView) =>
        tillGroups(product, props.menu, area?.prices[product.id] ?? product.price);
    const modifiersOf = (d: Draft) =>
        draftModifiers(d, props.menu.products, groupsOf(d.product), context);
    const without = (name: string) => t("extras.without", { name });
    const priceOf = (d: Draft) => draftPrice(d.product, area, d.quantity, modifiersOf(d), d.price);
    const isDelivery = Boolean(props.delivery) || props.order?.channel === "delivery";
    const channel = isDelivery ? "delivery" : props.takeaway && !barTab ? "takeaway" : "dineIn";
    const zone = venueZone(venue ?? {});
    /** The minute products with selling hours are judged at; moves on by itself. */
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        const timer = window.setInterval(() => setNow(Date.now()), 60_000);
        return () => window.clearInterval(timer);
    }, []);
    const categoryHours = useMemo(
        () => new Map(props.menu.categories.map((c) => [c.id, c.schedule ?? null])),
        [props.menu.categories]
    );
    const onSale = (p: ProductView) =>
        onSaleAt(
            p.schedule,
            zone,
            channel,
            now,
            categoryHours.get(p.categoryId),
            area?.hours?.[p.id]
        );
    const [offering, setOffering] = useState(false);
    /** On a phone the table, the menu and the check take turns at the full height under three tabs (screens/pda-browse). */
    const [pane, setPane] = useState<PdaPane>("products");
    const viewLines = pane === "order";
    const viewTable = pane === "table";
    /** A phone off the menu: the table's details or the order are open instead. */
    const offMenu = pane !== "products";
    /** "3 x": how many the next product tapped goes on as, picked on the strip over the menu; back to one after it. */
    const [times, setTimes] = useState(1);
    const [course, setCourse] = useState(0);
    const [seat, setSeat] = useState(0);
    /** A sent line being made again at no charge: it says why. */
    const [remaking, setRemaking] = useState<LineView | null>(null);
    const remakeReasons = useReasons(venue, "remake");
    const [sending, setSending] = useState(false);
    const [paying, setPaying] = useState(false);
    /** "Send and pay" at the counter: the payment opens as soon as the order is on the check. */
    const [payNext, setPayNext] = useState(false);
    const [discounting, setDiscounting] = useState<LineView | "order" | null>(null);
    /** Who the check is for: find, add or change the customer, and their reward. */
    const [customering, setCustomering] = useState(false);
    const [moving, setMoving] = useState(false);
    const [voiding, setVoiding] = useState(false);
    const [walking, setWalking] = useState(false);
    const [handing, setHanding] = useState(false);
    /** A sent line being taken off: the kitchen has it, so it says why and a manager signs it. */
    const [removing, setRemoving] = useState<LineView | null>(null);
    const voidReasons = useReasons(venue, "void");
    const compReasons = useReasons(venue, "comp");
    const walkoutReasons = useReasons(venue, "walkout");
    const [reopening, setReopening] = useState(false);
    // Paid checks (reopen, walk-out) are the front desk's, not a handheld's.
    const mayChecks = useDeviceCan("checks");
    /** A bill asked for, going back to an open check: shown open at once, billed again if the server refuses. */
    const [unbilling, setUnbilling] = useState(false);
    const [unbilled, setUnbilled] = useState(false);
    // A new copy of the check from the server says how it stands now: billed again, or open.
    useEffect(() => setUnbilled(false), [props.order?.version]);
    const mayCorrect = useMayCorrect();
    const correctionReasons = useReasons(venue, "correction");
    /** The check paid here a moment ago, while these guests order more: it can be reopened instead. */
    const earlier =
        props.table.lastPaid &&
        (!props.order || props.order.openedAt >= props.table.lastPaid.closedAt)
            ? props.table.lastPaid
            : null;
    /** Guests at the table: the floor fills that many chairs. Kept here until the order exists. */
    const [covers, setCovers] = useState(props.order?.covers ?? props.table.seats);
    useEffect(
        () => setCovers(props.order?.covers ?? props.table.seats),
        [props.order?.covers, props.table.seats]
    );
    const changeCovers = (next: number) => {
        const value = Math.min(Math.max(next, 1), 500);
        setCovers(value);
        if (!props.order) return;
        unwrap(
            () => setCoversAction({ orderId: props.order!.id, covers: value }),
            t("errors.saveFailed")
        )
            .then(props.onChanged)
            .catch((caught: Error) => {
                setCovers(props.order?.covers ?? props.table.seats);
                toast.show({ title: t("errors.saveFailed"), body: caught.message });
            });
    };
    const [cleaning, setCleaning] = useState(false);
    /** The product whose options are being picked, the draft it edits (null: a new one), and the amount typed for one priced at sale. */
    const [picking, setPicking] = useState<{
        product: ProductView;
        draft: Draft | null;
        price?: number;
        quantity?: number;
    } | null>(null);
    /** A product priced at sale whose amount is being typed, and the draft it changes (null: a new one). */
    const [typing, setTyping] = useState<{ product: ProductView; draft: Draft | null } | null>(
        null
    );
    /** An item that is not on the menu being typed in ("Varios"). */
    const [customizing, setCustomizing] = useState(false);
    /** The set menu whose dishes are being chosen, and the draft it edits (null: a new one). */
    // `replaces`: "Make it a meal" - the draft the combo takes the place of, already chosen in it (`picks`).
    const [choosing, setChoosing] = useState<{
        product: ProductView & { readonly setMenu: SetMenu };
        draft: Draft | null;
        replaces?: Draft;
        picks?: SetPick[];
    } | null>(null);
    const [query, setQuery] = useState("");
    const searching = query.trim() !== "";
    const categoryName = (id: string) => props.menu.categories.find((c) => c.id === id)?.name ?? "";
    // A search looks through the whole menu, best match first; otherwise the chosen category,
    // in the order a manager gave it, or best sellers first when nobody did.
    const inCategory = props.menu.products.filter((p) => p.categoryId === category);
    const products = searching
        ? searchProducts(props.menu.products, query, categoryName)
        : props.menu.categories.find((c) => c.id === category)?.handOrdered
          ? inCategory
          : mostSoldFirst(inCategory);
    /** Each category's icon, drawn on its products that have no photo. */
    const iconOf = useMemo(
        () => new Map(props.menu.categories.map((c) => [c.id, c.icon])),
        [props.menu.categories]
    );
    const sent = props.order?.lines.filter((l) => l.status !== "void") ?? [];
    /** The check as it reads: a set menu's dishes sit under its line, not as lines of their own. */
    const shown = sent.filter((l) => !l.setOf || l.remakeOf);
    const dishesOf = (setId: string) => sent.filter((l) => l.setOf === setId && !l.remakeOf);
    /** The buffet product a sent line is, when it is one. */
    const buffetOf = (l: { readonly productId: string | null; readonly status: string }) => {
        const product =
            l.status === SET_STATUS
                ? props.menu.products.find((x) => x.id === l.productId)
                : undefined;
        return product?.buffet
            ? (product as ProductView & { readonly buffet: NonNullable<ProductView["buffet"]> })
            : null;
    };
    /** "Make it a meal": the combo a draft can become, and the course it is chosen in. */
    const mealOf = (d: Draft) =>
        d.product.setMenu || d.product.buffet
            ? null
            : upsellFor(
                  { ...d.product, price: area?.prices[d.product.id] ?? d.product.price },
                  props.menu.products
              );
    /** The allergies just chosen here, shown until the check read back carries them (dropped if refused). */
    const [chosenAllergies, setChosenAllergies] = useState<Allergen[] | null>(null);
    const [allergic, setAllergic] = useState(false);
    const allergies = chosenAllergies ?? props.order?.allergies ?? [];
    const storedAllergies = (props.order?.allergies ?? []).join(",");
    useEffect(
        () => setChosenAllergies((c) => (c && c.join(",") === storedAllergies ? null : c)),
        [storedAllergies]
    );
    // Sold out since it went on the screen (86'd on another device): marked on the round, refused before it is sent.
    const soldOut = useMemo(
        () => new Set(props.menu.products.filter((p) => !p.available).map((p) => p.id)),
        [props.menu.products]
    );
    const containsOf = useMemo(
        () => new Map(props.menu.products.map((p) => [p.id, p.allergens])),
        [props.menu.products]
    );
    const clashOf = (productId: string | null) =>
        allergenClash((productId && containsOf.get(productId)) || [], allergies);
    /** A set menu contains what its dishes contain. */
    const clashOfLine = (l: LineView) =>
        l.status === SET_STATUS
            ? allergenClash(
                  dishesOf(l.id).flatMap((d) => (d.productId && containsOf.get(d.productId)) || []),
                  allergies
              )
            : clashOf(l.productId);
    const clashOfDraft = (d: Draft) =>
        allergenClash(
            d.product.setMenu
                ? setAllergens(d.set, (id) => containsOf.get(id) ?? [])
                : d.product.allergens,
            allergies
        );
    const saveAllergies = (next: Allergen[]) => {
        if (!props.order) return;
        setAllergic(false);
        setChosenAllergies(next);
        unwrap(
            () => setAllergiesAction({ orderId: props.order!.id, allergies: next }),
            t("errors.saveFailed")
        )
            .then(() => props.onChanged())
            .catch((caught: Error) => {
                setChosenAllergies(null);
                toast.show({ title: t("errors.saveFailed"), body: caught.message });
            });
    };
    /** Whether Send fires anything already on the check (not only held courses). */
    const firesSomething = sent.some((l) => firesNow(l, sent, true));
    /** The course "Fire next" sends, null when none is held. */
    const held = nextCourse(sent);
    /** Nothing fired and nothing paid: anyone closes the check in one tap. */
    const closable =
        Boolean(props.order) &&
        props.order!.paid === 0 &&
        sent.every((l) => l.status === "pending" || (l.status === SET_STATUS && !l.sentAt));
    const closeTable = () =>
        props.order &&
        unwrap(
            () => voidOrderAction({ orderId: props.order!.id, version: props.order!.version }),
            t("errors.saveFailed")
        )
            .then(() => {
                toast.show({ title: t("void.closed") });
                props.onChanged();
                props.onClose();
            })
            .catch((caught: Error) =>
                toast.show({ title: t("errors.saveFailed"), body: caught.message })
            );
    const askBill = () =>
        props.order &&
        unwrap(() => markBilledAction({ orderId: props.order!.id }), t("errors.saveFailed"))
            .then((answer) => {
                const orderId = props.order!.id;
                notice(t("print.order.billAsked"), "bill", answer.printed, () =>
                    printBillAction({ orderId })
                );
                props.onChanged();
            })
            .catch((caught: Error) =>
                toast.show({ title: t("errors.saveFailed"), body: caught.message })
            );
    const kitchenNotice = useKitchenPrintNotice();
    // A send's answer carries what the station printers did, also when it went out later from the queue.
    const queue = useOfflineQueue(
        props.onChanged,
        (error) => toast.show({ title: t("errors.saveFailed"), body: error }),
        (op, answer) => {
            if (op.kind !== "send" || !Array.isArray(answer.fired)) return;
            const orderId = (op.payload as { orderId?: unknown }).orderId;
            if (typeof orderId === "string")
                kitchenNotice(
                    orderId,
                    answer.fired as string[],
                    (answer.printed ?? null) as KitchenPrint | null
                );
        }
    );
    /**
     * What this device sent with no network and still holds. A table opened
     * offline keeps that order's id, so the next round joins it instead of
     * opening a second check, and the rounds stay on the check, marked as not
     * sent yet, so nobody takes them again thinking they were lost.
     */
    const offline = queuedForCheck(
        queue.ops ?? [],
        props.order || props.takeaway ? null : props.table.id,
        props.order?.id ?? props.takeaway ?? null
    );
    // A product taken off the menu since: the server refuses that round, and says so then.
    const queuedDrafts = offline.lines.flatMap((l): Draft[] => {
        const product = l.custom
            ? customProduct(l.id, l.custom, customRateBp(venue ?? {}, l.custom.taxClass) ?? 0)
            : props.menu.products.find((p) => p.id === l.productId);
        return product
            ? [
                  {
                      id: l.id,
                      product,
                      quantity: l.quantity,
                      course: l.course,
                      held: l.held ?? false,
                      seat: l.seat,
                      modifierIds: l.modifierIds,
                      note: l.note,
                      set: l.set,
                      ...(l.price !== undefined ? { price: l.price } : {}),
                      ...(l.custom ? { custom: l.custom } : {})
                  }
              ]
            : [];
    });
    const preview = orderTotals(
        [
            ...sent,
            ...[...queuedDrafts, ...drafts].map((d) => ({
                ...priceOf(d),
                quantity: d.quantity,
                taxRateBp: d.product.taxRateBp,
                modifiers: modifiersOf(d)
            }))
        ],
        props.order?.discount,
        props.order?.totals.taxIncluded ?? venue?.pricesIncludeTax ?? true,
        props.order?.serviceBp ?? 0
    );
    /** A delivery's terms (its own once taken, else the venue's), and what the dishes come to without its fee line. */
    const deliveryTerms = props.order?.delivery?.terms ?? props.deliveryTerms ?? NO_TERMS;
    const feeLine = props.order?.delivery?.feeLineId
        ? sent.find((l) => l.id === props.order?.delivery?.feeLineId)
        : undefined;
    const goods = preview.subtotal - (feeLine ? lineTotal(feeLine) : 0);
    const [editingDelivery, setEditingDelivery] = useState(false);
    /** Shown on the check when the table's area has one; never charged. */
    const minimumSpend = props.order?.minimumSpend ?? area?.minimumSpend ?? 0;
    const toMinimum = minimumLeft(preview.total, minimumSpend);

    const add = (product: ProductView) => {
        if (!product.available || !onSale(product)) return;
        if (isSetMenu(product)) return setChoosing({ product, draft: null });
        // "Varios": the amount first, on the keypad; each one is a line of its own.
        if (product.openPrice) return setTyping({ product, draft: null });
        const quantity = times;
        setTimes(1);
        if (groupsOf(product).length > 0) return setPicking({ product, draft: null, quantity });
        setDrafts((all) => {
            const same = all.find(
                (d) =>
                    d.product.id === product.id &&
                    d.course === course &&
                    d.seat === seat &&
                    d.modifierIds.length === 0 &&
                    !d.note &&
                    !d.held
            );
            if (same)
                return all.map((d) =>
                    d === same ? { ...d, quantity: Math.min(d.quantity + quantity, 99) } : d
                );
            return [
                ...all,
                {
                    id: crypto.randomUUID(),
                    product,
                    quantity,
                    course,
                    seat,
                    modifierIds: [],
                    note: "",
                    set: []
                }
            ];
        });
    };

    /**
     * A code typed or scanned: the one product with exactly that code goes on
     * the order, as a tap on its tile would. True when it was taken; false
     * when no product, or more than one, has it, and the screen filters instead.
     */
    const takeCode = (code: string) => {
        const product = exactCodeMatch(props.menu.products, code);
        if (!product) return false;
        if (!product.available) toast.show({ title: t("search.soldOut", { name: product.name }) });
        else if (!onSale(product))
            toast.show({ title: t("search.notNow", { name: product.name }) });
        else add(product);
        return true;
    };
    /** A scan that is not one product's code is searched for, so the screen says what it found. */
    const scanned = (code: string) => {
        if (takeCode(code)) setQuery("");
        else setQuery(code);
    };
    useBarcodeScanner(scanned);

    /**
     * Opens the order if the table had none, adds the drafts and fires them, as
     * three queued operations with ids made here: with no network they wait on
     * this device and go out in order when it is back, and a replay adds nothing
     * twice. The drafts leave the screen only once they are safely queued.
     */
    /** The note on the whole check just written here, shown until the check read back carries it; before the check exists it waits for the first send. */
    const [heldNote, setHeldNote] = useState<CheckNote | null>(null);
    const [checkNoting, setCheckNoting] = useState(false);
    /** Something on the check reached a station: the note went out on those tickets and is not changed after. */
    const checkSent = props.order?.lines.some((l) => Boolean(l.sentAt)) ?? false;
    const storedNote: CheckNote = {
        note: props.order?.note ?? "",
        target: props.order?.noteTarget ?? "all"
    };
    const checkNote = heldNote ?? storedNote;
    const storedNoteKey = `${storedNote.target}:${storedNote.note}`;
    useEffect(
        () =>
            setHeldNote((h) =>
                h && props.order && `${h.target}:${h.note}` === storedNoteKey ? null : h
            ),
        [storedNoteKey, props.order]
    );
    const saveCheckNote = (next: CheckNote) => {
        setCheckNoting(false);
        if (next.note === checkNote.note && next.target === checkNote.target) return;
        setHeldNote(next);
        const orderId = props.order?.id ?? offline.orderId;
        if (!orderId) return;
        const op = {
            id: `note:${crypto.randomUUID()}`,
            kind: "note",
            payload: { orderId, note: next.note, target: next.target }
        };
        queue
            .submit([op])
            .then((result) => {
                if (refusedAny(result, [op.id])) throw new Error(t("errors.saveFailed"));
                if (result.left > 0) toast.show({ title: t("offline.queued") });
                else props.onChanged();
            })
            .catch((caught: Error) => {
                setHeldNote(null);
                toast.show({ title: t("errors.saveFailed"), body: caught.message });
            });
    };
    const send = async () => {
        if (sending || (drafts.length === 0 && !firesSomething)) return;
        const gone = drafts.find((d) => soldOut.has(d.product.id));
        if (gone)
            return toast.show({ title: t("orders.soldOutNamed", { name: gone.product.name }) });
        // A dish chosen in a set menu that ran out since: named, so that choice is changed before it goes.
        const goneDish = drafts.flatMap((d) => d.set).find((pick) => soldOut.has(pick.productId));
        if (goneDish)
            return toast.show({
                title: t("orders.soldOutNamed", {
                    name: props.menu.products.find((p) => p.id === goneDish.productId)?.name ?? ""
                })
            });
        setSending(true);
        try {
            const orderId =
                props.order?.id ?? props.takeaway ?? offline.orderId ?? crypto.randomUUID();
            const ops = [
                ...(props.order || offline.orderId
                    ? []
                    : [
                          {
                              id: `open:${orderId}`,
                              kind: "open",
                              payload: {
                                  id: orderId,
                                  venueId: props.venueId,
                                  tableId: props.takeaway ? null : props.table.id,
                                  covers,
                                  takeaway: Boolean(props.takeaway) && !props.delivery && !barTab,
                                  ...(barTab && props.tab ? { label: props.tab } : {}),
                                  ...(props.delivery ? { delivery: props.delivery } : {}),
                                  ...(brand && !barTab ? { areaId: brand.id } : {})
                              }
                          }
                      ]),
                // A note written before the check existed: saved right after it opens, so it is on the first ticket.
                ...(!props.order && !offline.orderId && heldNote?.note
                    ? [
                          {
                              id: `note:${crypto.randomUUID()}`,
                              kind: "note",
                              payload: { orderId, note: heldNote.note, target: heldNote.target }
                          }
                      ]
                    : []),
                ...(drafts.length
                    ? [
                          {
                              id: `add:${drafts[0]?.id ?? orderId}`,
                              kind: "add",
                              payload: {
                                  orderId,
                                  lines: drafts.map((d) => ({
                                      id: d.id,
                                      ...(d.custom ? { productId: null, custom: d.custom } : { productId: d.product.id }),
                                      quantity: d.quantity,
                                      course: d.course,
                                      held: d.held ?? false,
                                      seat: d.seat,
                                      modifierIds: d.modifierIds,
                                      ...(d.modifierTexts && Object.keys(d.modifierTexts).length > 0
                                          ? { modifierTexts: d.modifierTexts }
                                          : {}),
                                      note: d.note,
                                      set: d.set,
                                      ...(d.price !== undefined ? { price: d.price } : {})
                                  }))
                              }
                          }
                      ]
                    : []),
                // Later courses wait on the check for "Fire next" (model/courses).
                {
                    id: `send:${crypto.randomUUID()}`,
                    kind: "send",
                    payload: { orderId, course: null, hold: true }
                }
            ];
            const result = await queue.submit(ops);
            // Refused (an item ran out while it was on the screen): the round stays, to take that one off and send again.
            if (
                !refusedAny(
                    result,
                    ops.filter((op) => op.kind !== "send" && op.kind !== "note").map((op) => op.id)
                )
            )
                setDrafts([]);
            if (result.left > 0) toast.show({ title: t("offline.queued") });
            else if (result.refused.length === 0) {
                toast.show({ title: t("order.sent") });
                // Everything reached the kitchen: a shared device that asks per order can hand over now.
                window.dispatchEvent(new Event(ORDER_SENT_EVENT));
            }
        } catch (caught) {
            // Not even queued (storage full): the drafts stay on screen.
            toast.show({ title: t("errors.saveFailed"), body: (caught as Error).message });
        } finally {
            setSending(false);
        }
    };

    useEffect(() => {
        if (!payNext || sending) return;
        // A send that failed left the drafts on screen: nothing to pay yet.
        if (drafts.length > 0) return setPayNext(false);
        if (props.order && props.order.lines.length > 0 && queue.waiting === 0) {
            setPayNext(false);
            setPaying(true);
        }
    }, [payNext, sending, drafts.length, props.order, queue.waiting]);

    /** "Marchar": the next course held on the check goes to the kitchen now. */
    const fireNext = async () => {
        if (!props.order || held === null || sending) return;
        setSending(true);
        try {
            const result = await queue.submit([
                {
                    id: `send:${crypto.randomUUID()}`,
                    kind: "send",
                    payload: { orderId: props.order.id, course: held }
                }
            ]);
            if (result.left > 0) toast.show({ title: t("offline.queued") });
            else if (result.refused.length === 0)
                toast.show({
                    title: t("courses.fired", { course: t(`order.courses.${courseKey(held)}`) })
                });
        } catch (caught) {
            toast.show({ title: t("errors.saveFailed"), body: (caught as Error).message });
        } finally {
            setSending(false);
        }
    };

    /** Seats moved here and not yet back from the server: shown at once, dropped again if refused. */
    const [movedSeats, setMovedSeats] = useState<ReadonlyMap<string, number>>(new Map());
    const seatOf = (l: LineView) => movedSeats.get(l.id) ?? l.seat;
    const moveSeat = (line: LineView, to: number) => {
        if (seatOf(line) === to) return;
        const forget = () =>
            setMovedSeats((all) => {
                const next = new Map(all);
                next.delete(line.id);
                return next;
            });
        setMovedSeats((all) => new Map(all).set(line.id, to));
        unwrap(() => setLineSeatAction({ lineId: line.id, seat: to }), t("errors.saveFailed"))
            .then(() => props.onChanged())
            .catch((caught: Error) => {
                forget();
                toast.show({ title: t("errors.saveFailed"), body: caught.message });
            });
    };
    // A move stays shown until the check read back carries it.
    useEffect(() => {
        setMovedSeats((all) => {
            const lines = props.order?.lines ?? [];
            const left = new Map(
                [...all].filter(([id, seat]) => lines.some((l) => l.id === id && l.seat !== seat))
            );
            return left.size === all.size ? all : left;
        });
    }, [props.order?.lines]);
    const seatOptions = [
        { value: "0", label: t("seats.shared") },
        ...Array.from({ length: Math.max(covers, ...sent.map((l) => l.seat)) }, (_, i) => ({
            value: String(i + 1),
            label: t("seats.seat", { seat: i + 1 })
        }))
    ];

    /** A sent line made again at no charge; its station gets the order at once. */
    const remake = (line: LineView, reason: string) =>
        unwrap(
            () => remakeLineAction({ id: crypto.randomUUID(), lineId: line.id, reason }),
            t("errors.saveFailed")
        ).then((answer) => {
            toast.show({ title: t("remake.done", { name: line.name }) });
            kitchenNotice(answer.orderId, answer.fired, answer.printed);
            props.onChanged();
        });

    /** "Otra ronda": the last round fired, back as drafts at today's menu, to be checked and sent. */
    const repeat = () => {
        const round = repeatRound(sent, props.menu.products);
        setDrafts((all) => [
            ...all,
            ...round.lines.map((l) => ({ id: crypto.randomUUID(), ...l, set: [] }))
        ]);
        if (round.missing > 0)
            toast.show({ title: t("order.repeatMissing", { count: round.missing }) });
    };

    // No confirm on the hot path: the line goes at once and the note offers it back.
    // The version shown goes with it, so a line another device just changed is not removed blind.
    const remove = (line: { id: string; name: string }, reason = "", pin?: string) =>
        unwrap(
            () => removeLineAction({ lineId: line.id, version: props.order?.version, reason, pin }),
            t("errors.saveFailed")
        ).then(() => {
            props.onChanged();
            toast.show({
                key: `removed:${line.id}`,
                title: t("orders.removed", { name: line.name }),
                life: 10_000,
                actions: [
                    {
                        label: t("orders.undo"),
                        run: async () => {
                            const answer = await restoreLineAction({ lineId: line.id });
                            props.onChanged();
                            return answer.ok ? null : answer.error;
                        }
                    }
                ]
            });
        });
    /** A pending line: at once, a failure said in a note. A sent one goes through the manager's dialog, which says its own. */
    /** Money on a check: the line stays, dimmed, until the server has taken it off. */
    const [removingLine, setRemovingLine] = useState<string | null>(null);
    const removePending = (line: { id: string; name: string }) => {
        setRemovingLine(line.id);
        return remove(line)
            .catch((caught: Error) => {
                props.onChanged();
                toast.show({ title: t("errors.saveFailed"), body: caught.message });
            })
            .finally(() => setRemovingLine(null));
    };

    const nothingToSend = drafts.length === 0 && !firesSomething;

    /** The item tapped on the check: what Remove, Duplicate, Discount and Notes act on. */
    const [selected, setSelected] = useState<{ kind: "draft" | "line"; id: string } | null>(null);
    const chosenDraft =
        selected?.kind === "draft" ? (drafts.find((d) => d.id === selected.id) ?? null) : null;
    const chosenLine =
        selected?.kind === "line" ? (shown.find((l) => l.id === selected.id) ?? null) : null;
    const chooseItem = (kind: "draft" | "line", id: string) =>
        setSelected((c) => (c?.kind === kind && c.id === id ? null : { kind, id }));
    /** Nothing of it reached a station: it comes off with no reason asked. */
    const unsent = (l: LineView) =>
        l.status === "pending" ||
        (l.status === SET_STATUS &&
            !l.sentAt &&
            dishesOf(l.id).every((d) => d.status === "pending"));
    /** A saved line as a new draft at today's menu (its options found again by name), or null when it can no longer be sold here. */
    const copyOf = (l: LineView): Draft | null => {
        const copy = repeatRound(
            [{ ...l, sentAt: l.sentAt ?? l.createdAt ?? "unsent" }],
            props.menu.products
        ).lines[0];
        if (!copy || !onSale(copy.product) || copy.product.setMenu || copy.product.buffet)
            return null;
        return { id: crypto.randomUUID(), ...copy, set: [] };
    };
    const chosenState: bar.ChosenLine | null = chosenDraft
        ? { kind: "draft", setMenu: Boolean(chosenDraft.product.setMenu) }
        : chosenLine
          ? {
                kind: "line",
                status: chosenLine.status,
                setMenu: chosenLine.status === SET_STATUS,
                unsent: unsent(chosenLine),
                onMenu: copyOf(chosenLine) !== null
            }
          : null;
    const left = props.order ? Math.max(0, props.order.totals.total - props.order.paid) : 0;
    const actionState: bar.OrderActionState = {
        hasOrder: Boolean(props.order),
        drafts: drafts.length,
        left,
        paid: props.order?.paid ?? 0,
        firesSomething,
        sending,
        chosen: chosenState,
        checkSent
    };
    const can = bar.orderActions(actionState, closable);
    const reasonOf = (action: bar.OrderAction) => {
        const reason = bar.blockedReason(action, actionState, closable);
        return reason === null
            ? undefined
            : reason === "empty"
              ? t("order.noLines")
              : t(`orderActions.${reason}`);
    };
    /** The item of the round whose kitchen notes are open. */
    const [noting, setNoting] = useState<string | null>(null);
    const notingDraft = noting ? drafts.find((d) => d.id === noting) : undefined;
    /** A second tap on a chosen item of the round opens it: its options, its set menu's dishes, or its notes. */
    const openDraft = (d: Draft) => {
        if (isSetMenu(d.product)) return setChoosing({ product: d.product, draft: d });
        if (groupsOf(d.product).length > 0) return setPicking({ product: d.product, draft: d });
        setNoting(d.id);
    };
    const removeChosen = () => {
        if (chosenDraft) {
            const gone = chosenDraft;
            setDrafts((all) => all.filter((d) => d.id !== gone.id));
            setSelected(null);
            return;
        }
        if (!chosenLine) return;
        const kind = bar.removeKind(chosenState);
        // Already at a station: a void, through the approval and the log (lib/voids), never straight off.
        if (kind === "void") setRemoving(chosenLine);
        else if (kind === "unsent") void removePending(chosenLine);
        setSelected(null);
    };
    const removeAll = () => {
        const kind = bar.removeAllKind(actionState, closable);
        if (kind === "drafts") {
            const round = drafts;
            setDrafts([]);
            setSelected(null);
            toast.show({
                key: "round-cleared",
                title: t("orderActions.roundCleared", { count: round.length }),
                life: 10_000,
                actions: [
                    {
                        label: t("orders.undo"),
                        run: async () => {
                            setDrafts((all) => [
                                ...round,
                                ...all.filter((d) => !round.some((r) => r.id === d.id))
                            ]);
                            return null;
                        }
                    }
                ]
            });
        } else if (kind === "close") void closeTable();
        else if (kind === "void") setVoiding(true);
    };
    const duplicateChosen = () => {
        const copy = chosenDraft
            ? { ...chosenDraft, id: crypto.randomUUID() }
            : chosenLine
              ? copyOf(chosenLine)
              : null;
        if (!copy) return;
        setDrafts((all) => [...all, copy]);
        setSelected({ kind: "draft", id: copy.id });
        toast.show({ title: t("orderActions.duplicated", { name: copy.product.name }) });
    };

    /** The split being charged: kept while its parts are paid one by one, dropped once the check is settled. */
    const [splitPlan, setSplitPlan] = useState<SplitPlan | null>(null);
    const [splitting, setSplitting] = useState(false);
    /** The part of the split the payment open is for. */
    const [payingPart, setPayingPart] = useState<{ index: number; amount: number } | null>(null);
    const openSplit = () => {
        // A split with nothing paid yet follows the bill; one being paid keeps its amounts.
        if (!splitPlan || (splitPlan.paid.length === 0 && splitPlan.base !== left))
            setSplitPlan(newPlan(left, Math.max(2, covers)));
        setSplitting(true);
    };

    // The bar keeps what a server reaches for on every table; the rest waits in More.
    const barActions: BarAction[] = [
        { id: "back", icon: ArrowLeft, label: t("orderActions.back"), onClick: props.onClose },
        {
            id: "split",
            icon: Split,
            label: t("orderActions.split"),
            disabled: !can.split,
            reason: reasonOf("split"),
            onClick: openSplit
        },
        {
            id: "remove",
            icon: Trash2,
            label: t(`orderActions.${bar.removeLabel(bar.removeKind(chosenState))}`),
            danger: true,
            disabled: !can.remove,
            reason: reasonOf("remove"),
            onClick: removeChosen
        },
        {
            id: "bill",
            icon: Receipt,
            label: t("order.bill"),
            disabled: !can.bill,
            reason: reasonOf("bill"),
            onClick: () => void askBill()
        },
        // Shown while a course is held even with new items: a button that came and went would move the bar under the finger.
        ...(held !== null
            ? [
                  {
                      id: "fireNext",
                      icon: SkipForward,
                      label: t("courses.fireNext", {
                          course: t(`order.courses.${courseKey(held)}`)
                      }),
                      disabled: sending || drafts.length > 0,
                      reason: drafts.length > 0 ? t("orderActions.sendFirst") : undefined,
                      onClick: () => void fireNext()
                  }
              ]
            : [])
    ];
    const moreActions: BarAction[] = [
        {
            id: "discount",
            icon: Percent,
            label: t("orderActions.discount"),
            disabled: !can.discount,
            reason: reasonOf("discount"),
            onClick: () =>
                setDiscounting(chosenLine && chosenLine.status !== "void" ? chosenLine : "order")
        },
        {
            id: "duplicate",
            icon: CopyPlus,
            label: t("orderActions.duplicate"),
            disabled: !can.duplicate,
            reason: reasonOf("duplicate"),
            onClick: duplicateChosen
        },
        {
            id: "notes",
            icon: MessageSquareText,
            label: t("orderActions.notes"),
            disabled: !can.notes,
            reason: reasonOf("notes"),
            onClick: () => (chosenDraft ? setNoting(chosenDraft.id) : setCheckNoting(true))
        },
        {
            id: "removeAll",
            icon: ListX,
            label: t("orderActions.removeAll"),
            danger: true,
            disabled: !can.removeAll,
            reason: reasonOf("removeAll"),
            onClick: removeAll
        }
    ];
    // Both always in place, so nothing moves under the finger: Send is filled while there is something new, Charge once there is not.
    // Charge with a new round sends it first and opens the payment once the kitchen has it.
    const charge = () => {
        if (drafts.length === 0) return setPaying(true);
        setPayNext(true);
        void send();
    };
    const barPrimary: BarAction[] = [
        {
            id: "charge",
            icon: Euro,
            label: t("order.pay"),
            filled: nothingToSend,
            disabled: !can.charge,
            reason: reasonOf("charge"),
            onClick: charge
        },
        {
            id: "send",
            icon: Send,
            label: t("order.send"),
            filled: !nothingToSend,
            disabled: !can.send,
            reason: reasonOf("send"),
            onClick: () => void send()
        }
    ];
    return (
        // An open table takes the whole screen, as on Toast and Lightspeed: on a tablet the menu fills the
        // left and the check the right; on a handheld they stack. "Back to the floor" returns to the plan.
        <section
            data-order-screen
            className="flex min-h-0 w-full min-w-0 flex-1 flex-col bg-background lg:grid lg:grid-cols-[minmax(8rem,11rem)_minmax(0,1fr)_26rem] lg:grid-rows-[auto_auto_minmax(0,1fr)_auto_auto] lg:[grid-template-areas:'top_top_top'_'rail_chips_lines'_'rail_menu_lines'_'rail_menu_foot'_'bar_bar_bar']"
        >
            <div className="contents lg:block lg:min-w-0 lg:[grid-area:top]">
                {!props.order && props.table.dirtySince ? (
                    <div className="flex min-w-0 items-center gap-2 border-b bg-stone-500/10 p-2">
                        <SprayCan className="size-5 shrink-0" aria-hidden />
                        <span className="min-w-0 flex-1 truncate text-sm">
                            {t("floor.dirtyFor", {
                                count: minutesSince(Date.parse(props.table.dirtySince), Date.now())
                            })}
                        </span>
                        <Button
                            className={TOUCH}
                            variant="outline"
                            disabled={cleaning}
                            onClick={() => {
                                setCleaning(true);
                                unwrap(
                                    () => markTableCleanAction({ tableId: props.table.id }),
                                    t("errors.saveFailed")
                                )
                                    .then(props.onChanged)
                                    .catch((caught: Error) =>
                                        toast.show({
                                            title: t("errors.saveFailed"),
                                            body: caught.message
                                        })
                                    )
                                    .finally(() => setCleaning(false));
                            }}
                        >
                            {t("floor.markClean")}
                        </Button>
                    </div>
                ) : null}
                {earlier && mayChecks ? (
                    <div className="flex min-w-0 items-center gap-2 border-b bg-sky-500/10 p-2">
                        <Receipt className="size-5 shrink-0" aria-hidden />
                        <span
                            className="min-w-0 flex-1 truncate text-sm"
                            title={earlier.ticketNo ?? ""}
                        >
                            {t("refund.lastPaid", {
                                ticket: earlier.ticketNo ?? "",
                                amount: money(earlier.total)
                            })}
                        </span>
                        <Button
                            className={TOUCH}
                            variant="outline"
                            disabled={drafts.length > 0}
                            onClick={() => setReopening(true)}
                        >
                            <RotateCcw aria-hidden /> {t("refund.reopen")}
                        </Button>
                    </div>
                ) : null}
                <header className="flex min-w-0 shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b px-3 py-2">
                    {/* Who the check is for, big enough to read across the pass: the table's number, or what a counter check is. */}
                    <span
                        className="flex h-10 min-w-10 max-w-[7rem] shrink-0 items-center justify-center rounded-xl bg-primary px-2.5 text-lg font-bold tabular-nums text-primary-foreground sm:h-12 sm:min-w-12 sm:text-xl"
                        data-table-badge
                        aria-hidden
                    >
                        {props.takeaway ? (
                            isDelivery ? (
                                <Bike className="size-6" />
                            ) : barTab ? (
                                <Beer className="size-6" />
                            ) : (
                                <ShoppingBag className="size-6" />
                            )
                        ) : (
                            <span className="truncate" title={props.table.name}>
                                {props.table.name}
                            </span>
                        )}
                    </span>
                    <div className="flex min-w-0 flex-1 basis-0 flex-col">
                        <h2 className="truncate text-lg font-semibold">
                            {isDelivery
                                ? t("delivery.title", {
                                      name:
                                          props.order?.delivery?.name ??
                                          props.delivery?.name ??
                                          props.order?.label ??
                                          ""
                                  })
                                : barTab
                                  ? t("barTabs.title", {
                                        name: props.order?.label || props.tab || t("barTabs.noName")
                                    })
                                  : props.takeaway
                                    ? props.order?.pickupNo
                                        ? t("takeaway.no", { no: props.order.pickupNo })
                                        : t("takeaway.new")
                                    : `${t("floor.table")} ${props.table.name}`}
                        </h2>
                        {props.order?.updatedByName ? (
                            <span
                                className="truncate text-xs text-muted-foreground"
                                title={props.order.updatedByName}
                            >
                                {t("orders.lastChange", { name: props.order.updatedByName })}
                            </span>
                        ) : null}
                    </div>
                    {/* The total stays in sight whatever is open below: the menu, the check, or a phone's half of either. */}
                    <span className="flex shrink-0 flex-col items-end">
                        <span className="text-xs text-muted-foreground">{t("order.total")}</span>
                        <span
                            className="whitespace-nowrap text-xl font-bold tabular-nums max-[360px]:text-lg"
                            data-testid="order-total-head"
                        >
                            {money(preview.total)}
                        </span>
                    </span>
                    {props.takeaway && props.order?.pickupNo ? (
                        <PickupButtons
                            order={props.order}
                            onChanged={props.onChanged}
                            onClose={props.onClose}
                        />
                    ) : null}
                    {/* Guests, course and seat share one row: on a handheld every line of height is menu the waiter does not see. */}
                    <div
                        className={cn(
                            "flex w-full min-w-0 flex-wrap items-center gap-2 lg:w-auto lg:flex-nowrap",
                            !viewTable && "max-sm:hidden"
                        )}
                    >
                        <span
                            className={cn(
                                "shrink-0 items-center gap-1 rounded-lg border px-0.5",
                                props.takeaway ? "hidden" : "flex"
                            )}
                            role="group"
                            aria-label={t("floor.covers", { count: covers })}
                        >
                            <Button
                                className={TOUCH}
                                variant="ghost"
                                size="icon"
                                aria-label={t("order.fewerGuests")}
                                disabled={covers <= 1}
                                onClick={() => changeCovers(covers - 1)}
                            >
                                <Minus aria-hidden />
                            </Button>
                            <span
                                className="flex min-w-10 items-center justify-center gap-1 font-semibold tabular-nums"
                                title={t("floor.covers", { count: covers })}
                            >
                                <Users className="size-4" aria-hidden /> {covers}
                            </span>
                            <Button
                                className={TOUCH}
                                variant="ghost"
                                size="icon"
                                aria-label={t("order.moreGuests")}
                                onClick={() => changeCovers(covers + 1)}
                            >
                                <Plus aria-hidden />
                            </Button>
                        </span>
                        <div className="min-w-[5.5rem] flex-1 basis-0 lg:w-48 lg:flex-none lg:basis-auto">
                            <Select
                                className={TOUCH_ROW}
                                aria-label={t("order.course")}
                                value={String(course)}
                                onValueChange={(c) => setCourse(Number(c))}
                                options={COURSES.map((c) => ({
                                    value: c,
                                    label: `${t("order.course")}: ${t(`order.courses.${c}`)}`
                                }))}
                            />
                        </div>
                        {covers > 1 ? (
                            <div className="min-w-[5.5rem] flex-1 basis-0 lg:w-48 lg:flex-none lg:basis-auto">
                                <Select
                                    className={TOUCH_ROW}
                                    aria-label={t("seats.label")}
                                    value={String(Math.min(seat, covers))}
                                    onValueChange={(s) => setSeat(Number(s))}
                                    options={[
                                        {
                                            value: "0",
                                            label: `${t("seats.label")}: ${t("seats.shared")}`
                                        },
                                        ...Array.from({ length: covers }, (_, i) => ({
                                            value: String(i + 1),
                                            label: t("seats.seat", { seat: i + 1 })
                                        }))
                                    ]}
                                />
                            </div>
                        ) : null}
                    </div>
                </header>
                <PdaTabs
                    pane={pane}
                    onPane={setPane}
                    count={shown.length + drafts.length + queuedDrafts.length}
                    waiting={queue.waiting}
                />
                <div className={cn("contents", !viewTable && "max-sm:hidden")}>
                    {isDelivery ? (
                        <DeliveryStrip
                            address={
                                props.order?.delivery?.address ??
                                (props.delivery ? addressLine(props.delivery) : "")
                            }
                            wantedAt={
                                props.order?.delivery?.wantedAt ?? props.delivery?.wantedAt ?? null
                            }
                            payment={props.order?.delivery?.payment ?? props.delivery?.payment}
                            missing={belowMinimum(goods, deliveryTerms)}
                            toFree={toFreeDelivery(goods, deliveryTerms)}
                            money={money}
                            onEdit={
                                props.order?.delivery ? () => setEditingDelivery(true) : undefined
                            }
                        />
                    ) : null}
                    {props.order?.customer ? (
                        <div className="flex min-w-0 items-center gap-2 border-b px-3 py-1.5">
                            <Button
                                className={cn("min-w-0 max-w-full", TOUCH)}
                                size="sm"
                                variant="ghost"
                                onClick={() => setCustomering(true)}
                                title={props.order.customer.name}
                            >
                                <User aria-hidden />{" "}
                                <span className="min-w-0 truncate" data-testid="check-customer">
                                    {props.order.customer.name || t("customers.erasedName")}
                                </span>
                            </Button>
                        </div>
                    ) : null}
                </div>
                {checkNote.note ? (
                    // The note on the whole check, and which station it goes to; tapped, it is changed or taken off.
                    <div
                        className="flex min-w-0 items-center gap-2 border-b px-3 py-1.5"
                        data-check-note
                    >
                        {checkSent ? (
                            // Sent: the tickets carry it as it was, so it reads here and is no longer changed.
                            <div
                                className="flex min-w-0 max-w-full flex-[1_1_16rem] items-center gap-2 text-sm"
                                title={checkNote.note}
                                aria-label={t("checkNote.sent", { note: checkNote.note })}
                                data-check-note-locked
                            >
                                <StickyNote
                                    aria-hidden
                                    className="size-4 shrink-0 text-warning-ink"
                                />
                                <span className="min-w-0 flex-1 truncate">{checkNote.note}</span>
                                <Badge variant="neutral" className="shrink-0">
                                    {t(`checkNote.targets.${checkNote.target}`)}
                                </Badge>
                            </div>
                        ) : (
                            <Button
                                className={cn(
                                    "h-auto min-w-0 max-w-full flex-[1_1_16rem] justify-start text-start",
                                    TOUCH
                                )}
                                size="sm"
                                variant="ghost"
                                onClick={() => setCheckNoting(true)}
                                title={checkNote.note}
                                aria-label={t("checkNote.edit")}
                            >
                                <StickyNote aria-hidden className="text-warning-ink" />
                                <span className="min-w-0 flex-1 truncate">{checkNote.note}</span>
                                <Badge variant="neutral" className="shrink-0">
                                    {t(`checkNote.targets.${checkNote.target}`)}
                                </Badge>
                            </Button>
                        )}
                    </div>
                ) : null}
                {props.order ? (
                    <AllergyBanner allergies={allergies}>
                        <Button
                            className={TOUCH}
                            size="sm"
                            variant="outline"
                            onClick={() => setAllergic(true)}
                        >
                            {t("allergy.change")}
                        </Button>
                    </AllergyBanner>
                ) : null}
            </div>
            <div
                className={cn(
                    "flex min-w-0 shrink-0 flex-col gap-2 border-b px-3 py-2 max-sm:border-b-0 lg:[grid-area:chips]",
                    offMenu && "max-sm:hidden"
                )}
            >
                {props.takeaway && !barTab && brands.length > 0 ? (
                    // Which brand this order is for: picked before the first round, then fixed (its menu, prices and papers).
                    <div
                        className="flex min-w-0 items-center gap-2 overflow-x-auto"
                        role="group"
                        aria-label={t("brands.pick")}
                    >
                        <span className="shrink-0 text-xs text-muted-foreground">
                            {t("brands.pick")}
                        </span>
                        {props.order ? (
                            <Badge variant="neutral" className="shrink-0">
                                {brand?.name ?? t("brands.none")}
                            </Badge>
                        ) : (
                            [
                                { id: null, name: t("brands.none") },
                                ...brands.map((b) => ({
                                    id: b.id as string | null,
                                    name: b.name ?? ""
                                }))
                            ].map((b) => (
                                <Button
                                    key={b.id ?? "none"}
                                    type="button"
                                    size="sm"
                                    className="shrink-0"
                                    variant={brandId === b.id ? "secondary" : "outline"}
                                    aria-pressed={brandId === b.id}
                                    onClick={() => setBrandId(b.id)}
                                >
                                    {b.name}
                                </Button>
                            ))
                        )}
                    </div>
                ) : null}
                <ProductSearch
                    value={query}
                    onChange={setQuery}
                    onSubmit={takeCode}
                    large={props.basic}
                >
                    <CameraScanButton onCode={scanned} large={props.basic} />
                    <Button type="button" variant="outline" className={cn("shrink-0", TOUCH)} onClick={() => setCustomizing(true)}>
                        <Plus aria-hidden /> {t("order.custom.button")}
                    </Button>
                </ProductSearch>
                {/* The category open, named large over its products, where the rail beside it says which one is lit. */}
                {!searching && category ? (
                    <h3
                        className="hidden truncate text-2xl font-bold lg:block"
                        title={categoryName(category)}
                    >
                        {categoryName(category)}
                    </h3>
                ) : null}
                <CategoryChips
                    className="lg:hidden"
                    categories={props.menu.categories}
                    current={searching ? null : category}
                    basic={props.basic}
                    onPick={(id) => {
                        setCategory(id);
                        setQuery("");
                    }}
                />
            </div>
            <CategoryRail
                categories={props.menu.categories}
                current={searching ? null : category}
                basic={props.basic}
                onPick={(id) => {
                    setCategory(id);
                    setQuery("");
                }}
            />
            {searching && products.length === 0 ? (
                <div
                    className={cn(
                        "min-h-0 min-w-0 flex-1 overflow-y-auto lg:[grid-area:menu]",
                        offMenu && "max-sm:hidden"
                    )}
                >
                    <NoMatch query={query} onClear={() => setQuery("")} />
                </div>
            ) : null}
            {!searching && products.length === 0 ? (
                <div
                    className={cn(
                        "flex min-h-0 min-w-0 flex-1 flex-col items-center justify-center p-4 lg:[grid-area:menu]",
                        offMenu && "max-sm:hidden"
                    )}
                >
                    <EmptyState
                        bare
                        icon={<LayoutGrid aria-hidden />}
                        title={t("menu.empty")}
                        description={props.manager ? t("menu.emptyManager") : undefined}
                        action={
                            props.manager ? (
                                <Button asChild className={TOUCH} variant="outline">
                                    <Link href="/hospitality/menu">{t("tabs.menu")}</Link>
                                </Button>
                            ) : undefined
                        }
                    />
                </div>
            ) : null}
            <div
                data-touch-grid
                className={cn(
                    "grid min-h-36 flex-1 auto-rows-min gap-2 overflow-y-auto p-3 lg:[grid-area:menu]",
                    props.basic
                        ? "grid-cols-2 md:grid-cols-3 xl:grid-cols-4"
                        : "grid-cols-2 min-[400px]:grid-cols-3 md:grid-cols-4 xl:grid-cols-5",
                    products.length === 0 && "hidden",
                    offMenu && "max-sm:hidden"
                )}
            >
                {products.map((p) => {
                    const selling = p.available && onSale(p);
                    const clash = allergenClash(p.allergens, allergies);
                    return (
                        <ProductTile
                            key={p.id}
                            imageUrl={p.imageUrl}
                            hue={categoryColor(props.menu.categories, p.categoryId)}
                            icon={iconOf.get(p.categoryId)}
                            name={<Highlight text={p.name} query={query} />}
                            title={p.name}
                            price={
                                !p.available
                                    ? t("menu.soldOut")
                                    : !selling
                                      ? t("schedule.notNow")
                                      : p.openPrice
                                        ? t("product.openPriceShort")
                                        : money(area?.prices[p.id] ?? p.price)
                            }
                            selling={selling}
                            basic={props.basic}
                            onAdd={() => add(p)}
                            note={
                                clash.length > 0 ? (
                                    <span className="self-start rounded-md bg-background px-1.5 py-0.5 text-foreground">
                                        <ClashMark clash={clash} />
                                    </span>
                                ) : undefined
                            }
                        />
                    );
                })}
                {/* Floats at the foot of the menu as it scrolls, as on the counter POS screens: pick 3, tap the product. */}
                <QuantityStrip value={times} onChange={setTimes} />
            </div>
            {/* A fixed share of the height: a line added never shrinks the menu under the waiter's finger. */}
            <div
                className={cn(
                    "min-h-16 overflow-y-auto border-t px-3 py-2 sm:h-[30%] lg:h-auto lg:border-s lg:border-t-0 lg:[grid-area:lines]",
                    viewLines ? "max-sm:min-h-0 max-sm:flex-1" : "max-sm:hidden"
                )}
                aria-label={t("order.lines")}
                role="list"
            >
                {shown.length === 0 && drafts.length === 0 && queuedDrafts.length === 0 ? (
                    <p className={cn(HINT, "py-3 text-center")}>{t("order.noLines")}</p>
                ) : null}
                {shown.map((l) => (
                    <div
                        key={l.id}
                        role="listitem"
                        data-chosen={chosenLine?.id === l.id || undefined}
                        inert={removingLine === l.id || undefined}
                        className={cn(
                            "flex min-w-0 flex-col rounded-md border-b border-border/60 last:border-b-0",
                            chosenLine?.id === l.id &&
                                "bg-primary/10 ring-2 ring-inset ring-primary",
                            removingLine === l.id && removingRow
                        )}
                    >
                        <div
                            className={`flex min-h-8 min-w-0 items-center gap-2 py-1 text-sm ${TOUCH_ROW}`}
                        >
                            <button
                                type="button"
                                className="flex min-w-0 flex-1 items-center gap-2 self-stretch rounded-md text-start outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                aria-pressed={chosenLine?.id === l.id}
                                aria-label={
                                    chosenLine?.id === l.id
                                        ? t("orderActions.chosen", { name: l.name })
                                        : undefined
                                }
                                onClick={() => chooseItem("line", l.id)}
                            >
                                <span className="w-6 shrink-0 text-end tabular-nums">
                                    {l.quantity}
                                </span>
                                <LineName
                                    name={l.name}
                                    extras={[
                                        l.remakeOf ? t("remake.badge") : "",
                                        seatOf(l) > 0 ? t("seats.seat", { seat: seatOf(l) }) : "",
                                        ...(l.status === SET_STATUS && !buffetOf(l)
                                            ? []
                                            : l.modifiers.map((m) => modifierLabel(m, without))),
                                        l.status === SET_STATUS
                                            ? ""
                                            : t(`order.courses.${courseKey(l.course)}`),
                                        l.note
                                    ]}
                                    clash={clashOfLine(l)}
                                />
                            </button>
                            {covers > 1 ? (
                                <Select
                                    className={cn(
                                        "hidden w-24 shrink-0 sm:flex lg:hidden",
                                        TOUCH_ROW
                                    )}
                                    aria-label={t("seats.move", { name: l.name })}
                                    value={String(seatOf(l))}
                                    onValueChange={(v) => moveSeat(l, Number(v))}
                                    options={seatOptions}
                                />
                            ) : null}
                            <span
                                className={cn(
                                    settingType.small,
                                    "hidden shrink-0 text-muted-foreground sm:inline"
                                )}
                            >
                                {l.status === SET_STATUS
                                    ? t(
                                          `order.status.${lineStatus(setStatus(dishesOf(l.id).map((d) => d.status)))}`
                                      )
                                    : l.status === "pending" && !firesNow(l, sent, true)
                                      ? t("courses.held")
                                      : t(`order.status.${lineStatus(l.status)}`)}
                            </span>
                            {l.promoName && (l.promoOff ?? 0) > 0 ? (
                                <Badge
                                    className="max-w-28 shrink-0 truncate bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
                                    title={`${l.promoName} -${money(l.promoOff ?? 0)}`}
                                >
                                    {l.promoName}
                                </Badge>
                            ) : null}
                            <span
                                className={cn(
                                    "w-20 shrink-0 text-end tabular-nums",
                                    (l.discount || (l.promoOff ?? 0) > 0) &&
                                        "text-emerald-700 dark:text-emerald-400"
                                )}
                            >
                                {money(lineTotal(l))}
                            </span>
                            <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                    <Button
                                        className={TOUCH}
                                        variant="ghost"
                                        size="icon"
                                        aria-label={t("order.lineActions", { name: l.name })}
                                    >
                                        <MoreHorizontal aria-hidden />
                                    </Button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align="end" className="min-w-52">
                                    {/* A handheld has no room for the seat picker on the line: the seats are here instead. */}
                                    {covers > 1
                                        ? seatOptions
                                              .filter((o) => o.value !== String(seatOf(l)))
                                              .map((o) => (
                                                  <DropdownMenuItem
                                                      key={o.value}
                                                      className={cn("sm:hidden lg:flex", TOUCH)}
                                                      onSelect={() => moveSeat(l, Number(o.value))}
                                                  >
                                                      <User aria-hidden />{" "}
                                                      {t("seats.moveTo", { seat: o.label })}
                                                  </DropdownMenuItem>
                                              ))
                                        : null}
                                    <DropdownMenuItem
                                        className={TOUCH}
                                        onSelect={() => setDiscounting(l)}
                                    >
                                        <Percent aria-hidden />{" "}
                                        {t("discount.line", { name: l.name })}
                                    </DropdownMenuItem>
                                    {l.status === "pending" || l.status === SET_STATUS ? null : (
                                        <DropdownMenuItem
                                            className={TOUCH}
                                            onSelect={() => setRemaking(l)}
                                        >
                                            <ChefHat aria-hidden /> {t("remake.title")}
                                        </DropdownMenuItem>
                                    )}
                                    <DropdownMenuItem
                                        className={cn("text-danger", TOUCH)}
                                        onSelect={() =>
                                            l.status === "pending" ||
                                            (l.status === SET_STATUS &&
                                                !l.sentAt &&
                                                dishesOf(l.id).every((d) => d.status === "pending"))
                                                ? removePending(l)
                                                : setRemoving(l)
                                        }
                                    >
                                        <Trash2 aria-hidden /> {t("order.remove")}
                                    </DropdownMenuItem>
                                </DropdownMenuContent>
                            </DropdownMenu>
                        </div>
                        {(() => {
                            const buffet = buffetOf(l);
                            const first = buffet
                                ? sent.find(
                                      (x) => x.productId === buffet.id && x.status === SET_STATUS
                                  )
                                : undefined;
                            if (!buffet || !props.order || first?.id !== l.id) return null;
                            const heads = sent.filter(
                                (x) => x.productId === buffet.id && x.status === SET_STATUS
                            );
                            const rounds = Math.max(
                                0,
                                ...sent.filter((x) => x.setOf === l.id).map((x) => x.round ?? 0)
                            );
                            return (
                                <BuffetBar
                                    orderId={props.order.id}
                                    product={buffet}
                                    people={heads.reduce((sum, h) => sum + h.quantity, 0)}
                                    startedAt={Date.parse(l.createdAt ?? "") || Date.now()}
                                    rounds={rounds}
                                    menu={props.menu}
                                    money={money}
                                    onChanged={props.onChanged}
                                    queue={queue}
                                />
                            );
                        })()}
                        {l.status === SET_STATUS && !buffetOf(l) ? (
                            <SetDishes
                                dishes={dishesOf(l.id)}
                                all={sent}
                                label={t("setMenu.dishesOf", { name: l.name })}
                                clashOf={clashOf}
                                onRemake={setRemaking}
                            />
                        ) : null}
                    </div>
                ))}
                {drafts.map((d) => (
                    <div
                        key={d.id}
                        role="listitem"
                        data-chosen={chosenDraft?.id === d.id || undefined}
                        className={cn(
                            `flex min-h-8 min-w-0 items-center gap-2 rounded-md border-b border-border/60 py-1 text-sm font-medium text-amber-700 last:border-b-0 dark:text-amber-400 ${TOUCH_ROW}`,
                            chosenDraft?.id === d.id &&
                                "bg-primary/10 ring-2 ring-inset ring-primary"
                        )}
                    >
                        <Button
                            className={TOUCH}
                            variant="ghost"
                            size="icon"
                            aria-label={t("order.less")}
                            onClick={() =>
                                setDrafts((all) =>
                                    all.flatMap((x) =>
                                        x.id !== d.id
                                            ? [x]
                                            : x.quantity > 1
                                              ? [{ ...x, quantity: x.quantity - 1 }]
                                              : []
                                    )
                                )
                            }
                        >
                            <Minus aria-hidden />
                        </Button>
                        <span className="w-6 shrink-0 text-end tabular-nums">{d.quantity}</span>
                        <Button
                            className={TOUCH}
                            variant="ghost"
                            size="icon"
                            aria-label={t("order.more")}
                            onClick={() =>
                                setDrafts((all) =>
                                    all.map((x) =>
                                        x.id === d.id
                                            ? { ...x, quantity: Math.min(x.quantity + 1, 99) }
                                            : x
                                    )
                                )
                            }
                        >
                            <Plus aria-hidden />
                        </Button>
                        <button
                            type="button"
                            className="flex min-w-0 flex-1 self-stretch rounded-md text-start outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            aria-pressed={chosenDraft?.id === d.id}
                            aria-label={
                                chosenDraft?.id === d.id
                                    ? t("order.change", { name: d.product.name })
                                    : undefined
                            }
                            onClick={() =>
                                chosenDraft?.id === d.id ? openDraft(d) : chooseItem("draft", d.id)
                            }
                        >
                            <LineName
                                name={d.product.name}
                                extras={[
                                    ...modifiersOf(d).map((m) => modifierLabel(m, without)),
                                    d.held ? t("kitchenNotes.hold") : "",
                                    d.note
                                ]}
                                clash={clashOfDraft(d)}
                            />
                        </button>
                        {chosenDraft?.id === d.id ? (
                            // The chosen line's note is one tap away on every screen, not only behind the action bar.
                            <Button
                                className={cn("shrink-0", TOUCH)}
                                variant="ghost"
                                size="icon"
                                aria-label={t("order.noteLine", { name: d.product.name })}
                                title={t("order.noteLine", { name: d.product.name })}
                                data-line-note
                                onClick={() => setNoting(d.id)}
                            >
                                <MessageSquareText aria-hidden />
                            </Button>
                        ) : null}
                        {(() => {
                            const meal = mealOf(d);
                            const combo = meal
                                ? props.menu.products.find((x) => x.id === meal.setId)
                                : undefined;
                            if (!meal || !combo || !isSetMenu(combo)) return null;
                            return (
                                <Button
                                    size="sm"
                                    variant="outline"
                                    className={cn("max-w-40 shrink-0", TOUCH)}
                                    onClick={() =>
                                        setChoosing({
                                            product: combo,
                                            draft: null,
                                            replaces: d,
                                            picks: [
                                                {
                                                    id: crypto.randomUUID(),
                                                    courseId: meal.courseId,
                                                    productId: d.product.id,
                                                    modifierIds: [...d.modifierIds]
                                                }
                                            ]
                                        })
                                    }
                                >
                                    <span
                                        className="truncate"
                                        title={t("menuKinds.makeMeal", {
                                            price: money(meal.extra)
                                        })}
                                    >
                                        {t("menuKinds.makeMeal", { price: money(meal.extra) })}
                                    </span>
                                </Button>
                            );
                        })()}
                        {d.product.setMenu && groupsOf(d.product).length > 0 ? (
                            <Button
                                size="sm"
                                variant="ghost"
                                className={cn("shrink-0", TOUCH)}
                                onClick={() => setPicking({ product: d.product, draft: d })}
                            >
                                {t("modifiers.addExtras")}
                            </Button>
                        ) : null}
                        {soldOut.has(d.product.id) ||
                        d.set.some((pick) => soldOut.has(pick.productId)) ? (
                            <span className="shrink-0 rounded bg-danger-soft px-1.5 text-xs font-semibold text-danger-ink">
                                {t("menu.soldOut")}
                            </span>
                        ) : null}
                        {d.seat > 0 ? (
                            <span className="shrink-0 text-xs">
                                {t("seats.short", { seat: d.seat })}
                            </span>
                        ) : null}
                        {d.product.setMenu ? null : (
                            <span className="shrink-0 text-xs">
                                {t(`order.courses.${courseKey(d.course)}`)}
                            </span>
                        )}
                        {d.product.openPrice ? (
                            // The amount typed can be changed until it is sent.
                            <Button
                                variant="ghost"
                                size="sm"
                                className={cn("w-20 shrink-0 justify-end px-1 tabular-nums", TOUCH)}
                                aria-label={t("order.openPriceChange", { name: d.product.name })}
                                onClick={() => setTyping({ product: d.product, draft: d })}
                            >
                                {money(
                                    lineTotal({
                                        ...priceOf(d),
                                        quantity: d.quantity,
                                        taxRateBp: d.product.taxRateBp,
                                        modifiers: modifiersOf(d)
                                    })
                                )}
                            </Button>
                        ) : (
                            <span className="w-20 shrink-0 text-end tabular-nums">
                                {money(
                                    lineTotal({
                                        ...priceOf(d),
                                        quantity: d.quantity,
                                        taxRateBp: d.product.taxRateBp,
                                        modifiers: modifiersOf(d)
                                    })
                                )}
                            </span>
                        )}
                    </div>
                ))}
                {queuedDrafts.map((d) => (
                    <div
                        key={d.id}
                        role="listitem"
                        data-queued-line
                        className={`flex min-h-8 min-w-0 items-center gap-2 border-b border-border/60 py-1 text-sm last:border-b-0 ${TOUCH_ROW}`}
                    >
                        <span className="w-6 shrink-0 text-end tabular-nums">{d.quantity}</span>
                        <div className="flex min-w-0 flex-1">
                            <LineName
                                name={d.product.name}
                                extras={[
                                    ...modifiersOf(d).map((m) => modifierLabel(m, without)),
                                    d.note
                                ]}
                            />
                        </div>
                        <span className="shrink-0 rounded bg-amber-500/15 px-1.5 text-xs font-semibold text-amber-800 dark:text-amber-300">
                            {t("offline.lineWaiting")}
                        </span>
                        <span className="w-20 shrink-0 text-end tabular-nums">
                            {money(
                                lineTotal({
                                    ...priceOf(d),
                                    quantity: d.quantity,
                                    taxRateBp: d.product.taxRateBp,
                                    modifiers: modifiersOf(d)
                                })
                            )}
                        </span>
                    </div>
                ))}
            </div>
            <footer
                className={cn(
                    "flex min-w-0 shrink-0 flex-col gap-2 border-t bg-background p-3 sm:gap-3 lg:border-s lg:[grid-area:foot]",
                    !viewLines && "max-sm:hidden"
                )}
            >
                {/* A phone picking from the menu reads the total in the header; the full sums come with the Order tab. */}
                <dl className="flex min-w-0 flex-col gap-1">
                    <TotalRow
                        show={preview.promotions > 0}
                        label={t("order.promotion")}
                        value={`-${money(preview.promotions)}`}
                        saving
                    />
                    <TotalRow
                        show={preview.surcharges > 0}
                        label={t("order.surcharge")}
                        value={money(preview.surcharges)}
                    />
                    <TotalRow
                        show={preview.service > 0}
                        label={t("order.service")}
                        value={money(preview.service)}
                    />
                    {preview.taxes.length > 0 ? (
                        <div className="flex min-w-0 items-baseline justify-between gap-3 max-sm:hidden">
                            <dt className={HINT}>{t("order.taxes")}</dt>
                            <dd className={cn(HINT, "tabular-nums")}>
                                {money(preview.taxes.reduce((sum, x) => sum + x.amount, 0))}
                            </dd>
                        </div>
                    ) : null}
                    {minimumSpend > 0 ? (
                        <div
                            className="flex min-w-0 items-baseline justify-between gap-3"
                            data-testid="minimum-spend"
                        >
                            <dt className={cn(HINT, "min-w-0 truncate")}>
                                {t("order.minimumSpend", { amount: money(minimumSpend) })}
                            </dt>
                            <dd
                                className={cn(
                                    settingType.small,
                                    "shrink-0 tabular-nums",
                                    toMinimum > 0
                                        ? "text-amber-700 dark:text-amber-400"
                                        : "text-muted-foreground"
                                )}
                            >
                                {toMinimum > 0
                                    ? t("order.minimumLeft", { amount: money(toMinimum) })
                                    : null}
                            </dd>
                        </div>
                    ) : null}
                    {preview.orderDiscount > 0 ? (
                        <div className="flex min-w-0 items-baseline justify-between gap-3">
                            <dt className={HINT}>{t("order.discounts")}</dt>
                            <dd
                                className={cn(
                                    settingType.body,
                                    "tabular-nums text-emerald-700 dark:text-emerald-400"
                                )}
                            >
                                -{money(preview.orderDiscount)}
                            </dd>
                        </div>
                    ) : null}
                    <div className="flex min-w-0 items-baseline justify-between gap-3">
                        <dt className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden text-sm font-medium text-muted-foreground">
                            <span className="truncate" title={t("order.total")}>
                                {t("order.total")}
                            </span>
                            {queue.waiting > 0 ? (
                                <Badge className="shrink-0" title={t("offline.waitingHint")}>
                                    {t("offline.waiting", { count: queue.waiting })}
                                </Badge>
                            ) : null}
                        </dt>
                        {/* The total is the one figure a waiter reads aloud: it never truncates; the label beside it gives way instead. */}
                        <dd
                            className="shrink-0 whitespace-nowrap text-2xl font-semibold tabular-nums max-[360px]:text-xl"
                            data-testid="order-total"
                        >
                            {money(preview.total)}
                        </dd>
                    </div>
                </dl>
            </footer>
            <OrderActionBar
                label={t("orderActions.bar")}
                actions={barActions}
                primary={barPrimary}
                className="lg:[grid-area:bar]"
            >
                <li className="flex">
                    <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <button
                                type="button"
                                data-bar-action="more"
                                aria-label={t("order.moreActions")}
                                title={t("order.moreActions")}
                                className={cn(
                                    BAR_BUTTON,
                                    "text-foreground hover:bg-muted",
                                    TOUCH_TALL
                                )}
                            >
                                <MoreHorizontal className="size-5 shrink-0" aria-hidden />
                                <span className="line-clamp-2 max-w-full whitespace-normal break-words">
                                    {t("orderActions.more")}
                                </span>
                            </button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" side="top" className="min-w-56">
                            {moreActions.map((action) => (
                                <DropdownMenuItem
                                    key={action.id}
                                    data-bar-action={action.id}
                                    className={TOUCH}
                                    variant={action.danger ? "danger" : "default"}
                                    disabled={action.disabled}
                                    onSelect={action.onClick}
                                >
                                    <action.icon aria-hidden />
                                    <span className="flex min-w-0 flex-col">
                                        <span className="truncate" title={action.label}>
                                            {action.label}
                                        </span>
                                        {action.disabled && action.reason ? (
                                            <span className="text-xs whitespace-normal text-muted-foreground">
                                                {action.reason}
                                            </span>
                                        ) : null}
                                    </span>
                                </DropdownMenuItem>
                            ))}
                            {props.order ? <DropdownMenuSeparator /> : null}
                            {props.order ? (
                                closable ? (
                                    <DropdownMenuItem
                                        className={TOUCH}
                                        disabled={drafts.length > 0}
                                        onSelect={closeTable}
                                    >
                                        <X aria-hidden /> {t("void.close")}
                                    </DropdownMenuItem>
                                ) : props.order.paid === 0 ? (
                                    <DropdownMenuItem
                                        className={TOUCH}
                                        disabled={drafts.length > 0}
                                        onSelect={() => setVoiding(true)}
                                    >
                                        <Ban aria-hidden /> {t("void.title")}
                                    </DropdownMenuItem>
                                ) : null
                            ) : null}
                            {props.order ? (
                                <>
                                    {props.order.status === "billed" && !unbilled ? (
                                        <DropdownMenuItem
                                            className={TOUCH}
                                            disabled={!mayCorrect}
                                            onSelect={() => setUnbilling(true)}
                                        >
                                            <RotateCcw aria-hidden />
                                            <span className="flex min-w-0 flex-col">
                                                <span
                                                    className="truncate"
                                                    title={t("correction.reopenBill")}
                                                >
                                                    {t("correction.reopenBill")}
                                                </span>
                                                {mayCorrect ? null : (
                                                    <span className="text-xs whitespace-normal text-muted-foreground">
                                                        {t("correction.notAllowed")}
                                                    </span>
                                                )}
                                            </span>
                                        </DropdownMenuItem>
                                    ) : null}
                                    {closable ||
                                    (props.takeaway && !barTab) ||
                                    !mayChecks ? null : (
                                        <DropdownMenuItem
                                            className={TOUCH}
                                            disabled={drafts.length > 0}
                                            onSelect={() => setWalking(true)}
                                        >
                                            <UserX aria-hidden /> {t("walkout.title")}
                                        </DropdownMenuItem>
                                    )}
                                    {allergies.length === 0 ? (
                                        <DropdownMenuItem
                                            className={TOUCH}
                                            onSelect={() => setAllergic(true)}
                                        >
                                            <TriangleAlert aria-hidden /> {t("allergy.button")}
                                        </DropdownMenuItem>
                                    ) : null}
                                    <DropdownMenuItem
                                        className={TOUCH}
                                        onSelect={() => setCustomering(true)}
                                    >
                                        <User aria-hidden /> {t("customers.menuItem")}
                                    </DropdownMenuItem>
                                    {/* Always there: a voucher can be put on any check, even with no offers of the venue's own. */}
                                    <DropdownMenuItem
                                        className={TOUCH}
                                        onSelect={() => setOffering(true)}
                                    >
                                        <BadgePercent aria-hidden /> {t("order.offers")}
                                    </DropdownMenuItem>
                                    <DropdownMenuItem
                                        className={TOUCH}
                                        onSelect={() => setHanding(true)}
                                    >
                                        <UserRoundCog aria-hidden /> {t("handover.short")}
                                    </DropdownMenuItem>
                                    <DropdownMenuItem
                                        className={TOUCH}
                                        disabled={!sent.some((l) => l.sentAt)}
                                        onSelect={repeat}
                                    >
                                        <Repeat aria-hidden /> {t("order.repeat")}
                                    </DropdownMenuItem>
                                    {props.takeaway && !barTab ? null : (
                                        <DropdownMenuItem
                                            className={TOUCH}
                                            disabled={drafts.length > 0}
                                            onSelect={() => setMoving(true)}
                                        >
                                            <ArrowRightLeft aria-hidden /> {t("order.move")}
                                        </DropdownMenuItem>
                                    )}
                                </>
                            ) : null}
                        </DropdownMenuContent>
                    </DropdownMenu>
                </li>
            </OrderActionBar>
            {paying && props.order ? (
                <PayDialog
                    order={props.order}
                    queue={queue}
                    currency={venue?.currency ?? "EUR"}
                    venueId={props.venueId}
                    cashRounding={venue?.cashRoundingCents ?? 0}
                    country={venue?.country ?? ""}
                    business={venue}
                    tillOpen={props.tillOpen}
                    manager={props.manager}
                    onTillOpened={props.onChanged}
                    tenders={venue?.tenders ?? []}
                    tipPercents={offeredTips(venue)}
                    customerScreen={venue?.customerScreen?.enabled !== false}
                    {...(payingPart ? { presetDue: Math.min(payingPart.amount, left) } : {})}
                    onClose={() => {
                        setPaying(false);
                        setPayingPart(null);
                        props.onChanged();
                    }}
                    onPaid={(ticketNo, printed, extras) => {
                        const orderId = props.order!.id;
                        const part = payingPart;
                        setPaying(false);
                        setPayingPart(null);
                        // One part of a split paid: the check stays open on the parts still to charge.
                        const next =
                            part && splitPlan
                                ? { ...splitPlan, paid: [...splitPlan.paid, part.index] }
                                : null;
                        const stillOpen =
                            part !== null &&
                            next !== null &&
                            next.paid.length < planShares(next).length &&
                            part.amount < left;
                        // A pickup has its own Receipt QR on the paid-pickup screen it moves to.
                        const pickup = Boolean(
                            props.takeaway && props.order?.pickupNo && props.onPaidTakeaway
                        );
                        const offerQr =
                            !stillOpen && !pickup && props.onReceiptQr
                                ? () => props.onReceiptQr?.(orderId, ticketNo)
                                : undefined;
                        paidNotice(
                            t("pay.done", { ticket: ticketNo ?? "" }),
                            printed,
                            extras,
                            () => printReceiptAction({ orderId }),
                            () => props.onInvoice?.(orderId, ticketNo),
                            offerQr
                        );
                        props.onChanged();
                        if (stillOpen && next) {
                            setSplitPlan(next);
                            setSplitting(true);
                            return;
                        }
                        setSplitPlan(null);
                        if (pickup && props.onPaidTakeaway) props.onPaidTakeaway(orderId);
                        else props.onClose();
                    }}
                />
            ) : null}
            {splitting && splitPlan && props.order ? (
                <BillSplitDialog
                    plan={splitPlan}
                    money={money}
                    onChange={setSplitPlan}
                    onClose={() => setSplitting(false)}
                    onCharge={(index, amount) => {
                        setSplitting(false);
                        setPayingPart({ index, amount });
                        setPaying(true);
                    }}
                    {...(props.takeaway && !barTab
                        ? {}
                        : {
                              onMoveItems: () => {
                                  setSplitting(false);
                                  setMoving(true);
                              }
                          })}
                />
            ) : null}
            {checkNoting ? (
                <CheckNoteSheet
                    initial={checkNote}
                    onClose={() => setCheckNoting(false)}
                    onSave={saveCheckNote}
                />
            ) : null}
            {notingDraft ? (
                <KitchenNotesSheet
                    name={notingDraft.product.name}
                    setMenu={Boolean(notingDraft.product.setMenu)}
                    initial={{
                        note: notingDraft.note,
                        course: notingDraft.course,
                        held: notingDraft.held ?? false
                    }}
                    onClose={() => setNoting(null)}
                    onSave={(notes) => {
                        const id = notingDraft.id;
                        setDrafts((all) =>
                            all.map((d) =>
                                d.id === id
                                    ? {
                                          ...d,
                                          note: notes.note,
                                          course: notes.course,
                                          held: notes.held
                                      }
                                    : d
                            )
                        );
                        setNoting(null);
                    }}
                />
            ) : null}
            {editingDelivery && props.order?.delivery ? (
                <DeliveryDialog
                    venueId={props.venueId}
                    initial={detailsOf(props.order.delivery, props.order.label)}
                    onClose={() => setEditingDelivery(false)}
                    onDone={(details) => {
                        setEditingDelivery(false);
                        unwrap(
                            () => editDeliveryAction({ orderId: props.order!.id, details }),
                            t("errors.saveFailed")
                        )
                            .then(() => props.onChanged())
                            .catch((caught: Error) =>
                                toast.show({ title: t("errors.saveFailed"), body: caught.message })
                            );
                    }}
                />
            ) : null}
            {offering && props.order ? (
                <OffersDialog
                    orderId={props.order.id}
                    offers={props.offers}
                    codes={props.offerCodes}
                    code={props.order.promoCode ?? ""}
                    promoIds={props.order.promoIds ?? []}
                    voucherId={props.order.voucherId ?? null}
                    manager={props.manager}
                    onClose={() => setOffering(false)}
                    onSaved={props.onChanged}
                />
            ) : null}
            {customering && props.order ? (
                <CheckCustomerDialog
                    order={props.order}
                    venueId={props.venueId}
                    currency={venue?.currency ?? "EUR"}
                    onClose={() => setCustomering(false)}
                    onChanged={props.onChanged}
                />
            ) : null}
            {discounting && props.order ? (
                <DiscountDialog
                    orderId={props.order.id}
                    version={props.order.version}
                    lineId={discounting === "order" ? undefined : discounting.id}
                    lineName={discounting === "order" ? undefined : discounting.name}
                    base={
                        discounting === "order"
                            ? sent.reduce((sum, l) => sum + lineTotal(l), 0)
                            : lineGross(discounting)
                    }
                    limits={venue?.discountLimits ?? { waiter: 0, bar: 0, cashier: 0 }}
                    manager={props.manager}
                    reasons={compReasons}
                    onClose={() => setDiscounting(null)}
                    onSaved={props.onChanged}
                />
            ) : null}
            {voiding && props.order ? (
                <ApprovalDialog
                    title={t("void.title")}
                    body={<p className="text-sm text-muted-foreground">{t("void.hint")}</p>}
                    confirmLabel={t("void.confirm")}
                    manager={props.manager}
                    needsApproval={venue?.voidApproval !== false}
                    reasons={voidReasons}
                    onClose={() => setVoiding(false)}
                    run={(reason, pin) =>
                        unwrap(
                            () =>
                                voidOrderAction({
                                    orderId: props.order!.id,
                                    version: props.order!.version,
                                    reason,
                                    pin
                                }),
                            t("errors.saveFailed")
                        ).then(() => {
                            toast.show({ title: t("void.closed") });
                            props.onChanged();
                            props.onClose();
                        })
                    }
                />
            ) : null}
            {walking && props.order ? (
                <ApprovalDialog
                    title={t("walkout.title")}
                    body={
                        <p className="text-sm text-muted-foreground">
                            {t("walkout.hint", {
                                amount: money(
                                    Math.max(0, props.order.totals.total - props.order.paid)
                                )
                            })}
                        </p>
                    }
                    confirmLabel={t("walkout.confirm")}
                    manager={props.manager}
                    reasons={walkoutReasons}
                    onClose={() => setWalking(false)}
                    run={(reason, pin) =>
                        unwrap(
                            () =>
                                walkOutAction({
                                    orderId: props.order!.id,
                                    version: props.order!.version,
                                    reason,
                                    pin
                                }),
                            t("errors.saveFailed")
                        ).then((x) => {
                            toast.show({ title: t("walkout.done", { amount: money(x.lost) }) });
                            props.onChanged();
                            props.onClose();
                        })
                    }
                />
            ) : null}
            {unbilling && props.order ? (
                <ApprovalDialog
                    title={t("correction.reopenBillTitle")}
                    body={
                        <p className="text-sm text-muted-foreground">
                            {t("correction.reopenBillHint")}
                        </p>
                    }
                    confirmLabel={t("correction.reopenBill")}
                    manager={props.manager}
                    reasons={correctionReasons}
                    withNote
                    onClose={() => setUnbilling(false)}
                    run={(reason, pin, note) => {
                        setUnbilled(true);
                        return unwrap(
                            () =>
                                reopenBillAction({
                                    orderId: props.order!.id,
                                    version: props.order!.version,
                                    reason,
                                    note,
                                    pin
                                }),
                            t("errors.saveFailed")
                        )
                            .then(() => {
                                toast.show({ title: t("correction.billReopened") });
                                props.onChanged();
                            })
                            .catch((caught: Error) => {
                                setUnbilled(false);
                                throw caught;
                            });
                    }}
                />
            ) : null}
            {reopening && earlier ? (
                <ApprovalDialog
                    title={t("refund.reopenTitle", { ticket: earlier.ticketNo ?? "" })}
                    body={<p className="text-sm text-muted-foreground">{t("refund.reopenHint")}</p>}
                    confirmLabel={t("refund.reopen")}
                    manager={props.manager}
                    reasons={correctionReasons}
                    withNote
                    onClose={() => setReopening(false)}
                    run={(reason, pin, note) =>
                        sendOrQueue(
                            queue,
                            {
                                id: earlier.orderId,
                                kind: "reopen",
                                payload: {
                                    orderId: earlier.orderId,
                                    newOrderId: crypto.randomUUID(),
                                    reason,
                                    note
                                }
                            },
                            pin,
                            reopenOrderAction
                        ).then((how) => {
                            toast.show({
                                title: t(
                                    how === "queued"
                                        ? "offline.pendingConfirmation"
                                        : "refund.reopened"
                                )
                            });
                            props.onChanged();
                        })
                    }
                />
            ) : null}
            {allergic && props.order ? (
                <AllergiesDialog
                    allergies={allergies}
                    onSave={saveAllergies}
                    onClose={() => setAllergic(false)}
                />
            ) : null}
            {handing && props.order ? (
                <HandoverDialog
                    venueId={props.venueId}
                    orders={props.orders}
                    orderIds={[props.order.id]}
                    onOptimistic={props.onOptimistic}
                    onDone={props.onChanged}
                    onClose={() => setHanding(false)}
                />
            ) : null}
            {removing ? (
                <ApprovalDialog
                    title={t("orders.removeSent", { name: removing.name })}
                    body={
                        <p className="text-sm text-muted-foreground">
                            {t("orders.removeSentHint")}
                        </p>
                    }
                    confirmLabel={t("order.remove")}
                    manager={props.manager}
                    needsApproval={venue?.voidApproval !== false}
                    reasons={voidReasons}
                    onClose={() => setRemoving(null)}
                    run={(reason, pin) => remove(removing, reason, pin).finally(props.onChanged)}
                />
            ) : null}
            {remaking ? (
                <ApprovalDialog
                    title={t("remake.line", { name: remaking.name })}
                    body={<p className="text-sm text-muted-foreground">{t("remake.hint")}</p>}
                    confirmLabel={t("remake.confirm")}
                    manager={props.manager}
                    needsApproval={false}
                    reasons={remakeReasons}
                    onClose={() => setRemaking(null)}
                    run={(reason) => remake(remaking, reason)}
                />
            ) : null}
            {moving && props.order ? (
                <MoveDialog
                    order={props.order}
                    fromTableId={props.table.id}
                    rooms={props.rooms}
                    busy={props.busy}
                    onClose={() => setMoving(false)}
                    onMoved={(id) => {
                        setMoving(false);
                        props.onMoved(id);
                    }}
                    money={money}
                />
            ) : null}
            {picking ? (
                <LineDialog
                    product={picking.product}
                    groups={groupsOf(picking.product)}
                    context={context}
                    modifierIds={picking.draft?.modifierIds ?? []}
                    modifierTexts={picking.draft?.modifierTexts}
                    note={picking.draft?.note ?? ""}
                    money={money}
                    onClose={() => setPicking(null)}
                    onConfirm={(modifierIds, note, modifierTexts) => {
                        const editing = picking.draft;
                        const typed = picking.price;
                        setDrafts((all) =>
                            editing
                                ? all.map((d) =>
                                      d.id === editing.id
                                          ? { ...d, modifierIds, modifierTexts, note }
                                          : d
                                  )
                                : [
                                      ...all,
                                      {
                                          id: crypto.randomUUID(),
                                          product: picking.product,
                                          quantity: picking.quantity ?? 1,
                                          course,
                                          seat,
                                          modifierIds,
                                          modifierTexts,
                                          note,
                                          set: [],
                                          ...(typed !== undefined ? { price: typed } : {})
                                      }
                                  ]
                        );
                        setPicking(null);
                    }}
                />
            ) : null}
            {customizing ? (
                <CustomItemDialog
                    name={query.trim()}
                    rates={customRates(venue ?? {})}
                    taxClass={defaultCustomClass(venue ?? {})}
                    money={money}
                    onClose={() => setCustomizing(false)}
                    onConfirm={(custom, price) => {
                        const id = crypto.randomUUID();
                        const quantity = times;
                        setTimes(1);
                        setCustomizing(false);
                        setQuery("");
                        setDrafts((all) => [
                            ...all,
                            {
                                id,
                                product: customProduct(id, custom, customRateBp(venue ?? {}, custom.taxClass) ?? 0),
                                quantity,
                                course,
                                seat,
                                modifierIds: [],
                                note: "",
                                set: [],
                                price,
                                custom
                            }
                        ]);
                    }}
                />
            ) : null}
            {typing ? (
                <OpenPriceDialog
                    product={typing.product}
                    price={typing.draft?.price}
                    money={money}
                    onClose={() => setTyping(null)}
                    onConfirm={(price) => {
                        const { product, draft } = typing;
                        setTyping(null);
                        if (draft)
                            return setDrafts((all) =>
                                all.map((d) => (d.id === draft.id ? { ...d, price } : d))
                            );
                        // Its options next, when it has any; otherwise straight onto the round.
                        if (groupsOf(product).length > 0)
                            return setPicking({ product, draft: null, price });
                        setDrafts((all) => [
                            ...all,
                            {
                                id: crypto.randomUUID(),
                                product,
                                quantity: 1,
                                course,
                                seat,
                                modifierIds: [],
                                note: "",
                                set: [],
                                price
                            }
                        ]);
                    }}
                />
            ) : null}
            {choosing ? (
                <SetMenuDialog
                    product={choosing.product}
                    products={props.menu.products}
                    picks={choosing.draft?.set ?? choosing.picks ?? []}
                    note={choosing.draft?.note ?? ""}
                    price={area?.prices[choosing.product.id] ?? choosing.product.price}
                    allergies={allergies}
                    money={money}
                    onClose={() => setChoosing(null)}
                    onConfirm={(set, note) => {
                        const editing = choosing.draft;
                        const replaced = choosing.replaces;
                        const fresh = (from: Draft | undefined): Draft => ({
                            id: crypto.randomUUID(),
                            product: choosing.product,
                            quantity: from?.quantity ?? 1,
                            course: 0,
                            seat: from?.seat ?? seat,
                            modifierIds: [],
                            note,
                            set
                        });
                        setDrafts((all) =>
                            editing
                                ? all.map((d) => (d.id === editing.id ? { ...d, set, note } : d))
                                : replaced && all.some((d) => d.id === replaced.id)
                                  ? all.map((d) => (d.id === replaced.id ? fresh(d) : d))
                                  : [...all, fresh(undefined)]
                        );
                        setChoosing(null);
                    }}
                />
            ) : null}
        </section>
    );
}

/**
 * A set menu's dishes under its line: each with its course and where it is
 * (held, fired, ready, served), and a remake for one the kitchen already made.
 */
function SetDishes(props: {
    dishes: LineView[];
    all: LineView[];
    label: string;
    clashOf: (productId: string | null) => Allergen[];
    onRemake: (line: LineView) => void;
}) {
    const t = useHospitalityT();
    if (props.dishes.length === 0) return null;
    return (
        <ul className="mb-1 flex min-w-0 flex-col ps-8" aria-label={props.label}>
            {props.dishes.map((dish) => (
                <li
                    key={dish.id}
                    className={`flex min-h-8 min-w-0 items-center gap-2 text-xs text-muted-foreground ${TOUCH_ROW}`}
                >
                    <LineName
                        name={dish.name}
                        extras={[
                            t(`order.courses.${courseKey(dish.course)}`),
                            ...dish.modifiers.map((m) => m.name)
                        ]}
                        clash={props.clashOf(dish.productId)}
                    />
                    <span className="shrink-0">
                        {dish.status === "pending" && !firesNow(dish, props.all, true)
                            ? t("courses.held")
                            : t(`order.status.${lineStatus(dish.status)}`)}
                    </span>
                    {dish.status === "pending" ? null : (
                        <Button
                            className={TOUCH}
                            variant="ghost"
                            size="icon"
                            aria-label={t("remake.line", { name: dish.name })}
                            title={t("remake.line", { name: dish.name })}
                            onClick={() => props.onRemake(dish)}
                        >
                            <ChefHat aria-hidden />
                        </Button>
                    )}
                </li>
            ))}
        </ul>
    );
}

/** A line's name with its options and note in small print under it. */
/** One row of the check's totals, left out when there is nothing to show. */
function TotalRow(props: { show: boolean; label: string; value: string; saving?: boolean }) {
    if (!props.show) return null;
    return (
        <div className="flex min-w-0 items-baseline justify-between gap-3">
            <dt className={cn(HINT, "min-w-0 truncate")}>{props.label}</dt>
            <dd
                className={cn(
                    settingType.body,
                    "shrink-0 tabular-nums",
                    props.saving && "text-emerald-700 dark:text-emerald-400"
                )}
            >
                {props.value}
            </dd>
        </div>
    );
}

function LineName({
    name,
    extras,
    clash = []
}: {
    name: string;
    extras: string[];
    clash?: readonly Allergen[];
}) {
    const detail = extras.filter(Boolean).join(" · ");
    return (
        <span className="flex min-w-0 flex-1 flex-col">
            <span className="line-clamp-2 whitespace-normal break-words" title={name}>
                {name}
            </span>
            {detail ? (
                <span className="truncate text-xs text-muted-foreground" title={detail}>
                    {detail}
                </span>
            ) : null}
            <ClashMark clash={clash} />
        </span>
    );
}

/** A takeaway has no table: the panel gets one of no room, one guest and nothing to clean. */
function takeawayTable(orderId: string): TableView {
    return {
        id: `takeaway:${orderId}`,
        roomId: "",
        name: "",
        x: 0,
        y: 0,
        width: 0,
        height: 0,
        shape: "square",
        seats: 1,
        dirtySince: null,
        lastPaid: null
    };
}

/** Call a takeaway's number (or take the call back), and hand it over. */
function PickupButtons(props: {
    order: { readonly id: string; readonly readyAt: string | null };
    onChanged: () => void;
    onClose: () => void;
}) {
    const t = useHospitalityT();
    const toast = useToast();
    const [busy, setBusy] = useState(false);
    const run = (step: () => Promise<{ ok: boolean; error?: string }>, after?: () => void) => {
        setBusy(true);
        unwrap(step, t("errors.saveFailed"))
            .then(() => {
                props.onChanged();
                after?.();
            })
            .catch((caught: Error) =>
                toast.show({ title: t("errors.saveFailed"), body: caught.message })
            )
            .finally(() => setBusy(false));
    };
    const id = props.order.id;
    return props.order.readyAt ? (
        <span className="flex shrink-0 items-center gap-1">
            <Button
                className={TOUCH}
                variant="ghost"
                disabled={busy}
                onClick={() => run(() => callOrderAction({ orderId: id, ready: false }))}
            >
                {t("takeaway.uncall")}
            </Button>
            <Button
                className={TOUCH}
                disabled={busy}
                onClick={() =>
                    run(() => collectOrderAction({ orderId: id, collected: true }), props.onClose)
                }
            >
                <PackageCheck aria-hidden /> {t("takeaway.collected")}
            </Button>
        </span>
    ) : (
        <Button
            className={TOUCH}
            variant="outline"
            disabled={busy}
            onClick={() => run(() => callOrderAction({ orderId: id, ready: true }))}
        >
            <BellRing aria-hidden /> {t("takeaway.call")}
        </Button>
    );
}

/** A paid takeaway waiting at the counter: call it, hand it over, or print its receipt again. */
function PaidPickupPanel(props: {
    pickup: PaidPickup;
    currency: string;
    onChanged: () => void;
    onClose: () => void;
}) {
    const t = useHospitalityT();
    const toast = useToast();
    const money = useMoney(props.currency);
    const notice = usePrintNotice();
    const [printing, setPrinting] = useState(false);
    const orderId = props.pickup.id;
    const reprint = () => {
        setPrinting(true);
        unwrap(() => printReceiptAction({ orderId }), t("errors.saveFailed"))
            .then((answer) =>
                notice(t("takeaway.receipt"), "receipt", answer.printed, () =>
                    printReceiptAction({ orderId })
                )
            )
            .catch((caught: Error) =>
                toast.show({ title: t("print.slip.failed"), body: caught.message })
            )
            .finally(() => setPrinting(false));
    };
    return (
        <section
            className="mx-auto flex min-h-0 w-full min-w-0 max-w-2xl flex-1 flex-col bg-background md:border-x"
            aria-label={t("takeaway.no", { no: props.pickup.pickupNo })}
        >
            <header className="flex min-w-0 shrink-0 flex-wrap items-center gap-2 border-b px-3 py-2">
                <Button
                    className={TOUCH}
                    variant="ghost"
                    size="icon"
                    aria-label={t("order.back")}
                    onClick={props.onClose}
                >
                    <ArrowLeft aria-hidden />
                </Button>
                <div className="flex min-w-0 flex-[1_1_16rem] flex-col">
                    <h2 className="truncate text-lg font-semibold">
                        {t("takeaway.no", { no: props.pickup.pickupNo })}
                    </h2>
                    <span
                        className="truncate text-xs text-muted-foreground"
                        title={props.pickup.ticketNo ?? ""}
                    >
                        {t("takeaway.paidTicket", {
                            ticket: props.pickup.ticketNo ?? "",
                            amount: money(props.pickup.total)
                        })}
                    </span>
                </div>
            </header>
            <div className="flex min-w-0 flex-1 flex-col items-center justify-center gap-4 p-4 text-center">
                <span className="text-6xl font-bold tabular-nums">#{props.pickup.pickupNo}</span>
                <p className="text-sm text-muted-foreground">
                    {t(props.pickup.readyAt ? "takeaway.paidReadyHint" : "takeaway.paidHint")}
                </p>
                <PickupButtons
                    order={props.pickup}
                    onChanged={props.onChanged}
                    onClose={props.onClose}
                />
            </div>
            <footer className="flex min-w-0 flex-wrap items-center justify-end gap-2 border-t p-2">
                <Button className={TOUCH} variant="outline" disabled={printing} onClick={reprint}>
                    <Receipt aria-hidden /> {t("takeaway.receipt")}
                </Button>
                <ReceiptQrButton orderId={orderId} ticketNo={props.pickup.ticketNo} size="md" />
            </footer>
        </section>
    );
}
