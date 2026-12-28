"use client";

/**
 * Every device at this place, as cards under tabs: favorites, each room, and
 * what is in none.
 *
 * The frequent task here is one press long - lock the front door on the way out,
 * let somebody in, switch off the thing that was left on - so it does not cost a
 * dialog. The card carries the state, the battery and the buttons; the panel
 * behind it is for the two slower questions, how often it is used and what it has
 * done.
 *
 * More than one thing can be connected, and they are shown as what they are:
 * several makes in one house, or one make reached two ways. Each says when it was
 * last heard from and each fails on its own, because "the switches are out" and
 * "the locks are out" are different sentences and a screen that merged them would
 * tell somebody neither.
 *
 * The list is live, the way Home Assistant's is: a device's state is the one
 * thing on this screen that changes without the reader, so the server reads the
 * accounts while somebody is looking and pushes each device the moment it is
 * found changed (`use-device-stream`). The screen opens on what this browser
 * last saw (`device-cache`) and the reads that follow move only the devices that
 * differ - so a screen nothing happened to does not visibly change. "Check
 * again" stays, for the read that wakes the devices themselves.
 */

import * as actions from "../actions";
import * as automationActions from "../automations/actions";
import type { DeviceSummary } from "../../lib/device-page";
import { DEVICE_SCREEN_PAGE } from "../../lib/device-page-query";
import type { AccountNetwork } from "../../lib/network-details";
import { DeviceDialog } from "./device-dialog";
import { LightGroups } from "./light-groups";
import { ConnectDialog, type Connected } from "./connect-dialog";
import { LgSpeakers } from "./lg-speakers";
import { NukiLocalDialog } from "./nuki-local-dialog";
import { RoomsDialog } from "./rooms-dialog";
import { AccountOptionsDialog } from "./account-options-dialog";
import { AccountsTable, AccountsTableSkeleton } from "./accounts-table";
import { GoneDevices, HandoverNotes } from "./handover-notes";
import type { PlaceView } from "../../lib/place-kinds";
import type { BannerDismissals } from "../../lib/account-dismissals";
import type { DeviceAccountView } from "../../lib/device-accounts";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import * as registry from "../../lib/device-connections";
import * as cards from "../../lib/device-cards";
import * as kinds from "../../lib/device-kinds";
import { useDevicePages, type PageRead } from "./use-device-pages";
import { VirtualCardGrid } from "./virtual-card-grid";
import * as order from "../../lib/device-order";
import { useQuickBatch } from "./quick-batch";
import { useDeviceOrder } from "./use-device-order";
import { DeviceCard, DeviceGridSkeleton, HardwareCard } from "./device-cards";
import { DoorOpen, Link2, Plus, RefreshCw, X } from "lucide-react";
import { useRouter } from "next/navigation";
import * as list from "../../lib/device-list";
import type { HardwareView, ListEntry } from "../../lib/device-list";
import { usePlaceRooms } from "../use-place-rooms";
import type { DeviceAction, DeviceCommand, DeviceView } from "../../lib/device-kinds";
import { useDeviceAct } from "./use-device-act";
import { DevicePanel } from "./device-panel";
import {
    Button,
    ConfirmDeleteDialog,
    EmptyState,
    SegmentedControl,
    Select,
    Skeleton,
    SearchField,
    cn
} from "@polaris/ui";
import { hostUi } from "@polaris/app-host/client";
import { usePlacesT } from "../use-places-t";
import { placesRefusalText } from "../../lib/refusal-text";
import { readCachedDevices, writeCachedDevices } from "./device-cache";
import {
    applyDeviceChange,
    mergeDevices,
    sameAccounts,
    type DeviceChange
} from "../../lib/device-diff";
import { markSeen, useDeviceStream } from "./use-device-stream";

const { runAction } = hostUi.runAction;

/** Record when each device in a full list was read. */
function markRead(devices: readonly DeviceView[]): void {
    markSeen(devices.map((device) => [device.id, device.stateAt] as const));
}

export function DevicesView({
    dismissedBanners,
    places,
    placeId,
    cacheKey,
    canControl,
    canManage,
    section = "devices",
    initialAccount = null,
    initialDevice = null
}: {
    dismissedBanners?: BannerDismissals;
    places: readonly PlaceView[];
    /** The place being looked at. */
    placeId: string;
    /** Whose screen of which place this is, for what this browser keeps of it. */
    cacheKey: string;
    canControl: boolean;
    canManage: boolean;
    /** Which screen this is: the devices, or the accounts they come from. One
     *  view for both, so both share one read, one live stream and one cache. */
    section?: "devices" | "accounts";
    /** The account the devices screen opens narrowed to (`?account=`). */
    initialAccount?: string | null;
    /** A device a link named: its panel opens once the list holds it. */
    initialDevice?: string | null;
}) {
    const t = usePlacesT();
    const router = useRouter();
    const onAccounts = section === "accounts";
    const [devices, setDevices] = useState<DeviceView[] | null>(null);
    const [accounts, setAccounts] = useState<DeviceAccountView[]>([]);
    const [connecting, setConnecting] = useState(false);
    /** The way in the connect dialog opens on, for an account being switched
     *  over to it. Null opens on the list of makes. */
    const [startOn, setStartOn] = useState<string | null>(null);
    const [arranging, setArranging] = useState(false);
    /** The account being given a new credential, where that is what the dialog is
     *  open for. Null is connecting something new. */
    const [reconnecting, setReconnecting] = useState<DeviceAccountView | null>(null);
    const [editing, setEditing] = useState<DeviceView | null>(null);
    const [networks, setNetworks] = useState<AccountNetwork[]>([]);
    const [opened, setOpened] = useState<DeviceView | null>(null);
    const [disconnecting, setDisconnecting] = useState<DeviceAccountView | null>(null);
    /** A device that left, about to be removed for good. */
    const [forgetting, setForgetting] = useState<DeviceView | null>(null);
    /** The account whose switches are open, by id: read from the list so a
     *  switch flipped there is the switch drawn here. */
    const [adjusting, setAdjusting] = useState<string | null>(null);
    const [linking, setLinking] = useState<DeviceAccountView | null>(null);
    const [refreshing, setRefreshing] = useState(false);
    const [dismissed, setDismissed] = useState<BannerDismissals>(dismissedBanners ?? {});
    useEffect(() => {
        if (dismissedBanners) setDismissed(dismissedBanners);
    }, [dismissedBanners]);
    // One that works again forgets the dismissal, as the server just did.
    useEffect(() => {
        const fixed = accounts.filter((each) => each.status === "ok").map((each) => each.id);
        setDismissed((current) =>
            fixed.some((id) => id in current)
                ? Object.fromEntries(Object.entries(current).filter(([id]) => !fixed.includes(id)))
                : current
        );
    }, [accounts]);
    const dismiss = async (account: DeviceAccountView) => {
        const before = dismissed;
        setDismissed({ ...before, [account.id]: account.status });
        const result = await actions.dismissAccountBannerAction(account.id);
        if (result.error) {
            setDismissed(before);
            setError(result.error);
        }
    };
    const [error, setError] = useState("");
    const [summary, setSummary] = useState<DeviceSummary | null>(null);
    // A device that left the house is listed apart, off limits, not among these.
    const here = useMemo(() => (devices ?? []).filter((device) => !device.gone), [devices]);
    /** The departed past the first page, read when asked for. */
    const [moreGone, setMoreGone] = useState<readonly DeviceView[]>(NO_DEVICES);
    const [loadingGone, setLoadingGone] = useState(false);
    const gone = useMemo(() => {
        const first = summary?.gone ?? NO_DEVICES;
        const listed = new Set(first.map((device) => device.id));
        return [...first, ...moreGone.filter((device) => !listed.has(device.id))];
    }, [summary, moreGone]);
    const goneTotal = Math.max(summary?.goneTotal ?? gone.length, gone.length);
    const [hardware, setHardware] = useState<HardwareView[] | null>(null);
    const [rooms, setRooms] = usePlaceRooms(placeId);
    const [query, setQuery] = useState("");
    const [kindsShown, setKindsShown] = useState<ReadonlySet<string>>(() => new Set());
    /** This person's favorites, null until read. */
    const [favorites, setFavorites] = useState<ReadonlySet<string> | null>(null);
    /** The tab picked, or the one it opened on; null before either. */
    const [picked, setPicked] = useState<string | null>(null);
    const entries = useMemo(() => list.listEntries(here, hardware ?? []), [here, hardware]);
    // The headings there is something under, from the counts: the list holds
    // only the pages read so far.
    const present = useMemo(() => {
        const found = new Set([
            ...(summary?.kinds ?? []).map((kind) => kinds.groupText(kind, t)),
            ...(hardware ?? []).map((item) => t(`devicesView.kinds.${item.kind}`))
        ]);
        return list.groupOrder(t).filter((label) => found.has(label));
    }, [summary, hardware, t]);
    const total = (summary?.total ?? here.length) + (hardware?.length ?? 0);
    const roomNames = useMemo(
        () => new Map((rooms ?? []).map((room) => [room.id, room.name] as const)),
        [rooms]
    );
    /** The account a row of the accounts table narrowed the list to. One that
     *  has since gone narrows nothing. */
    const [accountPicked, setAccountPicked] = useState<string | null>(initialAccount);
    const accountShown = accounts.find((account) => account.id === accountPicked) ?? null;
    const filtered = useMemo(() => {
        const found = list.filterEntries(entries, { groups: kindsShown, query }, t, (id) =>
            roomNames.get(id)
        );
        return accountShown
            ? found.filter(
                  (entry) => entry.type === "device" && entry.device.accountId === accountShown.id
              )
            : found;
    }, [entries, kindsShown, query, t, roomNames, accountShown]);
    // A search or a filter looks everywhere; otherwise one tab is on screen.
    const searching = query.trim() !== "" || kindsShown.size > 0 || accountShown !== null;
    const roomIds = useMemo(() => new Set((rooms ?? []).map((room) => room.id)), [rooms]);
    const starred = favorites ?? NO_FAVORITES;
    const known =
        picked === cards.FAVORITES_TAB ||
        picked === cards.UNASSIGNED_TAB ||
        rooms === null ||
        roomIds.has(picked ?? "");
    const chosenTab = picked && known ? picked : null;
    const tab = chosenTab ?? cards.UNASSIGNED_TAB;
    const tabbed = !searching;
    // What the tabs and the cards under them are made of. Until all of it is
    // known the grid waits: a card drawn early would move from under the finger.
    const arrangement = useDeviceOrder(placeId, setError);
    const accountAsked =
        accountPicked && (accounts.length === 0 || accountShown) ? accountPicked : null;
    // Which tabs hold a camera, UPS or NAS, for the server to open one.
    const occupied = useMemo(() => {
        if (chosenTab || hardware === null || favorites === null) return undefined;
        const items = list.listEntries([], hardware);
        const found = new Set(items.flatMap((entry) => list.entryRoom(entry) ?? []));
        if (items.some((entry) => favorites.has(entry.key))) found.add(cards.FAVORITES_TAB);
        return [...found];
    }, [chosenTab, hardware, favorites]);
    const pages = useDevicePages({
        ready: chosenTab !== null || occupied !== undefined,
        cacheKey,
        ask: {
            tab: searching ? null : chosenTab,
            kinds: kinds.DEVICE_KINDS.filter((kind) => kindsShown.has(kinds.groupText(kind, t))),
            typed: kindsShown.size > 0,
            query,
            accountId: accountAsked,
            occupied
        }
    });
    const settled =
        devices !== null &&
        hardware !== null &&
        rooms !== null &&
        favorites !== null &&
        arrangement.keys !== null &&
        (searching || chosenTab !== null);
    const onScreen = useMemo(
        () => (tabbed ? cards.tabEntries(filtered, tab, starred, roomIds) : filtered),
        [tabbed, filtered, tab, starred, roomIds]
    );
    const shownCards = useMemo(() => {
        const arranged = new Set(arrangement.keys ?? []);
        // Hardware nobody arranged comes after every device, so it waits for the
        // last page rather than moving down as each one arrives.
        const drawn = onScreen.filter(
            (entry) => entry.type === "device" || !pages.more || arranged.has(entry.key)
        );
        return cards
            .cardEntries(
                order.applyOrder(
                    list.groupEntries(drawn, t).flatMap((group) => group.entries),
                    (entry) => entry.key,
                    arrangement.keys ?? []
                )
            )
            .map((card) => ({ key: card.key, span: cards.cardSpan(card), card }));
    }, [onScreen, pages.more, t, arrangement.keys]);

    // The tab it opened on stays put: a first favorite must not move the screen
    // from under the finger that added it.
    useEffect(() => {
        if (pages.tab) setPicked((current) => current ?? pages.tab);
    }, [pages.tab]);
    const pickTab = (next: string) => {
        setPicked(next);
        writeTab(cacheKey, next);
    };

    useEffect(() => {
        let current = true;
        void (async () => {
            const result = await actions.listFavoritesAction().catch(() => null);
            if (!current) return;
            // A read that failed keeps what this browser last saw.
            if (result?.keys) setFavorites(new Set(result.keys));
            else setFavorites((kept) => kept ?? new Set());
            if (result?.error) setError(result.error);
        })();
        return () => {
            current = false;
        };
    }, [cacheKey]);

    /** Shown at once, and put back with the reason if the server refuses. */
    const setFavorite = useCallback(async (keys: readonly string[], favorite: boolean) => {
        const move = (to: boolean, moved: readonly string[]) =>
            setFavorites((current) => {
                const next = new Set(current);
                for (const key of moved) {
                    if (to) next.add(key);
                    else next.delete(key);
                }
                return next;
            });
        move(favorite, keys);
        for (const key of keys) {
            const [kind, id] = key.split(":");
            const result = await runAction(
                () => actions.setFavoriteAction({ kind, id, favorite }),
                setError
            );
            if (!result || result.error) {
                move(!favorite, [key]);
                if (result?.error) setError(result.error);
            }
        }
    }, []);

    /** Put a change into both lists a device can be in, so the row and the open
     *  panel never disagree about what a door is doing. */
    const update = useCallback((change: (entry: DeviceView) => DeviceView) => {
        setDevices((current) => (current ?? []).map(change));
        setOpened((current) => (current ? change(current) : current));
    }, []);
    const { pending, holds, act } = useDeviceAct({
        update,
        setError,
        resync: () => void sync(true)
    });

    /** When each device was last pushed, so a read that began before a push
     *  cannot put the older state back. */
    const pushedAt = useRef(new Map<string, number>());
    /** A page from the server, moving only the devices that differ. */
    const takeDevices = useCallback(
        (items: DeviceView[], startedAt: number, mode: PageRead["mode"]) => {
            const newer = (id: string) =>
                holds(id, startedAt) || (pushedAt.current.get(id) ?? -1) >= startedAt;
            markRead(items.filter((entry) => !newer(entry.id)));
            setDevices((current) => {
                // A further page goes after what is held, in the order it came.
                if (mode === "append") {
                    const fresh = new Map(items.map((entry) => [entry.id, entry]));
                    const held = new Set((current ?? []).map((entry) => entry.id));
                    return [
                        ...(current ?? []).map((entry) =>
                            newer(entry.id) ? entry : (fresh.get(entry.id) ?? entry)
                        ),
                        ...items.filter((entry) => !held.has(entry.id))
                    ];
                }
                const next = mergeDevices(current, items, newer);
                const listed = new Set(next.map((entry) => entry.id));
                // Past what was read again, what is held stays.
                const rest = mode === "start" ? (current ?? []).slice(items.length) : [];
                return [...next, ...rest.filter((entry) => !listed.has(entry.id))];
            });
            setOpened((current) =>
                current && !newer(current.id)
                    ? (items.find((entry) => entry.id === current.id) ?? current)
                    : current
            );
        },
        [holds]
    );
    const takeAccounts = useCallback((next: DeviceAccountView[]) => {
        setAccounts((current) => (sameAccounts(current, next) ? current : next));
    }, []);
    pages.onRead.current = (read) => {
        takeDevices(read.items, read.startedAt, read.mode);
        if (read.summary) setSummary(read.summary);
        if (read.accounts) takeAccounts(read.accounts);
    };
    pages.onError.current = setError;
    /** The pages on screen, read again: no account is called. */
    const reread = pages.refresh;
    /** What an action answered: the accounts as they stand, and a fresh read. */
    const take = useCallback(
        (result: { accounts?: DeviceAccountView[] }) => {
            if (result.accounts) takeAccounts(result.accounts);
            void reread();
        },
        [takeAccounts, reread]
    );

    /** Which screen the list on display belongs to, so another place's doors
     *  are never kept under this one's name while a switch is being read. */
    const listedFor = useRef<string | null>(null);
    if (pages.answeredFor) listedFor.current = pages.answeredFor;

    // What this browser last saw, drawn before the first paint so a cached
    // screen never shows a skeleton; then the stored list, which moves only
    // what differs from it. Another place with nothing kept waits for its
    // read rather than showing this one's doors.
    useLayoutEffect(() => {
        const cached = readCachedDevices(cacheKey);
        listedFor.current = cached ? cacheKey : null;
        if (cached) markRead(cached.devices);
        setDevices(cached ? cached.devices : null);
        if (cached) setAccounts(cached.accounts);
        setSummary(cached?.summary ?? null);
        setFavorites(cached?.favorites ? new Set(cached.favorites) : null);
        setRooms(cached?.rooms ?? null);
        setHardware(cached?.hardware ?? null);
        setPicked(readTab(cacheKey) ?? cached?.tab ?? null);
    }, [cacheKey, setRooms]);

    const shownKey = useRef(cacheKey);
    shownKey.current = cacheKey;
    const loadHardware = useCallback(async () => {
        const result = await actions
            .listPlaceHardwareAction()
            .catch(() => ({ hardware: undefined, error: undefined }));
        if (shownKey.current !== cacheKey) return;
        // A read that failed keeps what this browser last saw.
        setHardware((kept) => result.hardware ?? kept ?? []);
        if (result.error) setError(result.error);
    }, [cacheKey]);

    useEffect(() => void loadHardware(), [loadHardware]);

    useEffect(() => {
        // A search's answer is not what the screen opens on.
        if (devices && listedFor.current === cacheKey && !searching) {
            writeCachedDevices(cacheKey, {
                devices: devices.slice(0, DEVICE_SCREEN_PAGE),
                summary: summary ?? undefined,
                tab: picked ?? undefined,
                accounts,
                favorites: favorites ? [...favorites] : undefined,
                rooms: rooms ?? undefined,
                hardware: hardware ?? undefined
            });
        }
    }, [cacheKey, devices, accounts, favorites, rooms, hardware, summary, searching, picked]);

    /**
     * Ask the account what it has now.
     *
     * `quiet` is spent without a spinner on a screen nobody asked to wait for -
     * the one-shot read fired a few seconds after a press, to catch a lock as
     * it settles, rather than making the devices themselves speak up. The loud
     * version is somebody pressing "Check again", and that one is allowed to
     * wake them: it is the difference between "as far as we know" and "as of
     * now", and it is only ever spent when a person asked for it.
     *
     * When it was last checked comes back with the devices, which is what moves
     * each row's "Updated" line (`markRead` through `take`).
     */
    const sync = useCallback(
        async (quiet = false) => {
            if (!quiet) setRefreshing(true);
            const result = await actions.syncDevicesAction({ probe: !quiet });
            if (!quiet) setRefreshing(false);
            take(result);
            if (!quiet) setError(result.error ?? "");
        },
        [take]
    );

    const settle = (device: DeviceView) =>
        update((entry) => (entry.id === device.id ? device : entry));

    const connected = accounts.length > 0;
    const accountList = JSON.stringify(accounts.map(({ id, settings }) => [id, settings]));
    useEffect(() => {
        if (!canManage || !connected) return;
        let current = true;
        void actions.accountNetworksAction().then(
            (answer) => {
                if (current) setNetworks(answer.networks ?? []);
            },
            () => {
                if (current) setNetworks([]);
            }
        );
        return () => {
            current = false;
        };
    }, [canManage, connected, accountList]);

    /**
     * A pushed change. Only the devices it names move; the "updated" line moves
     * for every device it confirms. An account connected or removed somewhere
     * else changes which devices are here at all, so that is read again whole.
     */
    const heldDevices = useRef<readonly DeviceView[]>([]);
    heldDevices.current = devices ?? [];
    const rereadSoon = pages.refreshSoon;
    const heldAccounts = useRef(accounts);
    heldAccounts.current = accounts;
    // A device being pressed is left alone until its answer: a read that
    // started before the press would otherwise flip the switch back under the
    // finger. Its answer, and the push that follows it, settle it.
    const receive = useCallback(
        (pushed: DeviceChange) => {
            const seen = pushed.seen;
            if (seen) markSeen(seen.ids.map((id) => [id, seen.at] as const));
            const listed = new Set(heldDevices.current.map((entry) => entry.id));
            // One that is new, has left or came back changes the lists and counts.
            if (pushed.devices.some((entry) => !listed.has(entry.id) || entry.gone))
                rereadSoon();
            const change = {
                ...pushed,
                devices: pushed.devices.filter(
                    (entry) => listed.has(entry.id) && !holds(entry.id)
                )
            };
            if (change.devices.length || change.removed.length) {
                const now = Date.now();
                for (const entry of change.devices) pushedAt.current.set(entry.id, now);
                for (const id of change.removed) pushedAt.current.set(id, now);
                setDevices((current) => applyDeviceChange(current, change));
                const gone = new Set(change.removed);
                setOpened((current) => {
                    if (!current) return current;
                    if (gone.has(current.id)) return null;
                    return change.devices.find((entry) => entry.id === current.id) ?? current;
                });
            }
            const next = change.accounts;
            if (next) {
                const before = heldAccounts.current.map((account) => account.id).sort();
                const after = next.map((account) => account.id).sort();
                setAccounts((current) => (sameAccounts(current, next) ? current : [...next]));
                if (before.join() !== after.join()) void reread();
            }
        },
        [reread, rereadSoon, holds]
    );

    // Every open - the first, a tab brought back, a dropped connection -
    // catches up on what it was not told: a change that landed between the
    // read above and the stream subscribing is never pushed afterwards.
    useDeviceStream({
        enabled: devices !== null,
        placeId,
        onChange: receive,
        onReady: () => void reread()
    });

    // Stable across renders, so a card whose device did not change is not
    // redrawn because the screen around it was.
    const latestAct = useRef(act);
    latestAct.current = act;
    const quick = useQuickBatch(act, placeId, here);
    const actOnRow = useCallback(
        (device: DeviceView, action: DeviceAction, command?: DeviceCommand) => {
            if (quick.collect(device, action, command)) return;
            // Thrown by `act` so the panel can show it; on the row the line above
            // the list already has.
            void latestAct.current(device, action, command).catch(() => undefined);
        },
        [quick.collect]
    );
    // Stable for the same reason: a card is moved among what is on screen now.
    const onScreenKeys = useRef<{ card: string; entries: string[] }[]>([]);
    onScreenKeys.current = shownCards.map(({ card }) => ({
        card: card.key,
        entries: card.type === "devices" ? card.entries.map((entry) => entry.key) : [card.key]
    }));
    const { arrange } = arrangement;
    const reorder = useMemo(() => {
        const apply = (move: (keys: string[]) => string[]) => {
            const shown = onScreenKeys.current;
            const next = move(shown.map((item) => item.card));
            if (next.every((key, index) => key === shown[index]!.card)) return;
            const entries = new Map(shown.map((item) => [item.card, item.entries]));
            void arrange(next.flatMap((key) => entries.get(key) ?? []));
        };
        return {
            move: (key: string, delta: -1 | 1) => apply((keys) => order.stepKey(keys, key, delta)),
            drop: (from: string, to: string) => apply((keys) => order.moveKey(keys, from, to))
        };
    }, [arrange]);
    const openDevice = useCallback((device: DeviceView) => setOpened(device), []);
    // A device a link named is read by id: it need not be on the first page.
    useEffect(() => {
        if (!initialDevice) return;
        let current = true;
        void automationActions.devicesByIdsAction(placeId, [initialDevice]).then(
            (result) => {
                const found = result.devices?.[0];
                if (current && found) setOpened(found);
            },
            () => undefined
        );
        return () => {
            current = false;
        };
    }, [initialDevice, placeId]);

    /**
     * Put a device, camera, UPS or NAS in a room. Moved on screen at once, and
     * put back with the reason if the server refuses.
     */
    const assign = useCallback(
        async (entry: ListEntry, roomId: string | null) => {
            const before = list.entryRoom(entry);
            if (before === roomId) return;
            const move = (to: string | null) =>
                entry.type === "device"
                    ? update((item) =>
                          item.id === entry.device.id ? { ...item, roomId: to } : item
                      )
                    : setHardware((current) =>
                          (current ?? []).map((item) =>
                              item.kind === entry.hardware.kind && item.id === entry.hardware.id
                                  ? { ...item, roomId: to }
                                  : item
                          )
                      );
            move(roomId);
            const result = await runAction(
                () =>
                    actions.assignRoomAction({
                        kind: entry.type === "device" ? "device" : entry.hardware.kind,
                        id: entry.type === "device" ? entry.device.id : entry.hardware.id,
                        roomId
                    }),
                setError
            );
            if (!result || result.error) {
                move(before);
                if (result?.error) setError(result.error);
            }
        },
        [update]
    );

    const disconnect = async () => {
        if (!disconnecting) return;
        const result = await runAction(
            () => actions.disconnectDeviceAccountAction(disconnecting.id),
            setError
        );
        setDisconnecting(null);
        if (!result || result.error) {
            if (result?.error) setError(result.error);
            return;
        }
        take(result);
    };

    const loadMoreGone = async () => {
        const last = gone[gone.length - 1];
        if (!last) return;
        setLoadingGone(true);
        const result = await runAction(
            () =>
                actions.devicePageAction({
                    tab: null,
                    kinds: [],
                    typed: false,
                    query: "",
                    accountId: null,
                    cursor: null,
                    goneAfter: last.id
                }),
            setError
        );
        setLoadingGone(false);
        if (!result) return;
        if (result.error) setError(result.error);
        const found = result.gone;
        if (found) setMoreGone((before) => [...before, ...found]);
    };

    const settleGone = async (device: DeviceView, choice: "restore" | "forget") => {
        const result = await runAction(
            () => actions.settleGoneDeviceAction(device.id, choice),
            setError
        );
        if (!result || result.error) {
            if (result?.error) setError(result.error);
            return;
        }
        setMoreGone((before) => before.filter((entry) => entry.id !== device.id));
        take({});
    };
    const forget = async () => {
        if (!forgetting) return;
        await settleGone(forgetting, "forget");
        setForgetting(null);
    };

    /** One dialog, two jobs, and the difference is which account it was opened
     *  on. Closing it has to forget that either way. */
    const settleConnection = (result: Connected) => {
        take(result);
        setConnecting(false);
        setStartOn(null);
        setReconnecting(null);
    };
    const closeConnect = () => {
        setConnecting(false);
        setStartOn(null);
        setReconnecting(null);
    };
    /** The connect dialog, straight on the way in an account is switched to. */
    const switchTo = (start: string) => {
        setStartOn(start);
        setConnecting(true);
    };

    // One dialog, in the same place in every branch below: it can be opened
    // while the list is still being read, and a dialog that moved when the list
    // arrived would be a new one - with whatever had been typed into it gone.
    const connectDialog = (
        <ConnectDialog
            open={connecting || reconnecting !== null}
            reconnect={reconnecting}
            start={startOn}
            accounts={accounts}
            onAdded={take}
            onClose={closeConnect}
            onConnected={settleConnection}
        />
    );

    // Still reading: the bar's own frame, with the button that connects
    // something already live. Only the accounts and the devices wait, since they
    // are what the read decides. t("devicesView.checkAgain") waits too - there is nothing yet
    // to check again.
    if (devices === null || (!connected && hardware === null)) {
        return (
            <>
                <div className="flex flex-col gap-4">
                    <div className="flex flex-wrap items-center gap-2">
                        <Skeleton className="h-8 w-48" />
                        <span className="flex-1" />
                        {canManage && (
                            <Button size="sm" onClick={() => setConnecting(true)}>
                                <Plus className="size-4 shrink-0" />
                                {t("devicesView.connect")}
                            </Button>
                        )}
                    </div>
                    {onAccounts ? <AccountsTableSkeleton /> : <DeviceGridSkeleton />}
                </div>
                {connectDialog}
            </>
        );
    }

    if (!connected && hardware !== null && hardware.length === 0) {
        return (
            <>
                <EmptyState
                    title={t("devicesView.emptyTitle")}
                    description={
                        canManage ? t("devicesView.emptyManage") : t("devicesView.emptyView")
                    }
                    action={
                        canManage ? (
                            <Button size="sm" onClick={() => setConnecting(true)}>
                                <Plus className="size-4 shrink-0" />
                                {t("devicesView.connect")}
                            </Button>
                        ) : undefined
                    }
                />
                {connectDialog}
            </>
        );
    }

    // Held as a value so the dialog can sit beside it, where the two branches
    // above put theirs.
    const view = (
        <div className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center gap-2">
                <span className="flex-1" />
                {!onAccounts && accounts.length > 0 && (
                    <Button
                        size="sm"
                        variant="outline"
                        aria-label={t("devicesView.accounts")}
                        title={t("devicesView.accounts")}
                        onClick={() => router.push("/places/devices/accounts")}
                    >
                        <Link2 className="size-4 shrink-0" />
                        <span className="hidden sm:inline">{t("devicesView.accounts")}</span>
                    </Button>
                )}
                {canManage && !onAccounts && (
                    <Button
                        size="sm"
                        variant="outline"
                        aria-label={t("devicesView.rooms")}
                        title={t("devicesView.rooms")}
                        onClick={() => setArranging(true)}
                    >
                        <DoorOpen className="size-4 shrink-0" />
                        <span className="hidden sm:inline">{t("devicesView.rooms")}</span>
                    </Button>
                )}
                {canManage && (
                    <Button size="sm" onClick={() => setConnecting(true)}>
                        <Plus className="size-4 shrink-0" />
                        {t("devicesView.connect")}
                    </Button>
                )}
                <Button
                    size="sm"
                    variant="ghost"
                    aria-label={t("devicesView.checkAgain")}
                    title={t("devicesView.checkAgain")}
                    disabled={refreshing}
                    onClick={() => void sync()}
                >
                    <RefreshCw className={cn("size-4", refreshing && "animate-spin")} />
                </Button>
            </div>

            {onAccounts && accounts.length === 0 && (
                <EmptyState
                    title={t("devicesView.noAccountsTitle")}
                    description={
                        canManage
                            ? t("devicesView.noAccountsManage")
                            : t("devicesView.noAccountsView")
                    }
                />
            )}

            {onAccounts && accounts.length > 0 && (
                <AccountsTable
                    accounts={accounts}
                    canManage={canManage}
                    shownAccountId={null}
                    onShowDevices={(id) =>
                        router.push(
                            id
                                ? `/places/devices?account=${encodeURIComponent(id)}`
                                : "/places/devices"
                        )
                    }
                    onReconnect={setReconnecting}
                    onConnect={switchTo}
                    onLink={setLinking}
                    onAdjust={setAdjusting}
                    onDisconnect={setDisconnecting}
                />
            )}

            {onAccounts &&
                canManage &&
                accounts.some(
                    (each) => each.connection === "lg-thinq" && each.deviceCount === 0
                ) && <LgSpeakers accounts={accounts} onAdded={take} quiet />}

            {!onAccounts && accountShown && (
                <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
                    <span className="min-w-0 truncate font-medium" title={accountShown.label}>
                        {t("devicesView.devicesOf", { name: accountShown.label })}
                    </span>
                    <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                            setAccountPicked(null);
                            router.replace("/places/devices");
                        }}
                    >
                        {t("devicesView.showAllDevices")}
                    </Button>
                </div>
            )}

            {onAccounts && (
                <HandoverNotes
                    accounts={accounts}
                    canManage={canManage}
                    onRemove={setDisconnecting}
                />
            )}

            {accounts
                // One left empty by a move says so above, with its own button,
                // and one replaced by another connection is not failing.
                .filter(
                    (account) =>
                        account.status !== "ok" &&
                        account.status !== "replaced" &&
                        !account.movedOut &&
                        // Switched off is not broken, and a dismissed one stays
                        // on the accounts table.
                        !(account.status === "unreachable" && account.quietWhenOff) &&
                        dismissed[account.id] !== account.status
                )
                .map((account) => {
                    // A plan that ran out at the maker: where the make has a way
                    // in that needs no such plan, switching to it is the button,
                    // and the maker's console stays in the account's menu.
                    // Otherwise the console is the only way out, so it is here.
                    const connection = registry.deviceConnection(account.connection);
                    const said = connection ? registry.connectionWords(t, connection) : null;
                    const instead = registry.recommendedConnection(account.brand);
                    const offerInstead =
                        account.status === "lapsed" && instead && instead.id !== account.connection;
                    const switchable = canManage && offerInstead;
                    // Refused by the maker's cloud, with every device still
                    // answering another way: said, but not in alarm.
                    const own = summary?.accounts[account.id] ?? { devices: 0, online: 0 };
                    const calm =
                        account.status === "lapsed" &&
                        own.devices > 0 &&
                        own.online === own.devices;
                    return (
                        <div
                            key={account.id}
                            className={cn(
                                "flex flex-wrap items-center gap-3 rounded-lg border px-3 py-2",
                                calm ? "border-border bg-card" : "border-danger-edge bg-danger-soft"
                            )}
                        >
                            <p
                                className={cn(
                                    "min-w-0 flex-[1_1_16rem] text-sm",
                                    !calm && "text-danger"
                                )}
                            >
                                {account.status === "unauthorized"
                                    ? t("devicesView.refused", { name: account.label })
                                    : account.status === "lapsed"
                                      ? t("devicesView.lapsed", { name: account.label })
                                      : t("devicesView.unreachable", { name: account.label })}
                                {account.statusNote
                                    ? ` ${placesRefusalText(t, account.statusNote)}`
                                    : ""}
                            </p>
                            {canManage && account.status === "unauthorized" && (
                                <Button
                                    className="ms-auto"
                                    size="sm"
                                    onClick={() => setReconnecting(account)}
                                >
                                    {t("devicesView.reconnect")}
                                </Button>
                            )}
                            {/* Refused, holding nothing, and another of the same
                                kind works: a leftover to delete. */}
                            {canManage &&
                                account.status === "unauthorized" &&
                                own.devices === 0 &&
                                accounts.some(
                                    (other) =>
                                        other.id !== account.id &&
                                        other.connection === account.connection &&
                                        other.status === "ok"
                                ) && (
                                    <Button
                                        size="sm"
                                        variant="outline"
                                        onClick={() => setDisconnecting(account)}
                                    >
                                        {t("devicesView.disconnectTitle")}
                                    </Button>
                                )}
                            {/* A plan extended at the maker, or a cloud back
                                up, is noticed by the next background read;
                                this is that read now, for somebody who has
                                just fixed it and is waiting to see. */}
                            {account.status !== "unauthorized" && (
                                <Button
                                    size="sm"
                                    variant="outline"
                                    disabled={refreshing}
                                    onClick={() => void sync()}
                                >
                                    <RefreshCw
                                        className={cn(
                                            "size-4 shrink-0",
                                            refreshing && "animate-spin"
                                        )}
                                    />
                                    {t("devicesView.checkAgain")}
                                </Button>
                            )}
                            {account.status === "lapsed" && connection?.link && !switchable && (
                                <Button asChild size="sm">
                                    <a href={connection.link.href} target="_blank" rel="noreferrer">
                                        {t("devicesView.openWhere", {
                                            where: said?.link?.label ?? connection.link.label
                                        })}
                                    </a>
                                </Button>
                            )}
                            {canManage && offerInstead && (
                                <Button size="sm" onClick={() => switchTo(instead.id)}>
                                    {t("devicesView.switchTo", {
                                        label: registry.connectionWords(t, instead).label
                                    })}
                                </Button>
                            )}
                            <Button
                                size="icon"
                                variant="ghost"
                                className="size-8 shrink-0"
                                aria-label={t("devicesView.dismissBanner", { name: account.label })}
                                onClick={() => void dismiss(account)}
                            >
                                <X className="size-4" />
                            </Button>
                        </div>
                    );
                })}

            {error && (
                <p
                    role="alert"
                    className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger-ink"
                >
                    {error}
                </p>
            )}

            {!onAccounts && (
                <>
                    {summary?.unplaced && (
                        <p className="text-xs text-muted-foreground">
                            {t("devicesView.unplacedNote")}
                        </p>
                    )}

                    <LightGroups
                        placeId={placeId}
                        devices={devices}
                        hasLights={summary?.kinds.includes("light") ?? false}
                        canControl={canControl}
                        canManage={canManage}
                        onDevices={update}
                        setError={setError}
                    />

                    <GoneDevices
                        devices={gone}
                        total={goneTotal}
                        loading={loadingGone}
                        onMore={loadMoreGone}
                        canManage={canManage}
                        onSettle={async (device, choice) => {
                            if (choice === "forget") setForgetting(device);
                            else await settleGone(device, choice);
                        }}
                    />

                    {total > 0 && (present.length > 1 || total > 8) && (
                        <div className="flex flex-wrap items-center gap-2">
                            <SearchField
                                value={query}
                                onChange={(event) => setQuery(event.target.value)}
                                placeholder={t("devicesView.search")}
                                aria-label={t("devicesView.search")}
                                wrapperClassName="w-full sm:w-auto sm:flex-1 sm:max-w-xs"
                            />
                            {present.length > 1 && (
                                <div
                                    role="group"
                                    aria-label={t("devicesView.typeFilter")}
                                    className="flex min-w-0 flex-wrap items-center gap-1.5"
                                >
                                    <Button
                                        size="sm"
                                        variant={kindsShown.size === 0 ? "secondary" : "ghost"}
                                        aria-pressed={kindsShown.size === 0}
                                        onClick={() => setKindsShown(new Set())}
                                    >
                                        {t("devicesView.allTypes")}
                                    </Button>
                                    {present.map((label) => {
                                        const on = kindsShown.has(label);
                                        return (
                                            <Button
                                                key={label}
                                                size="sm"
                                                variant={on ? "secondary" : "ghost"}
                                                aria-pressed={on}
                                                onClick={() =>
                                                    setKindsShown((current) => {
                                                        const next = new Set(current);
                                                        if (on) next.delete(label);
                                                        else next.add(label);
                                                        return next;
                                                    })
                                                }
                                            >
                                                {label}
                                            </Button>
                                        );
                                    })}
                                </div>
                            )}
                        </div>
                    )}

                    {tabbed && !settled && (
                        <Skeleton className="h-[3.25rem] w-64 max-w-full rounded-xl" />
                    )}
                    {tabbed && settled && total > 0 && (
                        <RoomTabs tab={tab} rooms={rooms ?? []} onPick={pickTab} />
                    )}

                    {(tabbed && !settled) || (pages.loading && filtered.length === 0) ? (
                        <DeviceGridSkeleton />
                    ) : total === 0 && gone.length > 0 ? null : total === 0 ? (
                        <EmptyState
                            title={t("devicesView.nothingTitle")}
                            description={t("devicesView.nothingBody")}
                        />
                    ) : searching && filtered.length === 0 ? (
                        <EmptyState
                            title={t("devicesView.noMatchTitle")}
                            description={t("devicesView.noMatchBody")}
                        />
                    ) : (
                        <div className="flex flex-col gap-4" {...quick.areaProps}>
                            {shownCards.length === 0 ? (
                                <EmptyState
                                    title={t(
                                        tab === cards.FAVORITES_TAB
                                            ? "deviceCards.emptyFavorites"
                                            : "deviceCards.emptyRoom"
                                    )}
                                    description={t(
                                        tab === cards.FAVORITES_TAB
                                            ? "deviceCards.emptyFavoritesBody"
                                            : "deviceCards.emptyRoomBody"
                                    )}
                                />
                            ) : (
                                <VirtualCardGrid
                                    cards={shownCards}
                                    onEnd={pages.more ? pages.loadMore : undefined}
                                    render={({ card }) =>
                                        card.type === "devices" ? (
                                            <DeviceCard
                                                key={card.key}
                                                entries={card.entries}
                                                canControl={canControl}
                                                canManage={canManage}
                                                placeId={placeId}
                                                rooms={rooms}
                                                favorite={card.entries.some((entry) =>
                                                    starred.has(entry.key)
                                                )}
                                                busy={
                                                    pending.find((press) =>
                                                        card.entries.some(
                                                            (entry) => entry.device.id === press.id
                                                        )
                                                    )?.action ?? null
                                                }
                                                onOpen={openDevice}
                                                onAct={actOnRow}
                                                onAssign={assign}
                                                onFavorite={setFavorite}
                                                reorder={tabbed ? reorder : undefined}
                                                picked={card.entries.some((entry) =>
                                                    quick.picked.has(entry.device.id)
                                                )}
                                            />
                                        ) : (
                                            <HardwareCard
                                                key={card.key}
                                                entry={card}
                                                canManage={canManage}
                                                placeId={placeId}
                                                rooms={rooms}
                                                roomName={
                                                    card.hardware.roomId
                                                        ? roomNames.get(card.hardware.roomId)
                                                        : undefined
                                                }
                                                favorite={starred.has(card.key)}
                                                onFavorite={setFavorite}
                                                onAssign={assign}
                                                reorder={tabbed ? reorder : undefined}
                                            />
                                        )
                                    }
                                />
                            )}
                        </div>
                    )}
                </>
            )}
            {quick.bar}
            <DevicePanel
                device={opened}
                canControl={canControl}
                canManage={canManage}
                placeId={placeId}
                networks={networks}
                devices={here}
                sharedAccount={
                    (accounts.find((account) => account.id === opened?.accountId)?.deviceCount ??
                        0) > 1
                }
                onClose={() => setOpened(null)}
                onAct={act}
                onEdit={(device) => {
                    setOpened(null);
                    setEditing(device);
                }}
            />

            <DeviceDialog
                device={editing}
                places={places}
                onReplaced={() => {
                    setEditing(null);
                    void sync(true);
                }}
                onClose={() => setEditing(null)}
                onSaved={(device) => {
                    settle(device);
                    setEditing(null);
                }}
                onTracked={settle}
            />

            <NukiLocalDialog account={linking} onClose={() => setLinking(null)} />
            <RoomsDialog
                open={arranging}
                placeId={placeId}
                onClose={() => setArranging(false)}
                onChanged={() => {
                    void sync();
                    void loadHardware();
                    void actions.listRoomsAction(placeId).then(
                        (result) => setRooms(result.rooms ?? []),
                        () => undefined
                    );
                }}
            />
            <AccountOptionsDialog
                account={accounts.find((account) => account.id === adjusting) ?? null}
                onClose={() => setAdjusting(null)}
                onChanged={(changed) =>
                    setAccounts((current) =>
                        current.map((account) => (account.id === changed.id ? changed : account))
                    )
                }
            />
            <ConfirmDeleteDialog
                open={disconnecting !== null}
                onOpenChange={(open) => (open ? undefined : setDisconnecting(null))}
                name={disconnecting?.label ?? ""}
                kind="connection"
                title={t("devicesView.disconnectTitle")}
                question={t.rich("devicesView.disconnectQuestion", {
                    name: disconnecting?.label ?? "",
                    em: (chunks) => <span className="font-medium text-foreground">{chunks}</span>
                })}
                requireTyping={false}
                description={
                    disconnecting?.movedOut
                        ? t("devicesView.disconnectMovedBody", { to: disconnecting.movedOut.to })
                        : t("devicesView.disconnectBody")
                }
                confirmLabel={t("devicesView.disconnect")}
                onConfirm={disconnect}
            />
            <ConfirmDeleteDialog
                open={forgetting !== null}
                onOpenChange={(open) => (open ? undefined : setForgetting(null))}
                name={forgetting?.name ?? ""}
                kind="device"
                title={t("devicesView.goneRemoveTitle")}
                question={t.rich("devicesView.goneRemoveQuestion", {
                    name: forgetting?.name ?? "",
                    em: (chunks) => <span className="font-medium text-foreground">{chunks}</span>
                })}
                requireTyping={false}
                description={t("devicesView.goneRemoveBody")}
                confirmLabel={t("devicesView.goneRemove")}
                onConfirm={forget}
            />
        </div>
    );

    return (
        <>
            {view}
            {connectDialog}
        </>
    );
}

const NO_FAVORITES: ReadonlySet<string> = new Set();
const NO_DEVICES: DeviceView[] = [];
const TAB_KEY = "polaris.places.devices.tab:";

/** The tab last picked on this screen. Storage may be blocked. */
function readTab(cacheKey: string): string | null {
    try {
        return window.localStorage.getItem(TAB_KEY + cacheKey);
    } catch {
        return null;
    }
}

function writeTab(cacheKey: string, tab: string): void {
    try {
        window.localStorage.setItem(TAB_KEY + cacheKey, tab);
    } catch {
        // Blocked: the next open picks a tab itself.
    }
}

/** Favorites, each room and what is in none, with a menu to jump to any of them
 *  where the strip is longer than the screen. */
function RoomTabs({
    tab,
    rooms,
    onPick
}: {
    tab: string;
    rooms: readonly { id: string; name: string }[];
    onPick: (tab: string) => void;
}) {
    const t = usePlacesT();
    const tabs = [
        { value: cards.FAVORITES_TAB, name: t("deviceCards.favorites") },
        ...rooms.map((room) => ({ value: room.id, name: room.name })),
        { value: cards.UNASSIGNED_TAB, name: t("deviceCards.unassigned") }
    ];
    return (
        <div className="flex min-w-0 items-center gap-2">
            <SegmentedControl
                aria-label={t("deviceCards.tabs")}
                size="lg"
                value={tab}
                onValueChange={onPick}
                options={tabs.map((entry) => ({
                    value: entry.value,
                    title: entry.name,
                    label: (
                        <span className="block max-w-48 truncate" title={entry.name}>
                            {entry.name}
                        </span>
                    )
                }))}
            />
            {rooms.length > 0 && (
                <Select
                    aria-label={t("deviceCards.pick")}
                    // On a phone the strip takes the row and is swiped instead.
                    className="ms-auto hidden h-11 w-44 shrink-0 sm:flex"
                    value={tab}
                    onValueChange={onPick}
                    options={tabs.map((entry) => ({ value: entry.value, label: entry.name }))}
                />
            )}
        </div>
    );
}
