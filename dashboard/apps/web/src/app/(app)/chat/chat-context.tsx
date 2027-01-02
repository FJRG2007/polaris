"use client";

/**
 * Who is reading, and the conversation list they are reading it with.
 *
 * The list is held here rather than fetched twice because two screens need it
 * for different reasons: the rail draws it, and the open conversation reads its
 * own name, topic and unread mark out of it. Fetching it in both would mean two
 * requests per navigation and two answers that disagree for a moment.
 *
 * `refresh` is what a screen calls after a write that changes the shape of the
 * list - a channel made, somebody added, a conversation left. Messages and the
 * notices of a DM or group arriving do not go through it: those move
 * `lastMessageAt` (and a message the unread count), which the live frame
 * already brings.
 */

import type { ChatLists } from "@/lib/chat/chat-lists";
import { readSnapshot, writeSnapshot } from "@/lib/snapshot-cache";
import { chatStore } from "@/lib/chat/offline/chat-cache";
import { configureSealedChat, prepareSealedDevice, setConversationKept } from "@/lib/chat/e2ee/sealed-chat";
import { useOutboxFlusher } from "./outbox";
import * as core from "@polaris/core";
import { anySignal, timeoutSignal } from "@polaris/core/abort-signals";
import type { ChatCategoryView, ChatChannelView, ChatSpaceView } from "@/lib/chat/chat-service";
import {
    createContext,
    useCallback,
    useContext,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
    useSyncExternalStore,
    type ReactNode
} from "react";
import { useRouter } from "next/navigation";
import { pollWhileVisible, useToast } from "@polaris/ui";
import { runAction } from "@/lib/run-action";
import { ConversationList, withWaiting } from "@/lib/chat/conversation-list";
import { useChatUnread } from "@/components/chat-unread";
import * as polls from "./chat-reads";
import * as readMarks from "@/lib/chat/read-marks";
import { keptList, keptSet } from "./kept-identity";

/** Where an administrator changes the chat's limits for everybody. */
export const CHAT_SETTINGS_HREF = "/admin/apps/chat/settings";

/**
 * What this account may do in the chat beyond reading and writing in it.
 *
 * Four grants that used to come with the app itself. The screen reads them to
 * decide what to draw: a button somebody is not allowed to press is worse than
 * no button, because they press it and are told no by a dialog they opened for
 * nothing. None of this is the enforcement - every one is checked again where it
 * happens - and it is deliberately not treated as if it were.
 */
export interface ChatAllowances {
    /** Start servers. */
    readonly spaces: boolean;
    /** Start a conversation with more than one other person. */
    readonly groups: boolean;
    /** Put files and voice messages in one. */
    readonly attach: boolean;
    /** Be in a call. */
    readonly call: boolean;
    /** Change the chat's own settings for everybody (an administrator): the
     *  size limit a refused file names is offered as a link. */
    readonly settings?: boolean;
    /** Create a meeting anybody holding the link can join. Held by nobody until
     *  an operator grants it - it is the one thing in Chat that reaches outside
     *  Polaris. */
    readonly meetings: boolean;
}

interface ChatContextValue {
    readonly viewerId: string;
    readonly viewerName: string;
    readonly may: ChatAllowances;
    /** The organization shelf this browser is on, or null on the personal one.
     *  What a new space is filed under. */
    readonly orgId: string | null;
    readonly orgName: string | null;
    readonly channels: readonly ChatChannelView[];
    readonly spaces: readonly ChatSpaceView[];
    readonly categories: readonly ChatCategoryView[];
    /**
     * Everybody this reader has blocked, by id.
     *
     * Held here because the roster menu asks about one person at a time and the
     * answer is one small list for the whole app - a lookup per name would be a
     * request every time somebody right-clicks. Never anybody who has blocked
     * this reader: that is not theirs to know, and nothing on the client is ever
     * told it.
     */
    readonly blocked: ReadonlySet<string>;
    /** Everybody this reader is friends with, by id - for the same reason as
     *  `blocked`: a person's menu asks about one person at a time. */
    readonly friends: ReadonlySet<string>;
    /** The space the rail is standing in, or null for direct messages. Held here
     *  rather than in the rail because two components read it: the column of
     *  spaces and the list beside it. */
    readonly activeSpaceId: string | null;
    readonly setActiveSpaceId: (spaceId: string | null) => void;
    /** False until the first answer arrives, so a rail can tell "nothing yet"
     *  from "nothing at all" and skeleton the first rather than empty-state it. */
    readonly loaded: boolean;
    /** The lists on screen are the copy this tab kept, so the rail can draw them
     *  while `loaded` is still false. Only a drawing decision: anything that
     *  decides what the reader may do or see waits for `loaded`. */
    readonly kept: boolean;
    /** The first read has failed and is still being tried. */
    readonly loadFailed: boolean;
    /** Everything above asked for again: the conversations, the spaces, their
     *  headings and who is blocked. What a screen calls after a write that
     *  changes the shape of the list. */
    readonly refresh: () => void;
    /**
     * The conversations alone, asked for again a moment from now.
     *
     * What a message arriving or a conversation being caught up on needs: the
     * order and the unread marks moved, and nothing else did. Calls that land
     * inside the same moment are answered by one request - a busy room is a
     * frame every few hundred milliseconds, and a request per frame is a queue
     * the reader's own sends wait behind.
     */
    readonly refreshChannels: () => void;
    /**
     * A change to this reader's conversations, drawn at once.
     *
     * Every action on a row - pin, mute, mark read, lock, hide - goes through
     * this: the patches show before the server is asked, stay drawn until an
     * answer asked for after the write lands (so the old value never flickers
     * back in between), and come off again on a refusal, which is toasted.
     * Resolves to the refusal, or null when the server took it.
     */
    readonly change: (
        patches: Readonly<Record<string, Partial<ChatChannelView>>>,
        call: () => Promise<{ error?: string } | void>,
        /** False when the caller shows the refusal itself - a dialog that
         *  asked for a code says it was wrong in place. */
        options?: { readonly toast?: boolean }
    ) => Promise<string | null>;
    /** What the instance allows in a conversation of a given shape. The
     *  defaults until the answer arrives, so the composer is never briefly
     *  stricter than the server. */
    readonly rulesFor: (channel: { spaceId: string | null; kind: string }) => core.ChatRules;
    /** Whether an administrator allows new threads in direct messages and
     *  groups. Off until the answer arrives, as the server's default is. */
    readonly directThreads: boolean;
    /**
     * Why a call cannot be started, or null when one can.
     *
     * Null until the first answer arrives, so nothing flashes as broken while
     * the app opens. The server refuses a call for the same reason either way;
     * this is what stops somebody pressing a button that was never going to
     * work, and what tells them why.
     */
    readonly callsOff: string | null;
    /**
     * Why somebody outside the house could not be reached by a call, or null
     * when they could (or before the first answer). Calls still start: this is
     * a note, not a refusal.
     */
    readonly callsOutside: "cgnat" | "backup" | null;
}

const ChatContext = createContext<ChatContextValue | null>(null);

/** How often to ask again while calls are not working. Only while: a working
 *  instance asks once and stops, and a restarting one gets its buttons back
 *  within a few seconds of the media server coming up. */
const CALLS_RECHECK_MS = 8000;

/** How often to ask whether outsiders can reach a call. The line changes on the
 *  scale of minutes (a relay coming up, a backup flip), never per second. */
const CALLS_OUTSIDE_RECHECK_MS = 60_000;

const LISTS_TIMEOUT_MS = 20_000;
const LISTS_RETRY_CEILING_MS = 30_000;
const KEPT_LISTS_MAX_AGE_MS = 24 * 3_600_000;

interface KeptLists {
    readonly channels: readonly ChatChannelView[];
    readonly spaces: readonly ChatSpaceView[];
    readonly categories: readonly ChatCategoryView[];
}

const keptListsKey = (viewerId: string): string => `chat.lists.${viewerId}`;

/**
 * One read of the lists, or null when the session may not read them, which
 * asking again cannot change. Anything else but a whole answer throws, to be
 * tried again.
 */
async function fetchChatLists(signal: AbortSignal): Promise<ChatLists | null> {
    const response = await fetch("/api/chat/lists", {
        signal: anySignal([signal, timeoutSignal(LISTS_TIMEOUT_MS)])
    });
    if (response.status === 401 || response.status === 403) return null;
    if (!response.ok) throw new Error(`chat lists answered ${response.status}`);
    const lists = (await response.json()) as ChatLists;
    // Without the conversations there is no rail to draw, however far the rest got.
    if (!lists.channels) throw new Error("chat lists came back without conversations");
    return lists;
}

/** Sooner at first, then every LISTS_RETRY_CEILING_MS for as long as the tab is open. */
function waitToRetry(failures: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
        const timer = setTimeout(resolve, Math.min(2000 * 2 ** failures, LISTS_RETRY_CEILING_MS));
        const stop = () => {
            clearTimeout(timer);
            resolve();
        };
        signal.addEventListener("abort", stop, { once: true });
    });
}

/** How long a burst of arrivals is gathered before the conversations are asked
 *  for again. Short enough that a new message moves the list while somebody is
 *  still looking at where it landed; long enough that a room talking quickly is
 *  one request rather than one per message. */
export const CHANNELS_SETTLE_MS = 300;

/** How long a tab has to have been hidden before coming back reads the lists
 *  again. Long enough that switching windows costs nothing, short enough that
 *  a phone whose screen went off always catches up. */
export const RESYNC_AFTER_HIDDEN_MS = 5000;

export function ChatProvider({
    viewerId,
    viewerName,
    orgId,
    orgName,
    may,
    sealed = false,
    sealedHeld = false,
    children
}: {
    viewerId: string;
    viewerName: string;
    orgId: string | null;
    orgName: string | null;
    may: ChatAllowances;
    /** Sealed chat is on (docs/chat-e2ee-mls.md); off, every send and read is the plain one. */
    sealed?: boolean;
    /** Held by the kill switch ("The kill switch"): sealed conversations keep sealing, no other one starts. */
    sealedHeld?: boolean;
    children: ReactNode;
}) {
    const router = useRouter();
    // The rows live in `list`, which knows which answer is newest and which of
    // this reader's writes are still pending; the state is only what it draws.
    const list = useRef<ConversationList | null>(null);
    list.current ??= new ConversationList();
    const [channels, setChannels] = useState<readonly ChatChannelView[]>([]);
    const redraw = useCallback(() => setChannels(list.current!.rows), []);
    /** An answer to the read holding `ticket`, drawn unless a newer one already is. */
    const receiveChannels = useCallback(
        (rows: readonly ChatChannelView[], ticket: number): boolean => {
            if (!list.current!.receive(rows, ticket)) return false;
            redraw();
            return true;
        },
        [redraw]
    );
    const toast = useToast();
    const [loaded, setLoaded] = useState(false);
    const [kept, setKept] = useState(false);
    const [loadFailed, setLoadFailed] = useState(false);
    const [rules, setRules] = useState<Record<core.ChatRuleScope, core.ChatRules> | null>(null);
    const [directThreads, setDirectThreads] = useState(false);
    const [spaces, setSpaces] = useState<readonly ChatSpaceView[]>([]);
    const [categories, setCategories] = useState<readonly ChatCategoryView[]>([]);
    const [blocked, setBlocked] = useState<ReadonlySet<string>>(() => new Set());
    const [friends, setFriends] = useState<ReadonlySet<string>>(() => new Set());
    const [activeSpaceId, setActiveSpaceId] = useState<string | null>(null);

    const keptLists = useRef<KeptLists | null>(null);
    // What the badge knows per conversation, read by the first paint below -
    // see `withWaiting`. A ref: the seed is drawn once, and the server's answer
    // replaces it however the badge moves meanwhile.
    const badge = useChatUnread();
    const badgeWaiting = useRef(badge.waiting);
    badgeWaiting.current = badge.waiting;
    // Before the outbox flusher's effect, which may send at once.
    useEffect(() => {
        configureSealedChat(sealed ? viewerId : null, { held: sealedHeld });
        // Keys are made the first time chat opens on this device, with nothing to press (BUG-0102).
        if (sealed) prepareSealedDevice();
        return () => configureSealedChat(null);
    }, [sealed, sealedHeld, viewerId]);
    // A conversation behind the chat lock keeps no opened message on this device.
    useEffect(() => {
        for (const channel of channels) setConversationKept(channel.id, !channel.locked);
    }, [channels, sealed]);
    useOutboxFlusher(viewerId);
    /** The server has answered, so a late read of the device's copy is moot. */
    const answered = useRef(false);
    const keepLists = useCallback(
        (lists: KeptLists) => {
            keptLists.current = lists;
            answered.current = true;
            writeSnapshot(keptListsKey(viewerId), lists);
            void chatStore.write("lists", "lists", lists);
        },
        [viewerId]
    );

    const attempt = useRef<AbortController | null>(null);
    const backoff = useRef<AbortController | null>(null);
    const askAgain = useRef(false);
    const refresh = useCallback(() => {
        // One request for all of them. The spaces and their headings move far
        // less often than the channels, but they move for the same reasons - one
        // made, one left - and blocking somebody changes what the roster offers
        // and what the list draws, so all of them ride this one signal rather
        // than needing their own.
        //
        // A plain request rather than a server action, timed out and tried again:
        // the router's action queue has no timeout, so one action that never
        // settled kept this list a skeleton until the page was reloaded.
        //
        // A read already running is left to finish and followed by one more:
        // these calls arrive once per stream frame, and canceling it for each
        // would let a busy moment stop every read from ever landing.
        if (attempt.current) {
            askAgain.current = true;
            backoff.current?.abort();
            return;
        }
        const current = new AbortController();
        attempt.current = current;
        const apply = (result: ChatLists, ticket: number) => {
            // A part that could not be read comes back null and leaves the
            // previous one on screen, which is more use than an empty rail
            // and a red line.
            const fresh = result.channels ? receiveChannels(result.channels, ticket) : false;
            // Kept when unchanged, so a read that found nothing new redraws
            // nothing - see `kept-identity`.
            const { spaces, categories, blocked, friends } = result;
            if (spaces) setSpaces((current) => keptList(current, spaces));
            if (categories) setCategories((current) => keptList(current, categories));
            if (blocked) setBlocked((current) => keptSet(current, blocked));
            if (friends) setFriends((current) => keptSet(current, friends));
            if (fresh && result.spaces && result.categories) {
                keepLists({
                    channels: list.current!.server,
                    spaces: result.spaces,
                    categories: result.categories
                });
            }
            setLoaded(true);
            setLoadFailed(false);
        };
        void (async () => {
            let failures = 0;
            while (!current.signal.aborted) {
                askAgain.current = false;
                try {
                    // Taken as the read is sent, so an answer is ranked by when
                    // it was asked for and a slow one never undoes a newer one.
                    const ticket = list.current!.ask();
                    const lists = await fetchChatLists(current.signal);
                    if (current.signal.aborted) return;
                    if (!lists) {
                        // The server's own gates decide where this session goes.
                        setLoadFailed(true);
                        router.refresh();
                        break;
                    }
                    apply(lists, ticket);
                    failures = 0;
                    if (!askAgain.current) break;
                } catch {
                    if (current.signal.aborted) return;
                    setLoadFailed(true);
                    if (!askAgain.current) {
                        backoff.current = new AbortController();
                        await waitToRetry(
                            failures,
                            anySignal([current.signal, backoff.current.signal])
                        );
                    }
                    failures += 1;
                }
            }
            if (attempt.current === current) attempt.current = null;
        })();
    }, [keepLists, receiveChannels, router]);

    const channelsTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    /** A read of the conversations is on the wire. */
    const channelsAsking = useRef(false);
    /** Asked for while a read was on the wire or the tab was hidden: one more
     *  read is owed, and only one, however many frames asked. */
    const channelsOwed = useRef(false);
    /** Lets go of the read on the wire when the screen goes away. */
    const channelsRead = useRef<AbortController | null>(null);
    const refreshChannels = useCallback(() => {
        // Nobody can see the rail of a hidden tab, and every message, read and
        // delivery frame asking for it from every open tab was most of the
        // server actions a chat tab sent. Owed instead, and paid once on return.
        if (document.visibilityState === "hidden" || channelsAsking.current) {
            channelsOwed.current = true;
            return;
        }
        if (channelsTimer.current) return;
        channelsTimer.current = setTimeout(() => {
            channelsTimer.current = null;
            channelsOwed.current = false;
            channelsAsking.current = true;
            const ticket = list.current!.ask();
            // A request rather than a server action: these come after nearly
            // every stream frame, and the router runs a tab's actions one at a
            // time, so a press - opening another conversation - waited behind
            // whichever one was out. Timed out, so one that never answers
            // cannot hold the next read back for good.
            const current = new AbortController();
            channelsRead.current = current;
            void polls
                .channelList(
                    anySignal([current.signal, timeoutSignal(LISTS_TIMEOUT_MS)])
                )
                .then((result) => {
                    if (current.signal.aborted) return;
                    if (!receiveChannels(result.channels, ticket)) return;
                    if (keptLists.current) {
                        keepLists({ ...keptLists.current, channels: list.current!.server });
                    }
                })
                .catch(() => {
                    // The previous list stays, as it does for a full refresh.
                })
                .finally(() => {
                    if (channelsRead.current === current) channelsRead.current = null;
                    if (current.signal.aborted) return;
                    channelsAsking.current = false;
                    // What arrived while this read was running may not be in
                    // its answer: one more read for all of it.
                    if (channelsOwed.current && document.visibilityState !== "hidden") {
                        refreshChannelsAgain.current();
                    }
                });
        }, CHANNELS_SETTLE_MS);
    }, [keepLists, receiveChannels]);
    const refreshChannelsAgain = useRef(refreshChannels);
    refreshChannelsAgain.current = refreshChannels;

    const change = useCallback(
        async (
            patches: Readonly<Record<string, Partial<ChatChannelView>>>,
            call: () => Promise<{ error?: string } | void>,
            options?: { readonly toast?: boolean }
        ): Promise<string | null> => {
            const conversations = list.current!;
            const write = conversations.begin(new Map(Object.entries(patches)));
            redraw();
            let failure = "";
            const result = await runAction(call, (message) => {
                failure = message;
            });
            const refused = result === null ? failure : (result?.error ?? "");
            if (refused) {
                conversations.undo(write);
                redraw();
                if (options?.toast !== false) toast.show({ title: refused });
                return refused;
            }
            conversations.settle(write);
            refresh();
            return null;
        },
        [redraw, refresh, toast]
    );

    useEffect(
        () => () => {
            if (channelsTimer.current) clearTimeout(channelsTimer.current);
            channelsTimer.current = null;
        },
        []
    );

    // Before the paint, so a reload never flashes the skeleton over a rail it has.
    useLayoutEffect(() => {
        const lists =
            readSnapshot<KeptLists>(keptListsKey(viewerId), KEPT_LISTS_MAX_AGE_MS)?.value ?? null;
        keptLists.current = lists;
        chatStore.setOwner(viewerId);
        const draw = (kept: KeptLists) => {
            list.current!.seed(withWaiting(kept.channels, badgeWaiting.current));
            redraw();
            setSpaces(kept.spaces);
            setCategories(kept.categories);
            setKept(true);
        };
        if (lists) return draw(lists);
        // A new tab, a browser that was closed, an app started with no network:
        // the copy this device kept, until the server answers.
        let cancelled = false;
        void chatStore.read<KeptLists>("lists", "lists").then((stored) => {
            if (cancelled || !stored || answered.current) return;
            keptLists.current = stored;
            draw(stored);
        });
        return () => {
            cancelled = true;
        };
    }, [viewerId, redraw]);
    useEffect(() => {
        refresh();
        return () => {
            attempt.current?.abort();
            attempt.current = null;
        };
    }, [refresh]);
    useEffect(
        () => () => {
            if (channelsTimer.current) clearTimeout(channelsTimer.current);
            channelsTimer.current = null;
            channelsRead.current?.abort();
            channelsRead.current = null;
            channelsAsking.current = false;
            channelsOwed.current = false;
        },
        []
    );

    // Back from the background: everything is read again. A phone puts a tab
    // to sleep and drops its stream, and whatever was said meanwhile reached
    // nobody here - the list stayed in the order it had when the screen went
    // off, beside rows that the next message did move, until a reload. A short
    // look away is not a gap worth a request; the stream had it.
    useEffect(() => {
        let hiddenAt = document.visibilityState === "hidden" ? Date.now() : null;
        const onVisibility = (): void => {
            if (document.visibilityState === "hidden") {
                hiddenAt ??= Date.now();
                return;
            }
            const away = hiddenAt === null ? 0 : Date.now() - hiddenAt;
            hiddenAt = null;
            if (away >= RESYNC_AFTER_HIDDEN_MS) {
                // The full read carries the conversations too.
                channelsOwed.current = false;
                refresh();
            } else if (channelsOwed.current) refreshChannelsAgain.current();
        };
        // Restored from the back-forward cache, or the network came back: the
        // stream was gone for however long that was.
        const onPageShow = (event: PageTransitionEvent): void => {
            if (event.persisted) refresh();
        };
        document.addEventListener("visibilitychange", onVisibility);
        window.addEventListener("pageshow", onPageShow);
        window.addEventListener("online", refresh);
        return () => {
            document.removeEventListener("visibilitychange", onVisibility);
            window.removeEventListener("pageshow", onPageShow);
            window.removeEventListener("online", refresh);
        };
    }, [refresh]);

    // Once, when the app opens. The rules are an instance setting: they do not
    // change while somebody is typing, and re-reading them per conversation
    // would be three rows fetched on every navigation.
    useEffect(() => {
        void polls
            .chatRules()
            .then((result) => {
                setRules(result.rules);
                setDirectThreads(result.directThreads === true);
            })
            .catch(() => {
                // Left null, which reads as the defaults. The server enforces
                // the real ones either way; this only decides what the composer
                // warns about.
            });
    }, []);

    /**
     * Whether calls work at all, asked once and then only while they do not.
     *
     * The media server starts with the stack and takes a moment to come up, so
     * "not yet" is a state a browser can sit in for the first minute after a
     * restart. Re-asking only in that state is what lets the buttons come back
     * on their own, without every open tab knocking on it forever afterwards.
     */
    const [callsOff, setCallsOff] = useState<string | null>(null);
    // Whether, not why. The effect below turns on this rather than on the
    // sentence, so a reworded answer does not restart the timer.
    const callsAreOff = callsOff !== null;

    useEffect(() => {
        if (!may.call) return;
        let stopped = false;
        const ask = (): void => {
            void polls
                .callsUnavailable()
                .then((reason) => {
                    if (!stopped) setCallsOff(reason);
                })
                .catch(() => {
                    // Left as it was. A question that could not be asked is not
                    // an answer, and reading it as "calls are off" would take
                    // the buttons away over one failed request.
                });
        };
        ask();
        if (!callsAreOff) {
            return () => {
                stopped = true;
            };
        }
        const stopPolling = pollWhileVisible(ask, CALLS_RECHECK_MS);
        return () => {
            stopped = true;
            stopPolling();
        };
    }, [may.call, callsAreOff]);

    const [callsOutside, setCallsOutside] = useState<"cgnat" | "backup" | null>(null);

    useEffect(() => {
        if (!may.call) return;
        let stopped = false;
        const ask = (): void => {
            void polls
                .callsOutside()
                .then((reason) => {
                    if (!stopped) setCallsOutside(reason);
                })
                .catch(() => {
                    // Left as it was: a failed question is not an answer.
                });
        };
        ask();
        const stopPolling = pollWhileVisible(ask, CALLS_OUTSIDE_RECHECK_MS);
        return () => {
            stopped = true;
            stopPolling();
        };
    }, [may.call]);

    const rulesFor = useCallback(
        (channel: { spaceId: string | null; kind: string }) =>
            rules?.[core.chatRuleScopeOf(channel)] ?? core.DEFAULT_CHAT_RULES,
        [rules]
    );

    /**
     * The conversations as this tab should draw them: a count for one being read
     * here, or one the server has not caught up on reading yet, is zero now
     * rather than once the read has gone round. See `lib/chat/read-marks`.
     */
    const readVersion = useSyncExternalStore(
        readMarks.subscribeReadMarks,
        readMarks.readMarksVersion,
        readMarks.readMarksVersion
    );
    const shown = useMemo(() => {
        void readVersion;
        let moved = false;
        const settled = channels.map((channel) => {
            const unread = readMarks.settledUnread(
                channel.id,
                channel.unread,
                channel.lastMessageAt
            );
            if (unread === channel.unread) return channel;
            moved = true;
            return { ...channel, unread };
        });
        return moved ? settled : channels;
    }, [channels, readVersion]);

    const value = useMemo(
        () => ({
            viewerId,
            viewerName,
            may,
            orgId,
            orgName,
            channels: shown,
            spaces,
            categories,
            blocked,
            friends,
            activeSpaceId,
            setActiveSpaceId,
            loaded,
            kept,
            loadFailed,
            refresh,
            refreshChannels,
            change,
            rulesFor,
            directThreads,
            callsOff,
            callsOutside
        }),
        [
            viewerId,
            viewerName,
            may,
            orgId,
            orgName,
            shown,
            spaces,
            categories,
            blocked,
            friends,
            activeSpaceId,
            loaded,
            kept,
            loadFailed,
            refresh,
            refreshChannels,
            change,
            rulesFor,
            directThreads,
            callsOff,
            callsOutside
        ]
    );

    return <ChatContext.Provider value={value}>{children}</ChatContext.Provider>;
}

export function useChat(): ChatContextValue {
    const value = useContext(ChatContext);
    if (!value) throw new Error("useChat is only available inside the Chat app");
    return value;
}
