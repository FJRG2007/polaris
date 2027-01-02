"use client";

/**
 * Shared notification state. The bell and the notifications page read from this
 * one store instead of each holding a copy, which is what makes reading an item
 * on the page clear the bell badge immediately. The store is seeded server-side
 * for a correct first paint and then follows a server-sent event stream, so new
 * alerts arrive without a reload. Mutations apply locally first and roll back if
 * the server refuses them.
 *
 * The stream is shared with the other tabs of this device rather than opened
 * again in each of them, and so is every write made here. Two windows on the
 * same account therefore cost one connection, chime once between them, and show
 * an alert read in one as read in the other straight away.
 */

import { claimForDevice } from "@/lib/device-once";
import { closeDesktopNotice, notifyDesktop } from "@/lib/desktop-notify";
import { noticeAllowed } from "@/lib/notifications/browser-notices";
import { arrivalsMayAlert } from "@polaris/core";
import { useSessionScope } from "@/components/session-scope";
import type { NotificationView } from "@/lib/notification-service";
import { notificationStreamPath } from "@/lib/notifications/stream-path";
import { noteStreamConnection, reportAttention } from "@/lib/notifications/attention-report";
import { noteSounder } from "@/lib/notifications/sounding-client";
import { arrivedDeployResults, desktopBridge } from "@/lib/desktop-bridge";
import { openPeerChannel, subscribeSharedStream, type PeerChannel } from "@/lib/shared-stream";
import {
    createContext,
    useCallback,
    useContext,
    useEffect,
    useMemo,
    useRef,
    useState,
    type ReactNode
} from "react";
import {
    hasNewArrival,
    NOTIFICATION_SOUND_CHANGED,
    notificationSoundEnabled,
    playNotificationSound
} from "@/lib/notification-sound";
import {
    applyFeedMutation,
    FEED_CHANNEL,
    feedMessageSchema,
    PEER_WRITE_MS,
    type FeedMessage,
    type FeedMutation
} from "@/lib/notifications/feed-sync";
import {
    clearNotificationsAction,
    deleteNotificationAction,
    deleteNotificationsAction,
    markAllNotificationsReadAction,
    markNotificationReadAction,
    markNotificationsReadAction
} from "@/app/(app)/account/notifications/actions";
import { useShelfScope, useShelfSeed } from "@/components/shelf-scope";
import { unreadStacks } from "@/lib/notifications/stacks";
import { conversationLink } from "@/lib/mailbox/conversation-link";

export interface NotificationFeed {
    items: NotificationView[];
    unread: number;
    markRead: (id: string) => void;
    markAllRead: () => void;
    remove: (id: string) => void;
    clearAll: () => void;
    /** A selection, in one write rather than one per row. */
    markManyRead: (ids: readonly string[]) => void;
    removeMany: (ids: readonly string[]) => void;
    /**
     * Show these read now, for a change another screen is making that reads
     * them on the server as part of it - a conversation read or filed in Mail
     * reads the notices about it. Frames from the stream are held back until it
     * is answered; a refusal puts them back unread.
     */
    holdRead: (ids: readonly string[]) => NoticeHold;
}

/** A change another screen has asked the bell to show before the server has it. */
export interface NoticeHold {
    readonly settle: () => void;
    readonly abandon: () => void;
}

/** The longest the stream is held back for another screen's change. */
const HOLD_MS = 60_000;

const NO_HOLD: NoticeHold = { settle: () => undefined, abandon: () => undefined };

const FeedContext = createContext<NotificationFeed | null>(null);

/**
 * Mark the bell's notices about these Mail conversations read now, held until
 * Mail's own action is answered. Does nothing outside the provider.
 */
export function useHoldConversationNotices(): (threadIds: readonly string[]) => NoticeHold {
    // Read when called rather than when drawn, so the function stays the same
    // one while the feed changes under it.
    const current = useContext(FeedContext);
    const latest = useRef(current);
    latest.current = current;
    return useCallback((threadIds) => {
        const feed = latest.current;
        if (!feed || threadIds.length === 0) return NO_HOLD;
        const links = new Set(threadIds.map(conversationLink));
        const ids = feed.items
            .filter((row) => !row.read && row.href && links.has(row.href))
            .map((row) => row.id);
        return ids.length === 0 ? NO_HOLD : feed.holdRead(ids);
    }, []);
}

/** The shared feed. Only valid under NotificationsProvider. */
export function useNotificationFeed(): NotificationFeed {
    const feed = useContext(FeedContext);
    if (!feed) throw new Error("useNotificationFeed requires NotificationsProvider");
    return feed;
}

export function NotificationsProvider({
    initial,
    children
}: {
    initial: NotificationView[];
    children: ReactNode;
}) {
    const scope = useSessionScope();
    // The feed is the open shelf's: an alert about a company's work is on that
    // company's shelf and nowhere else, and one about the account is on all of
    // them. See `lib/shelf`. The server seeds it for the shelf it rendered, and
    // a switch re-seeds it rather than keeping the shelf just left.
    const shelf = useShelfScope();
    const [items, setItems] = useShelfSeed(initial);
    // A snapshot the server took before an in-flight mutation landed would undo
    // the optimistic update, so stream frames are ignored while one is running -
    // whether it is running here or in another tab of this device.
    const inFlight = useRef(0);
    const peerWriteUntil = useRef(0);
    const peers = useRef<PeerChannel<FeedMessage> | null>(null);
    // What this tab has already shown. Seeded from the first paint so the alerts
    // that were waiting when the page opened do not all chime at once.
    const seen = useRef(new Set(initial.map((row) => row.id)));
    // The same after a switch: the alerts waiting on the shelf just opened were
    // already there, and the first frame of its stream must not chime for them.
    useEffect(() => {
        for (const row of initial) seen.current.add(row.id);
        // Only on a switch - `initial` is a new array on every server render.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [shelf]);

    useEffect(() => {
        // Per shelf, like the feed: "read them all" in a tab on one shelf is
        // not a write to the rows another tab is showing for a different one.
        const channel = openPeerChannel<FeedMessage>(
            `${FEED_CHANNEL}:${shelf}`,
            scope,
            (message) => {
                const parsed = feedMessageSchema.safeParse(message);
                if (!parsed.success) return;
                if (parsed.data.kind === "end") {
                    peerWriteUntil.current = 0;
                    return;
                }
                const { mutation } = parsed.data;
                peerWriteUntil.current = Date.now() + PEER_WRITE_MS;
                setItems((rows) => applyFeedMutation(rows, mutation));
            }
        );
        peers.current = channel;
        return () => {
            peers.current = null;
            channel.close();
        };
    }, [scope, shelf]);

    /**
     * Bumped when the sound switch moves, which reconnects the stream below.
     *
     * The address carries whether this client would make the sound, because the
     * server skips a silenced one when it elects the client to chime - and a
     * connection only says that when it opens. Everything following this stream
     * reconnects on the same announcement, so they go on agreeing about one
     * address for it; two spellings alive at once would be two connections with
     * only one of them elected. See `notifications/stream-path`.
     */
    // Say whether anybody is at this client - the app from the system, a
    // browser from the last touch - so the sounds go where somebody is. See
    // `notifications/attention-report`.
    useEffect(() => reportAttention(), []);

    const [soundChanged, setSoundChanged] = useState(0);
    useEffect(() => {
        const moved = () => setSoundChanged((was) => was + 1);
        window.addEventListener(NOTIFICATION_SOUND_CHANGED, moved);
        return () => window.removeEventListener(NOTIFICATION_SOUND_CHANGED, moved);
    }, []);

    useEffect(
        () =>
            subscribeSharedStream(notificationStreamPath(shelf), scope, ({ data, owner }) => {
                // Before anything below can skip the frame: which kind of client
                // makes the sounds is not part of the feed, and a frame dropped
                // here would leave it stale until the next change.
                noteSounder(data);
                noteStreamConnection(data, owner);
                if (inFlight.current > 0 || Date.now() < peerWriteUntil.current) return;
                try {
                    const payload = JSON.parse(data) as {
                        items?: NotificationView[];
                        chime?: unknown;
                        quiet?: unknown;
                    };
                    if (!Array.isArray(payload.items)) return;
                    // Do not disturb, as the server worked it out: rows still
                    // land, and only a critical one may sound or raise a notice.
                    const quiet = payload.quiet === true;
                    const fresh = payload.items.filter(
                        (row) => !row.read && !seen.current.has(row.id)
                    );
                    // Inside the desktop app a finished deploy is also a notice
                    // from the system, as the app's own pushes are: a build is
                    // exactly what somebody switches away from while it runs.
                    // Taken before the rows below are marked as seen.
                    if (desktopBridge() && noticeAllowed("alerts")) {
                        for (const row of arrivedDeployResults(seen.current, payload.items)) {
                            if (!arrivalsMayAlert(quiet, [row])) continue;
                            void claimForDevice(`${scope}:deploy-notice:${row.id}`, 60_000).then(
                                (mine) => {
                                    if (!mine || document.hasFocus()) return;
                                    void notifyDesktop({
                                        title: row.title,
                                        body: row.body ?? undefined,
                                        tag: `notification:${row.id}`,
                                        href: row.href ?? undefined
                                    });
                                }
                            );
                        }
                    }
                    // Every tab records what it has seen, so the one that ends up
                    // holding the connection later does not chime for a backlog it
                    // was already showing.
                    const arrived = hasNewArrival(seen.current, payload.items);
                    // The chime belongs to the machine, not to the tab, so the
                    // tabs settle between themselves which of them makes it -
                    // four windows are one sound. It is claimed rather than left
                    // to whichever tab holds the connection, because on an
                    // install served over plain http every tab holds one of its
                    // own; see `device-once`.
                    // Two gates, because there are two ways to end up with one
                    // event and several Polarizes. The server says which CLIENT
                    // makes the sound, which is the only place the browser and the
                    // desktop app can be compared at all; `claimForDevice` then
                    // says which TAB of that client does, which no server can see.
                    // Only `false` is silence: a frame from a Polaris that predates
                    // this says nothing, and a missing answer must not mute a
                    // device.
                    const elected = payload.chime !== false;
                    if (
                        arrived &&
                        elected &&
                        notificationSoundEnabled() &&
                        arrivalsMayAlert(quiet, fresh)
                    ) {
                        void claimForDevice(`${scope}:notification-chime`).then((mine) => {
                            if (mine) playNotificationSound();
                        });
                    }
                    setItems(payload.items);
                } catch {
                    // A malformed frame is not worth recovering from; the next tick resends the state.
                }
            }),
        [scope, shelf, soundChanged]
    );

    // A notice the system is still showing for an alert that has since been read
    // - here, in another tab, or in the desktop app - is taken down with it, as
    // Chat and Mail do for theirs. Only a row still listed and now read: one that
    // left the list because the shelf changed is not answered.
    const unreadBefore = useRef(new Set(initial.filter((row) => !row.read).map((row) => row.id)));
    useEffect(() => {
        for (const row of items) {
            if (row.read && unreadBefore.current.has(row.id)) closeDesktopNotice(`notification:${row.id}`);
        }
        unreadBefore.current = new Set(items.filter((row) => !row.read).map((row) => row.id));
    }, [items]);

    /** Apply a change here and in the other tabs, run it on the server, and
     *  restore this tab on failure. */
    const apply = useCallback((mutation: FeedMutation, run: () => Promise<void>) => {
        let snapshot: NotificationView[] = [];
        setItems((rows) => {
            snapshot = rows;
            return applyFeedMutation(rows, mutation);
        });
        inFlight.current += 1;
        peers.current?.post({ kind: "begin", mutation });
        void run()
            .catch(() => setItems(snapshot))
            .finally(() => {
                inFlight.current -= 1;
                peers.current?.post({ kind: "end" });
            });
    }, []);

    const value = useMemo<NotificationFeed>(() => {
        // Alerts that say the same thing are drawn as one, and counted as one.
        const unread = unreadStacks(items);
        return {
            items,
            unread,
            markRead: (id) => {
                if (!items.some((row) => row.id === id && !row.read)) return;
                apply({ kind: "read", id }, () => markNotificationReadAction(id));
            },
            markAllRead: () => {
                if (unread === 0) return;
                apply({ kind: "readAll" }, () => markAllNotificationsReadAction());
            },
            remove: (id) => {
                apply({ kind: "remove", id }, () => deleteNotificationAction(id));
            },
            clearAll: () => {
                if (items.length === 0) return;
                apply({ kind: "clear" }, () => clearNotificationsAction());
            },
            markManyRead: (ids) => {
                // Only the ones that would actually change: marking twenty rows
                // of which two are unread is two rows of work, and a write that
                // changes nothing still costs a round trip and a rollback path.
                // One paged in from before the feed is not known here, so it goes.
                const read = new Set(items.filter((row) => row.read).map((row) => row.id));
                const unreadIds = ids.filter((id) => !read.has(id));
                if (unreadIds.length === 0) return;
                apply({ kind: "readMany", ids: unreadIds }, () =>
                    markNotificationsReadAction({ ids: unreadIds })
                );
            },
            holdRead: (ids) => {
                const held = items
                    .filter((row) => !row.read && ids.includes(row.id))
                    .map((row) => row.id);
                if (held.length === 0) return NO_HOLD;
                setItems((rows) => applyFeedMutation(rows, { kind: "readMany", ids: held }));
                inFlight.current += 1;
                let open = true;
                const close = () => {
                    open = false;
                    clearTimeout(expiry);
                    inFlight.current -= 1;
                };
                // Never answered - the screen that asked went away mid-flight -
                // must not hold the bell's stream back for good.
                const expiry = setTimeout(() => {
                    if (open) close();
                }, HOLD_MS);
                return {
                    // Written by the other screen's own action, so there is
                    // nothing to send: the other tabs are told, and frames flow
                    // again with the server already agreeing.
                    settle: () => {
                        if (!open) return;
                        close();
                        peers.current?.post({
                            kind: "begin",
                            mutation: { kind: "readMany", ids: held }
                        });
                        peers.current?.post({ kind: "end" });
                    },
                    abandon: () => {
                        if (!open) return;
                        close();
                        setItems((rows) =>
                            rows.map((row) =>
                                held.includes(row.id) ? { ...row, read: false } : row
                            )
                        );
                    }
                };
            },
            removeMany: (ids) => {
                if (ids.length === 0) return;
                const gone = [...ids];
                apply({ kind: "removeMany", ids: gone }, () => deleteNotificationsAction({ ids: gone }));
            }
        };
    }, [items, apply]);

    return <FeedContext.Provider value={value}>{children}</FeedContext.Provider>;
}
