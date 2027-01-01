"use client";

/**
 * The conversation list, for whichever space the rail is standing in.
 *
 * One space deep at a time rather than every space at once. A rail that listed
 * six spaces with their channels expanded under each was a rail nobody could see
 * the bottom of, and the thing people actually do is work in one place for an
 * hour at a time.
 *
 * Inside a space the channels sit under their headings in the order they were
 * made, so the list does not rearrange itself while somebody is reading it - a
 * rail that reorders on every message is a rail you cannot learn. Direct
 * messages are the exception and are ordered by what happened last, because
 * there is no other order a list of people has.
 *
 * A conversation with something unread is bold and carries a count. That is the
 * whole treatment: no color, no dot as well as a number, and nothing that moves.
 *
 * A voice room lists who is in it. A count would not answer the question anybody
 * is asking, which is not "how many" but "is anyone I want to talk to in there".
 */

import { categoryDepartures, channelDepartures } from "./chat-departures";
import { IntentLink } from "@/components/intent-link";
import { OpeningContext, useOpening, useRowIntent } from "./rail-intent";
import { TypingWatch, useTypingIn, type ListTypist } from "./typing-everywhere";
import * as actions from "./actions";
import * as readMarks from "@/lib/chat/read-marks";
import { useChat } from "./chat-context";
import { Elsewhere } from "./elsewhere";
import { usePresence } from "@/components/presence-store";
import { ActivityMark, presenceActivity, presenceLine } from "@/components/activity-card";
import { useDisplayFormat } from "@/components/display-format";
import { rememberChannel } from "./recents";
import { Avatar } from "@/components/avatar";
import { RelativeTime } from "@/components/relative-time";
import { channelLink, copyText } from "./links";
import { openSearch } from "@/lib/search/open-search";
import { useAppUrl } from "@/components/app-url";
import { ChatAvatar } from "@/components/chat-avatar";
import { PickFace } from "@/components/pick-face";
import { isTouch } from "@/app/(app)/mail/use-long-press";
import { DirectSelectionBar, useDirectSelection, type PickRow } from "./direct-selection";
import { conversationFace } from "./conversation-face";
import { NewDirectDialog } from "./new-direct-dialog";
import * as core from "@polaris/core";
import { LiveBadge, VoiceStateIcons } from "./call-roster";
import { SeatMenu } from "./call-moderation-menu";
import { useVoiceRooms, VOICE_POLL_MS } from "./voice-rooms";
import { NewChannelDialog } from "./new-channel-dialog";
import { PersonName, PersonRow } from "@/components/person-name";
import { useParams, usePathname, useRouter } from "next/navigation";
import { spaceEmojiHref } from "./space-emoji";
import type { VoicePresence } from "@/lib/chat/meetings";
import { NotifyOptions } from "./notify-menu";
import { GameLinkMark } from "./game-link-badge";
import { blockPersonAction, unblockPersonAction } from "@/app/(app)/account/privacy/actions";
import { MuteOptions, type MenuParts } from "./mute-menu";
import { previewText } from "./phone-chat";
import { useOpenedLast } from "./opened-sealed";
import { ConversationPeek } from "./conversation-peek";
import { TOUCH_TARGET, usePhone } from "@/components/use-phone";
import { LeaveDialog } from "./leave-dialog";
import { runAction } from "@/lib/run-action";
import * as conversationList from "@/lib/chat/conversation-list";
import { NicknameDialog } from "./nickname-dialog";
import { useRemoveFriend } from "./remove-friend";
import { DuplicateChannelDialog } from "./duplicate-channel-dialog";
import { InviteDialog } from "./invite-dialog";
import { useLocale, useTranslations } from "@/components/i18n/i18n-provider";
import { autoDetailed, drawsDetailed, listTime, useChatListView, type ChatListView } from "./list-view";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChatChannelView, ChatSpaceView } from "@/lib/chat/chat-service";
import { reordered, useRailDrag, type Dragging, type DropTarget } from "./use-rail-drag";
import * as move from "./channel-move";
import { joinMenuGroups } from "./menu-groups";
import { onShelf, type LockShelf } from "./lock-shelf";
import { listenForReveal } from "./lock-reveal";
import * as lockActions from "./lock-actions";
import { LockCodeDialog, LockShelfEntries, useChatLock } from "./lock-dialogs";
import {
    Ban,
    BellOff,
    Eye,
    EyeOff,
    LockOpen,
    LayoutList,
    CheckCheck,
    ArrowDownToLine,
    ArrowUpToLine,
    Check,
    CheckSquare,
    ChevronDown,
    ChevronsDownUp,
    ChevronsUpDown,
    Copy,
    Fingerprint,
    FolderInput,
    FolderPlus,
    FolderTree,
    Hash,
    Link2,
    Lock,
    LogOut,
    Mail,
    Megaphone,
    MessagesSquare,
    MessageSquarePlus,
    Music2,
    Pencil,
    Phone,
    Pin,
    PinOff,
    Plus,
    Search,
    Settings2,
    ShieldOff,
    Smile,
    Inbox,
    Images,
    Trash2,
    UserMinus,
    UserPlus,
    Video,
    Volume2,
    Presentation,
    X
} from "lucide-react";
import {
    Button,
    cn,
    ConfirmDeleteDialog,
    ContextMenu,
    ContextMenuContent,
    ContextMenuItem,
    ContextMenuSeparator,
    ContextMenuSub,
    ContextMenuSubContent,
    ContextMenuSubTrigger,
    ContextMenuTrigger,
    Dialog,
    DialogContent,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
    Input,
    isDirty,
    Skeleton,
    useToast,
    ShortcutHint,
    shortcutPressed
} from "@polaris/ui";
import { EditGroupDialog } from "./edit-group-dialog";

/** Where a held conversation row's menu opens on a phone - see its use. */
const PHONE_MENU_PLACEMENT = { side: "bottom", align: "center" } as const;

/** The width of that menu and its peek: the screen less a margin, capped. */
const PHONE_MENU_WIDTH = "w-[min(28rem,calc(100vw_-_2rem))]";

/** How the shared mute list draws itself inside a right-click menu. */
const CONTEXT_PARTS: MenuParts = {
    Item: ContextMenuItem,
    Sub: ContextMenuSub,
    SubTrigger: ContextMenuSubTrigger,
    SubContent: ContextMenuSubContent
};

/** How long a stored move is drawn ahead of a list that carries it. */
const PENDING_ORDER_SETTLE_MS = 5_000;

/** What an administrator's right-click on a channel asks the rail to open. */
type ChannelManage = "edit" | "duplicate" | "create" | "delete";

/** What a row's Move to menu needs: where the channel is, and where it can go. */
interface RowMove {
    readonly categories: readonly { readonly id: string; readonly name: string }[];
    readonly categoryId: string | null;
    /** Already first or last under its heading, so that option would do nothing. */
    readonly first: boolean;
    readonly last: boolean;
    readonly onMove: (to: move.ChannelMove) => void;
}

/**
 * Move to: another heading, or the top or bottom of this one.
 *
 * The drag, for somebody who would rather not drag - or cannot, on a long rail
 * where the heading is two screens away. Where the channel already is, the
 * option is drawn and switched off rather than left out, so the list reads the
 * same every time and says where it is now.
 */
function MoveToOptions({ move: place }: { move: RowMove }) {
    const t = useTranslations("chat");
    const headings: { id: string | null; name: string }[] = [
        { id: null, name: t("channelMenu.noCategory") },
        ...place.categories
    ];
    return (
        <ContextMenuSub>
            <ContextMenuSubTrigger>
                <FolderInput className="size-3.5" />
                {t("channelMenu.moveTo")}
            </ContextMenuSubTrigger>
            <ContextMenuSubContent>
                {place.categories.length > 0 && (
                    <ContextMenuSub>
                        <ContextMenuSubTrigger>
                            <FolderTree className="size-3.5" />
                            {t("channelMenu.moveCategory")}
                        </ContextMenuSubTrigger>
                        {/* Capped well short of the window, so a space with forty
                        headings scrolls inside the list instead of filling the
                        screen with it. */}
                        <ContextMenuSubContent className="max-h-[min(20rem,var(--radix-context-menu-content-available-height))]">
                            {headings.map((heading) => {
                                const here = heading.id === place.categoryId;
                                return (
                                    <ContextMenuItem
                                        key={heading.id ?? ""}
                                        disabled={here}
                                        onSelect={() =>
                                            place.onMove({ to: "category", categoryId: heading.id })
                                        }
                                    >
                                        {here ? (
                                            <Check className="size-3.5" />
                                        ) : (
                                            <span
                                                aria-hidden="true"
                                                className="size-3.5 shrink-0"
                                            />
                                        )}
                                        <span className="min-w-0 truncate" title={heading.name}>
                                            {heading.name}
                                        </span>
                                    </ContextMenuItem>
                                );
                            })}
                        </ContextMenuSubContent>
                    </ContextMenuSub>
                )}
                <ContextMenuItem
                    disabled={place.first}
                    onSelect={() => place.onMove({ to: "first" })}
                >
                    <ArrowUpToLine className="size-3.5" />
                    {t("channelMenu.moveFirst")}
                </ContextMenuItem>
                <ContextMenuItem
                    disabled={place.last}
                    onSelect={() => place.onMove({ to: "last" })}
                >
                    <ArrowDownToLine className="size-3.5" />
                    {t("channelMenu.moveLast")}
                </ContextMenuItem>
            </ContextMenuSubContent>
        </ContextMenuSub>
    );
}

/** `onListView` hears the view picked from the list's menu, so the pane can fit it. */
export function ChatSidebar({ onListView }: { onListView?: (view: ChatListView) => void }) {
    // The lock provider sits in the shell, around this list and the conversation.
    return <ChatSidebarList onListView={onListView} />;
}

/**
 * What a row of the rail reads from the chat state, handed to it rather than
 * read by it. A row that read the chat state itself was drawn again on every
 * change to it, memoized or not - every row of the list on every frame, on a
 * phone where the list is hidden behind the open conversation (BUG-0239).
 */
interface RowChat {
    readonly viewerId: string;
    readonly blocked: ReadonlySet<string>;
    readonly friends: ReadonlySet<string>;
    readonly spaces: ReturnType<typeof useChat>["spaces"];
    readonly refresh: () => void;
    readonly change: ReturnType<typeof useChat>["change"];
}

function useRowChat(): RowChat {
    const { viewerId, blocked, friends, spaces, refresh, change } = useChat();
    return useMemo(
        () => ({ viewerId, blocked, friends, spaces, refresh, change }),
        [viewerId, blocked, friends, spaces, refresh, change]
    );
}

function ChatSidebarList({ onListView }: { onListView?: (view: ChatListView) => void }) {
    const {
        channels: everyChannel,
        spaces,
        categories: everyCategory,
        activeSpaceId,
        setActiveSpaceId,
        refresh,
        change,
        loaded,
        kept,
        loadFailed,
        viewerName
    } = useChat();
    const rowChat = useRowChat();
    const toast = useToast();
    // What is being deleted is left out at once. The channels of a heading that
    // is going are drawn without one, as the server leaves them.
    const goneChannels = channelDepartures.useLeaving();
    const goneCategories = categoryDepartures.useLeaving();
    const channels = useMemo(
        () =>
            everyChannel
                .filter((channel) => !goneChannels.has(channel.id))
                .map((channel) =>
                    channel.categoryId && goneCategories.has(channel.categoryId)
                        ? { ...channel, categoryId: null }
                        : channel
                ),
        [everyChannel, goneChannels, goneCategories]
    );
    const categories = useMemo(
        () => everyCategory.filter((category) => !goneCategories.has(category.id)),
        [everyCategory, goneCategories]
    );
    const params = useParams<{ channelId?: string; spaceId?: string }>();
    const open = params.channelId ?? null;
    // The row pressed is marked at once; the address follows when the router answers.
    const opening = useOpening(open);
    const spacePage = params.spaceId ?? null;
    const here = usePathname();
    // How many message requests wait, read once the rail is up and again on
    // returning from the requests page - the link says so before it is opened.
    // Keyed on being on that page, not on the address: every conversation
    // opened used to ask again, one server action per click.
    const [requests, setRequests] = useState(0);
    const onRequests = here.startsWith("/chat/requests");
    useEffect(() => {
        if (onRequests) return;
        actions.messageRequestCountAction().then(
            (result) => setRequests(result.count),
            () => setRequests(0)
        );
    }, [onRequests]);
    const meetings = here.startsWith("/chat/meetings");

    const [folded, setFolded] = useState<readonly string[]>([]);
    // Every chat, or one of the "Locked chats" / "Hidden chats" shelves.
    const [shelf, setShelf] = useState<LockShelf>("all");
    const { hideLocked } = useChatLock().state;
    // Chat search opened "Locked chats" with the code (the entry may be hidden).
    useEffect(() => listenForReveal(() => setShelf("locked")), []);
    const [listView, chooseListView] = useChatListView();
    // Whether "auto" draws the detailed rows, decided by the width the rows
    // actually have. Kept as the decision rather than the width, so it moves
    // with a margin (see `autoDetailed`) and a resize that changes nothing
    // renders nothing.
    const [wide, setWide] = useState(false);
    const watcher = useRef<ResizeObserver | null>(null);
    // A callback ref, so the list is watched from the moment it is drawn -
    // it comes and goes with its folded section - and once, rather than
    // subscribed afresh on every render.
    const directList = useCallback((node: HTMLDivElement | null) => {
        watcher.current?.disconnect();
        watcher.current = null;
        if (!node || typeof ResizeObserver === "undefined") return;
        const watch = new ResizeObserver(([entry]) => {
            const width = entry?.contentRect.width ?? 0;
            setWide((was) => autoDetailed(was, width));
        });
        watch.observe(node);
        watcher.current = watch;
    }, []);
    const detailed = listView === "auto" ? wide : drawsDetailed(listView, 0);
    const [newDirect, setNewDirect] = useState(false);
    const [newChannelIn, setNewChannelIn] = useState<{
        space: ChatSpaceView;
        categoryId: string | null;
    } | null>(null);
    const [newCategory, setNewCategory] = useState(false);
    const [categoryName, setCategoryName] = useState("");
    const [error, setError] = useState("");
    const [duplicating, setDuplicating] = useState<ChatChannelView | null>(null);
    const [deleting, setDeleting] = useState<ChatChannelView | null>(null);
    const [deleteError, setDeleteError] = useState("");
    const [renaming, setRenaming] = useState<{ id: string; name: string; was: string } | null>(
        null
    );
    // A move that has been asked for and is drawn already, ahead of the answer.
    // `stored` once the server has taken it: it is dropped when a list arrives
    // that carries it (or after a short wait, should another change mean none
    // ever does), and at once on a refusal.
    const [pendingOrder, setPendingOrder] = useState<{
        order: move.ChannelOrder;
        stored: boolean;
    } | null>(null);

    const space = useMemo(
        () => spaces.find((entry) => entry.id === activeSpaceId) ?? null,
        [spaces, activeSpaceId]
    );

    // Opening a conversation moves the rail to where it lives. Without this,
    // following a link to a channel would leave the column pointing somewhere
    // else and the list beside it showing a different space.
    useEffect(() => {
        if (!open) return;
        const channel = channels.find((entry) => entry.id === open);
        if (!channel) return;
        setActiveSpaceId(channel.spaceId);
        // And remembered, so choosing this space again on this browser comes back
        // here rather than to whatever is at the top of the list. Direct messages
        // are remembered the same way, under a key of their own.
        rememberChannel(channel.spaceId, channel.id);
    }, [open, channels, setActiveSpaceId]);

    // A space's own page - its emoji - moves the rail to that space too, so the
    // list beside it is the space whose page this is.
    useEffect(() => {
        if (spacePage) setActiveSpaceId(spacePage);
    }, [spacePage, setActiveSpaceId]);

    // Pinned first, then whatever happened most recently. Pinning is why the
    // list is not simply sorted by time: the point of it is a conversation that
    // stays where somebody put it even on a day nobody says anything in it.
    const directs = useMemo(
        () =>
            channels
                // On a shelf, every conversation of that kind wherever it lives.
                .filter(
                    (channel) =>
                        (shelf !== "all" || channel.spaceId === null) &&
                        onShelf(channel, shelf, hideLocked)
                )
                // By what each row shows - see `activityAt`.
                .sort(conversationList.byPinThenActivity),
        [channels, shelf, hideLocked]
    );
    const selection = useDirectSelection(directs);
    const selecting = selection.picked.length > 0;
    const pickedIds = new Set(selection.picked.map((channel) => channel.id));
    const hiddenCount = useMemo(
        () => channels.filter((channel) => channel.hidden).length,
        [channels]
    );
    const lockedCount = useMemo(
        () => channels.filter((channel) => channel.locked).length,
        [channels]
    );

    const inSpace = useMemo(() => {
        if (!activeSpaceId) return [];
        const listed = channels.filter(
            (channel) =>
                channel.spaceId === activeSpaceId &&
                !channel.archived &&
                onShelf(channel, "all", hideLocked)
        );
        return pendingOrder ? move.withChannelOrder(listed, pendingOrder.order) : listed;
    }, [channels, activeSpaceId, pendingOrder, hideLocked]);

    useEffect(() => {
        if (!pendingOrder?.stored || !activeSpaceId) return;
        const listed = channels.filter(
            (channel) =>
                channel.spaceId === activeSpaceId &&
                !channel.archived &&
                onShelf(channel, "all", hideLocked)
        );
        if (move.reflectsChannelOrder(listed, pendingOrder.order)) {
            setPendingOrder(null);
            return;
        }
        const order = pendingOrder.order;
        const timer = setTimeout(
            () => setPendingOrder((current) => (current?.order === order ? null : current)),
            PENDING_ORDER_SETTLE_MS
        );
        return () => clearTimeout(timer);
    }, [channels, activeSpaceId, pendingOrder, hideLocked]);

    const voiceIds = useMemo(
        () => inSpace.filter((channel) => channel.kind === "voice").map((channel) => channel.id),
        [inSpace]
    );

    // Somebody walking in, leaving or muting is announced on the stream; the
    // poll is for the count beside a room a missed frame would leave wrong.
    const { inRoom, read: readPresence } = useVoiceRooms(voiceIds, VOICE_POLL_MS);

    const manages = space !== null && space.access !== "member";
    const t = useTranslations("chat");
    const tc = useTranslations("common");
    const router = useRouter();

    const manage = useCallback(
        (channel: ChatChannelView, action: ChannelManage) => {
            // The channel's settings are a page of their own, Discord's way.
            if (action === "edit") router.push(`/chat/c/${channel.id}/settings`);
            else if (action === "duplicate") setDuplicating(channel);
            else if (action === "delete") {
                setDeleteError("");
                setDeleting(channel);
            } else if (space) setNewChannelIn({ space, categoryId: channel.categoryId });
        },
        [space, router]
    );

    /**
     * One heading's channels, stored in a new order.
     *
     * The one way the channel order is written, whether it came from a drop or
     * from the row's Move to menu. Drawn at once and put back if the server
     * refuses: the refusal is said in a toast, since the rail moving back on its
     * own would otherwise read as the move never having been made.
     */
    const commitChannelOrder = useCallback(
        (order: move.ChannelOrder) => {
            if (!space) return;
            setPendingOrder({ order, stored: false });
            const refused = (reason: string) => {
                setPendingOrder((current) => (current?.order === order ? null : current));
                setError(reason);
                toast.show({ title: t("channelMenu.moveFailed"), body: reason });
            };
            void actions
                .reorderChannelsAction({
                    spaceId: space.id,
                    categoryId: order.categoryId,
                    channelIds: [...order.channelIds]
                })
                .then(
                    (result) => {
                        if (result.error) return refused(result.error);
                        setError("");
                        setPendingOrder((current) =>
                            current?.order === order ? { order, stored: true } : current
                        );
                        refresh();
                    },
                    () => refused(t("errors.channelsNotReordered"))
                );
        },
        [refresh, space, t, toast]
    );

    /**
     * A drag ended.
     *
     * The rail rebuilds the list it just drew and sends the whole thing, so the
     * stored order is the order somebody was looking at.
     */
    const drag = useRailDrag({
        enabled: manages,
        onDrop: useCallback(
            (source: Dragging, target: DropTarget) => {
                if (!space) return;
                if (source.kind === "category") {
                    const ids = categories
                        .filter((entry) => entry.spaceId === space.id)
                        .map((entry) => entry.id);
                    void actions
                        .reorderCategoriesAction({
                            spaceId: space.id,
                            categoryIds: reordered(ids, source.id, target)
                        })
                        .then((result) => setError(result.error ?? ""))
                        .then(refresh);
                    return;
                }

                // Which heading it landed under: the one it was dropped past the
                // end of, or the one holding the row it was dropped on.
                const landedIn =
                    target.at === "end"
                        ? target.categoryId
                        : (inSpace.find((entry) => entry.id === target.id)?.categoryId ?? null);
                const ids = inSpace
                    .filter((entry) => entry.categoryId === landedIn)
                    .map((entry) => entry.id);
                commitChannelOrder({
                    categoryId: landedIn,
                    channelIds: reordered(ids, source.id, target)
                });
            },
            [categories, commitChannelOrder, inSpace, refresh, space]
        )
    });

    const deleteCategory = async (id: string) => {
        setError("");
        const refused = await categoryDepartures.leave(id, () => actions.deleteCategoryAction(id));
        if (refused === null) return refresh();
        setError(refused);
    };

    // The headings a channel can be moved under from its menu, in rail order.
    const spaceCategories = useMemo(
        () => (space ? categories.filter((entry) => entry.spaceId === space.id) : []),
        [categories, space]
    );
    const mover = useCallback(
        (channel: ChatChannelView): RowMove => ({
            categories: spaceCategories,
            categoryId: channel.categoryId,
            ...move.channelPlace(inSpace, channel.id),
            onMove: (to) => {
                const order = move.channelMoveOrder(inSpace, channel.id, to);
                if (order) commitChannelOrder(order);
            }
        }),
        [commitChannelOrder, inSpace, spaceCategories]
    );

    return (
        <OpeningContext.Provider value={opening}>
        <div className="flex h-full min-h-0 flex-col">
            <TypingWatch />
            <div className="flex h-header shrink-0 items-center justify-between gap-2 border-b border-border px-3">
                <span className="min-w-0 truncate text-sm font-semibold" title={space?.name}>
                    {space?.name ?? t("sidebar.directMessages")}
                </span>
                <div className="flex shrink-0 items-center gap-0.5">
                    {space === null ? (
                        <button
                            type="button"
                            aria-label={t("sidebar.startADirectMessage")}
                            title={t("sidebar.startADirectMessage")}
                            onClick={() => setNewDirect(true)}
                            className="rounded p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                        >
                            <MessageSquarePlus className="size-4" />
                        </button>
                    ) : (
                        manages && (
                            <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                    <button
                                        type="button"
                                        aria-label={t("sidebar.addTo", { name: space.name })}
                                        title={t("sidebar.addAChannelOrA")}
                                        className="rounded p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                                    >
                                        <Plus className="size-4" />
                                    </button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align="end">
                                    <DropdownMenuItem
                                        onSelect={() =>
                                            setNewChannelIn({ space, categoryId: null })
                                        }
                                    >
                                        <Hash className="size-3.5" />
                                        {t("sidebar.newChannel")}
                                    </DropdownMenuItem>
                                    <DropdownMenuSeparator />
                                    <DropdownMenuItem
                                        onSelect={() => {
                                            setCategoryName("");
                                            setNewCategory(true);
                                        }}
                                    >
                                        <FolderPlus className="size-3.5" />
                                        {t("sidebar.newCategory")}
                                    </DropdownMenuItem>
                                    <DropdownMenuSeparator />
                                    <DropdownMenuItem
                                        onSelect={() => router.push(spaceEmojiHref(space.id))}
                                    >
                                        <Smile className="size-3.5" />
                                        {t("sidebar.emoji")}
                                    </DropdownMenuItem>
                                    <DropdownMenuItem
                                        onSelect={() =>
                                            router.push(`/chat/s/${space.id}/soundboard`)
                                        }
                                    >
                                        <Music2 className="size-3.5" />
                                        {t("sidebar.soundboard")}
                                    </DropdownMenuItem>
                                    <DropdownMenuItem
                                        onSelect={() =>
                                            router.push(`/chat/s/${space.id}/requests`)
                                        }
                                    >
                                        <UserPlus className="size-3.5" />
                                        {t("sidebar.joinRequests")}
                                    </DropdownMenuItem>
                                </DropdownMenuContent>
                            </DropdownMenu>
                        )
                    )}
                </div>
            </div>

            {/* The quick switcher, where a chat app keeps it: above the list,
                opening the same panel as Ctrl+K already narrowed to Chat -
                people, conversations, channels and messages. */}
            <div className="shrink-0 px-2 pt-2">
                <button
                    type="button"
                    onClick={() => openSearch("chat")}
                    aria-label={t("sidebar.findOrStartAConversation")}
                    aria-keyshortcuts="Control+K Meta+K"
                    className="flex h-8 w-full items-center gap-2 rounded-md border border-border bg-field px-2 text-start text-sm text-foreground-subtle transition-colors hover:border-border-strong hover:text-muted-foreground"
                >
                    <Search className="size-3.5 shrink-0" aria-hidden="true" />
                    <span className="min-w-0 flex-1 truncate">
                        {t("sidebar.findOrStartAConversation")}
                    </span>
                </button>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 py-2">
                {/* Starred messages are found from inside each conversation
                    (/chat/saved?c=), the conversation with yourself is a direct
                    message like any other, and a group invitation arrives as a
                    card in the inviter's direct message - so none of them holds
                    a fixed place here. */}
                {/* Conversations from people outside "who can message me":
                    drawn only while some wait, or while their page is open so
                    the place you are on stays marked. */}
                {requests > 0 || here === "/chat/requests" ? (
                    <IntentLink
                        href="/chat/requests"
                        className={cn(
                            "flex items-center gap-2 rounded-md px-2 py-1 text-sm transition-colors hover:bg-card-hover",
                            here === "/chat/requests"
                                ? "bg-card-hover text-foreground"
                                : "text-muted-foreground"
                        )}
                    >
                        <Inbox className="size-3.5 shrink-0" />
                        <span className="min-w-0 flex-1 truncate">
                            {t("messageRequests.title")}
                        </span>
                        {requests > 0 ? (
                            <span className="shrink-0 tabular-nums text-[0.6875rem] text-foreground-subtle">
                                {requests}
                            </span>
                        ) : null}
                    </IntentLink>
                ) : null}

                <LockShelfEntries
                    shelf={shelf}
                    onShelf={(next) => {
                        selection.clear();
                        setShelf(next);
                    }}
                    hiddenCount={hiddenCount}
                    lockedCount={lockedCount}
                />

                {/* In every rail for the same reason, and drawn for everybody:
                    creating a meeting takes a grant, being invited to one does
                    not, and somebody who has been invited needs the list far
                    more than the person who made it. */}
                <IntentLink
                    href="/chat/meetings"
                    className={cn(
                        // On a phone the meetings are the Calls tab.
                        "flex items-center gap-2 rounded-md px-2 py-1 text-sm transition-colors hover:bg-card-hover max-sm:hidden",
                        meetings ? "bg-card-hover text-foreground" : "text-muted-foreground"
                    )}
                >
                    <Video className="size-3.5 shrink-0" />
                    <span>{t("sidebar.meetings")}</span>
                </IntentLink>

                {/* This reader's own Chat settings, for everybody: what the
                    operator sets for the whole instance is under Polaris apps,
                    and nothing here reaches anybody else. */}
                <IntentLink
                    href="/chat/settings"
                    className={cn(
                        "mb-3 flex items-center gap-2 rounded-md px-2 py-1 text-sm transition-colors hover:bg-card-hover max-md:min-h-11",
                        here === "/chat/settings"
                            ? "bg-card-hover text-foreground"
                            : "text-muted-foreground"
                    )}
                >
                    <Settings2 className="size-3.5 shrink-0" />
                    <span className="min-w-0 flex-1 truncate">{t("sidebar.chatSettings")}</span>
                </IntentLink>

                {error && (
                    <p role="alert" className="px-1 pb-2 text-xs text-danger">
                        {error}
                    </p>
                )}

                {!loaded && loadFailed ? (
                    <div role="alert" className="flex flex-col items-start gap-1 px-2 py-1 text-xs">
                        <p className="text-foreground-subtle">{t("sidebar.listLoadFailed")}</p>
                        <Button variant="ghost" size="sm" onClick={refresh} className="max-md:h-11">
                            {t("sidebar.listRetry")}
                        </Button>
                    </div>
                ) : null}
                {!loaded && !kept ? (
                    loadFailed ? null : (
                        <SidebarSkeleton />
                    )
                ) : space === null || shelf !== "all" ? (
                    <Section
                        label={
                            shelf === "locked"
                                ? t("lock.lockedChats")
                                : shelf === "hidden"
                                  ? t("lock.hiddenChats")
                                  : t("sidebar.directMessages")
                        }
                        folded={folded.includes("dm")}
                        onToggle={() => toggle("dm")}
                        action={
                            <ListViewMenu
                                view={listView}
                                onChoose={(next) => {
                                    chooseListView(next);
                                    onListView?.(next);
                                }}
                            />
                        }
                    >
                        {selecting ? (
                            <DirectSelectionBar
                                picked={selection.picked}
                                total={directs.length}
                                open={open}
                                blocked={rowChat.blocked}
                                change={change}
                                onAll={selection.all}
                                onClear={selection.clear}
                            />
                        ) : null}
                        <div
                            ref={directList}
                            className="flex flex-col gap-px"
                            // Escape lets the rows go before it closes the conversation.
                            onKeyDown={(event) => {
                                if (event.key !== "Escape" || !selecting) return;
                                event.stopPropagation();
                                selection.clear();
                            }}
                        >
                            {directs.length === 0 ? (
                                <p className="px-2 py-1 text-xs text-foreground-subtle">
                                    {shelf === "locked"
                                        ? t("lock.noneLocked")
                                        : shelf === "hidden"
                                          ? t("lock.noneHidden")
                                          : t("sidebar.nobodyYet")}
                                </p>
                            ) : (
                                directs.map((channel) => (
                                    <DirectRow
                                        key={channel.id}
                                        channel={channel}
                                        detailed={detailed}
                                        active={open === channel.id}
                                        viewerName={viewerName}
                                        chat={rowChat}
                                        picked={pickedIds.has(channel.id)}
                                        selecting={selecting}
                                        onPick={selection.pick}
                                    />
                                ))
                            )}
                        </div>
                        {/* Under the list rather than above it: it is an
                            account of what the badge counts and this list does
                            not, and nobody comes to the rail looking for it. */}
                        <Elsewhere revision={channels} />
                    </Section>
                ) : (
                    <>
                        {/* Above the first heading: the channels that belong to
                            no category, drawn without one rather than under an
                            invented "General".

                            The strip stays even with nothing in it, because it
                            is where a channel goes to belong to no heading -
                            without it there was nowhere to drop one. */}
                        <div
                            {...(manages ? drag.areaProps(null) : {})}
                            className={cn(
                                "mb-1 min-h-2 rounded-md ring-1 ring-inset transition-colors duration-fast",
                                drag.dropInto && drag.dropInto.categoryId === null
                                    ? "bg-primary/5 ring-primary/40"
                                    : "ring-transparent"
                            )}
                        >
                            <ChannelRows
                                channels={inSpace.filter((channel) => channel.categoryId === null)}
                                open={open}
                                inRoom={inRoom}
                                onModerated={readPresence}
                                drag={drag}
                                manages={manages}
                                onManage={manage}
                                mover={mover}
                            />
                        </div>

                        {categories
                            .filter((category) => category.spaceId === space.id)
                            .map((category) => (
                                <Section
                                    key={category.id}
                                    label={category.name}
                                    folded={folded.includes(category.id)}
                                    onToggle={() => toggle(category.id)}
                                    handle={
                                        manages
                                            ? {
                                                  ...drag.handleProps({
                                                      kind: "category",
                                                      id: category.id
                                                  }),
                                                  ...drag.rowProps("category", category.id)
                                              }
                                            : undefined
                                    }
                                    dropping={
                                        drag.dropAt?.kind === "category" &&
                                        drag.dropAt.id === category.id
                                            ? drag.dropAt.after
                                                ? "after"
                                                : "before"
                                            : null
                                    }
                                    area={manages ? drag.areaProps(category.id) : undefined}
                                    into={drag.dropInto?.categoryId === category.id}
                                    menu={
                                        <CategoryMenuItems
                                            folded={folded.includes(category.id)}
                                            unread={inSpace.some(
                                                (channel) =>
                                                    channel.categoryId === category.id &&
                                                    channel.unread > 0
                                            )}
                                            onMarkRead={async () => {
                                                const ids = inSpace
                                                    .filter(
                                                        (channel) =>
                                                            channel.categoryId === category.id &&
                                                            channel.unread > 0
                                                    )
                                                    .map((channel) => channel.id);
                                                await change(
                                                    Object.fromEntries(
                                                        ids.map((id) => [id, { unread: 0 }])
                                                    ),
                                                    () =>
                                                        actions.markChannelsReadAction({
                                                            channelIds: ids
                                                        })
                                                );
                                            }}
                                            onToggle={() => toggle(category.id)}
                                            onFoldAll={(fold) =>
                                                setFolded(
                                                    fold
                                                        ? categories
                                                              .filter(
                                                                  (entry) =>
                                                                      entry.spaceId === space.id
                                                              )
                                                              .map((entry) => entry.id)
                                                        : []
                                                )
                                            }
                                            manage={
                                                manages
                                                    ? {
                                                          onCreate: () =>
                                                              setNewChannelIn({
                                                                  space,
                                                                  categoryId: category.id
                                                              }),
                                                          onRename: () =>
                                                              setRenaming({
                                                                  id: category.id,
                                                                  name: category.name,
                                                                  was: category.name
                                                              }),
                                                          onDelete: () => void deleteCategory(category.id)
                                                      }
                                                    : null
                                            }
                                        />
                                    }
                                    action={
                                        manages ? (
                                            <DropdownMenu>
                                                <DropdownMenuTrigger asChild>
                                                    <button
                                                        type="button"
                                                        aria-label={t("sidebar.moreFor", {
                                                            name: category.name
                                                        })}
                                                        className="rounded p-1 text-muted-foreground transition-colors hover:text-foreground"
                                                    >
                                                        <Plus className="size-3.5" />
                                                    </button>
                                                </DropdownMenuTrigger>
                                                <DropdownMenuContent align="end">
                                                    <DropdownMenuItem
                                                        onSelect={() =>
                                                            setNewChannelIn({
                                                                space,
                                                                categoryId: category.id
                                                            })
                                                        }
                                                    >
                                                        <Hash className="size-3.5" />
                                                        {t("sidebar.newChannelHere")}
                                                    </DropdownMenuItem>
                                                    <DropdownMenuSeparator />
                                                    <DropdownMenuItem
                                                        variant="danger"
                                                        onSelect={() => void deleteCategory(category.id)}
                                                    >
                                                        <Trash2 className="size-3.5" />
                                                        {t("sidebar.deleteCategory")}
                                                    </DropdownMenuItem>
                                                </DropdownMenuContent>
                                            </DropdownMenu>
                                        ) : null
                                    }
                                >
                                    <ChannelRows
                                        channels={inSpace.filter(
                                            (channel) => channel.categoryId === category.id
                                        )}
                                        open={open}
                                        inRoom={inRoom}
                                        onModerated={readPresence}
                                        drag={drag}
                                        manages={manages}
                                        onManage={manage}
                                        mover={mover}
                                        empty="Nothing here yet."
                                    />
                                </Section>
                            ))}

                        {inSpace.length === 0 && (
                            <p className="px-2 py-3 text-xs text-muted-foreground">
                                {t("sidebar.noChannelsYet")}
                            </p>
                        )}
                    </>
                )}
            </div>

            <DuplicateChannelDialog
                channel={duplicating}
                onOpenChange={(next) => !next && setDuplicating(null)}
            />
            <ConfirmDeleteDialog
                open={deleting !== null}
                onOpenChange={(next) => !next && setDeleting(null)}
                name={deleting?.name ?? ""}
                kind="channel"
                title={t("channelMenu.deleteTitle")}
                description={t("channelMenu.deleteHint")}
                confirmLabel={t("channelMenu.delete")}
                error={deleteError}
                onConfirm={async () => {
                    if (!deleting) return;
                    const gone = deleting;
                    // The dialog closes and the channel leaves the rail at once.
                    setDeleting(null);
                    void channelDepartures
                        .leave(gone.id, () => actions.deleteChannelAction(gone.id))
                        .then((refused) => {
                            if (refused === null) return refresh();
                            toast.show({
                                title: refused || t("channelMenu.deleteFailed", { name: gone.name })
                            });
                        });
                    // Only when it is the room on screen: deleting another one
                    // from the list must not throw the reader out of this one.
                    if (open === gone.id) router.push("/chat");
                }}
            />
            <Dialog open={renaming !== null} onOpenChange={(next) => !next && setRenaming(null)}>
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>{t("channelMenu.editCategory")}</DialogTitle>
                    </DialogHeader>
                    <Input
                        value={renaming?.name ?? ""}
                        autoFocus
                        aria-label={t("channelMenu.categoryName")}
                        maxLength={core.MAX_CHAT_CATEGORY_NAME}
                        onChange={(event) =>
                            setRenaming((current) =>
                                current ? { ...current, name: event.target.value } : current
                            )
                        }
                        onKeyDown={(event) => {
                            if (event.key === "Enter") void rename();
                        }}
                    />
                    <DialogFooter>
                        <Button variant="ghost" size="sm" onClick={() => setRenaming(null)}>
                            {tc("actions.cancel")}
                        </Button>
                        <Button
                            size="sm"
                            disabled={
                                !renaming?.name.trim() || !isDirty(renaming.was, renaming.name)
                            }
                            onClick={() => void rename()}
                        >
                            {tc("actions.save")}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            <NewDirectDialog open={newDirect} onOpenChange={setNewDirect} />
            <NewChannelDialog
                space={newChannelIn?.space ?? null}
                categoryId={newChannelIn?.categoryId ?? null}
                onOpenChange={(next) => !next && setNewChannelIn(null)}
            />

            <Dialog open={newCategory} onOpenChange={setNewCategory}>
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>{t("sidebar.newCategory")}</DialogTitle>
                    </DialogHeader>
                    <Input
                        value={categoryName}
                        autoFocus
                        placeholder={t("sidebar.whatTheChannelsUnderIt")}
                        aria-label={t("sidebar.whatTheCategoryIsCalled")}
                        onChange={(event) => setCategoryName(event.target.value)}
                    />
                    <DialogFooter>
                        <Button variant="ghost" size="sm" onClick={() => setNewCategory(false)}>
                            {t("sidebar.cancel")}
                        </Button>
                        <Button
                            size="sm"
                            disabled={!categoryName.trim() || !space}
                            onClick={async () => {
                                if (!space) return;
                                const result = await actions.createCategoryAction({
                                    spaceId: space.id,
                                    name: categoryName
                                });
                                setError(result.error ?? "");
                                if (result.error) return;
                                setCategoryName("");
                                setNewCategory(false);
                            }}
                        >
                            {t("sidebar.create")}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </div>
        </OpeningContext.Provider>
    );

    async function rename(): Promise<void> {
        if (!renaming?.name.trim()) return;
        // The name it already has: nothing to send.
        if (!isDirty(renaming.was, renaming.name)) return setRenaming(null);
        const result = await actions.renameCategoryAction({
            categoryId: renaming.id,
            name: renaming.name
        });
        setError(result.error ?? "");
        if (result.error) return;
        setRenaming(null);
        refresh();
    }

    function toggle(id: string): void {
        setFolded((current) =>
            current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id]
        );
    }
}

/** The rows for one group of channels, with whoever is in the voice ones. */
/**
 * One conversation in the direct-message list. Memoized: a row is drawn again
 * only when its own conversation changed, never because another one did - see
 * `RowChat` and `keptRows` (BUG-0239).
 */
const DirectRow = memo(function DirectRow({
    channel,
    detailed,
    active,
    viewerName,
    chat,
    picked,
    selecting,
    onPick
}: {
    channel: ChatChannelView;
    detailed: boolean;
    active: boolean;
    viewerName: string;
    chat: RowChat;
    picked: boolean;
    /** Whether any row is picked, when a tap picks instead of opening. */
    selecting: boolean;
    onPick: PickRow;
}) {
    const t = useTranslations("chat");
    const face = conversationFace(channel, { id: chat.viewerId, name: viewerName });
    return (
        <Row
            channel={channel}
            chat={chat}
            picking={{ picked, selecting, onPick }}
            roomy
            detailed={detailed}
            href={`/chat/c/${channel.id}`}
            active={active}
            unread={channel.unread}
            muted={channel.muted}
            label={channel.self ? t("sidebar.selfName", { name: viewerName }) : channel.name}
            personId={channel.others.length === 1 ? (channel.others[0]?.id ?? null) : null}
            icon={
                face ? (
                    // Twenty rather than eighteen, which is the size below which
                    // a face goes without its presence dot - so this list was the
                    // one place in Polaris where somebody's face did not say
                    // whether they were there.
                    <PhoneSized
                        small={
                            <DirectFace
                                channelId={channel.id}
                                viewerId={chat.viewerId}
                                person={face}
                                size={detailed ? 40 : 24}
                            />
                        }
                        large={
                            <DirectFace
                                channelId={channel.id}
                                viewerId={chat.viewerId}
                                person={face}
                                size={40}
                            />
                        }
                    />
                ) : (
                    // A group is its picture, or the faces of the people in it.
                    // An icon shared by every group is the one thing that cannot
                    // tell two of them apart.
                    <PhoneSized
                        small={
                            <ChatAvatar
                                kind="channel"
                                id={channel.id}
                                name={channel.name}
                                members={channel.others}
                                size={detailed ? 40 : 24}
                            />
                        }
                        large={
                            <ChatAvatar
                                kind="channel"
                                id={channel.id}
                                name={channel.name}
                                members={channel.others}
                                size={40}
                            />
                        }
                    />
                )
            }
        />
    );
});

function ChannelRows({
    channels,
    open,
    inRoom,
    drag,
    manages,
    onManage,
    onModerated,
    mover,
    empty
}: {
    channels: readonly ChatChannelView[];
    open: string | null;
    inRoom: Record<string, VoicePresence[]>;
    /** Called once a moderator's press has been taken, so the names under the
     *  voice rooms redraw with its mark. */
    onModerated?: () => void;
    /** Absent in the direct-message list, which has no order to arrange. */
    drag?: ReturnType<typeof useRailDrag>;
    manages?: boolean;
    onManage?: (channel: ChatChannelView, action: ChannelManage) => void;
    /** Where a row can be moved to from its menu, for whoever may arrange
     *  the space. */
    mover?: (channel: ChatChannelView) => RowMove;
    empty?: string;
}) {
    const chat = useRowChat();
    // Dropping into the group rather than between two of its rows is the
    // caller's to hold: it owns the heading, which stays a target while folded
    // and while empty, and this only ever draws what is in it.
    if (channels.length === 0) {
        return empty ? <p className="px-2 py-1 text-xs text-foreground-subtle">{empty}</p> : null;
    }

    return (
        <div className="mb-2 flex flex-col gap-px">
            {channels.map((channel) => {
                const inside = inRoom[channel.id] ?? [];
                const dropping =
                    drag?.dropAt?.kind === "channel" && drag.dropAt.id === channel.id
                        ? drag.dropAt.after
                            ? "after"
                            : "before"
                        : null;
                return (
                    <div
                        key={channel.id}
                        className={cn(
                            "relative transition-opacity duration-fast",
                            drag?.dragging?.id === channel.id && "opacity-40"
                        )}
                        {...(manages && drag
                            ? {
                                  ...drag.handleProps({ kind: "channel", id: channel.id }),
                                  ...drag.rowProps("channel", channel.id)
                              }
                            : {})}
                    >
                        <DropLine shown={dropping === "before"} where="top" />
                        <DropLine shown={dropping === "after"} where="bottom" />
                        <Row
                            channel={channel}
                            chat={chat}
                            // Pressing a voice room's name is how somebody says
                            // they want to be in it, and the room reads that off
                            // the address - see the walk-in in `channel-view`,
                            // which is where the reasoning lives. A text channel
                            // is only ever opened.
                            href={
                                channel.kind === "voice"
                                    ? `/chat/c/${channel.id}?join=1`
                                    : `/chat/c/${channel.id}`
                            }
                            active={open === channel.id}
                            unread={channel.unread}
                            muted={channel.muted}
                            label={channel.name}
                            // How full a limited voice room is, the way every
                            // voice client writes it beside the name.
                            occupancy={
                                channel.kind === "voice"
                                    ? core.voiceOccupancy({
                                          limit: channel.userLimit,
                                          present: inside.length
                                      })
                                    : null
                            }
                            onManage={manages ? onManage : undefined}
                            move={manages && mover ? mover(channel) : undefined}
                            icon={
                                channel.kind === "voice" && channel.stage ? (
                                    <Presentation className="size-3.5 shrink-0 text-muted-foreground" />
                                ) : channel.kind === "voice" ? (
                                    <Volume2 className="size-3.5 shrink-0 text-muted-foreground" />
                                ) : core.isAnnouncementChannel(channel) ? (
                                    <Megaphone className="size-3.5 shrink-0 text-muted-foreground" />
                                ) : core.isMediaKind(channel.kind) ? (
                                    <Images className="size-3.5 shrink-0 text-muted-foreground" />
                                ) : core.isForumKind(channel.kind) ? (
                                    <MessagesSquare className="size-3.5 shrink-0 text-muted-foreground" />
                                ) : channel.private ? (
                                    <Lock className="size-3.5 shrink-0 text-muted-foreground" />
                                ) : (
                                    <Hash className="size-3.5 shrink-0 text-muted-foreground" />
                                )
                            }
                        />
                        {inside.length > 0 && (
                            // Each person on a row of their own, indented under
                            // the channel's name the way Discord draws a voice
                            // room - never squeezed against the row above.
                            <ul className="mb-1 ms-6 mt-0.5 flex flex-col gap-0.5">
                                {inside.map((person) => (
                                    <VoicePerson
                                        key={person.id}
                                        person={person}
                                        moderates={channel.mayModerate}
                                        stage={channel.stage ?? false}
                                        onModerated={onModerated}
                                    />
                                ))}
                            </ul>
                        )}
                    </div>
                );
            })}
        </div>
    );
}

/**
 * Where a dragged row would land.
 *
 * Always in the tree and never conditionally rendered, which is the whole point:
 * an element that appears the instant it is needed cannot be animated into
 * place, and a line that blinks on is one somebody has to look for. This one
 * grows out from the left in the same fast step everything else in the rail
 * moves in, so the eye follows it down the list as the pointer moves.
 *
 * A line rather than a gap that opens: a row moving aside would shift every row
 * under it on every pointer move, and the list would appear to twitch.
 */
function DropLine({ shown, where }: { shown: boolean; where: "top" | "bottom" }) {
    return (
        <span
            aria-hidden="true"
            className={cn(
                "pointer-events-none absolute inset-x-2 h-0.5 origin-left rounded-full bg-primary transition-transform duration-fast",
                where === "top" ? "-top-px" : "-bottom-px",
                shown ? "scale-x-100" : "scale-x-0"
            )}
        />
    );
}

function Section({
    label,
    folded,
    onToggle,
    action,
    handle,
    dropping = null,
    area,
    into = false,
    menu,
    children
}: {
    label: string;
    folded: boolean;
    onToggle: () => void;
    action?: React.ReactNode;
    /** What makes the heading itself draggable, when the reader may rearrange
     *  the space. Absent everywhere else. */
    handle?: Record<string, unknown>;
    dropping?: "before" | "after" | null;
    /** What makes the whole heading somewhere a channel can be dropped. On the
     *  outside rather than around the rows, so a folded heading and one with
     *  nothing under it are both targets - which is where a channel is put when
     *  it is being moved into a heading rather than between two rows. */
    area?: Record<string, unknown>;
    /** Whether a channel is being held over it right now. */
    into?: boolean;
    /** What a right-click on the heading offers. */
    menu?: React.ReactNode;
    children: React.ReactNode;
}) {
    const heading = (
        <div
            {...handle}
            className="group relative flex items-center gap-1 rounded px-1 data-[state=open]:bg-card-hover"
        >
            <DropLine shown={dropping === "before"} where="top" />
            <DropLine shown={dropping === "after"} where="bottom" />
            <button
                type="button"
                onClick={onToggle}
                aria-expanded={!folded}
                className="flex min-w-0 flex-1 items-center gap-1 rounded px-1 py-1 text-start text-[0.6875rem] font-medium uppercase tracking-[0.04em] text-foreground-subtle transition-colors hover:text-foreground"
            >
                <ChevronDown
                    className={cn("size-3 shrink-0 transition-transform", folded && "-rotate-90")}
                />
                <span className="truncate" title={label}>
                    {label}
                </span>
            </button>
            {action}
        </div>
    );
    return (
        <div
            {...area}
            className={cn(
                "mb-3 rounded-md ring-1 ring-inset transition-colors duration-fast",
                into ? "bg-primary/5 ring-primary/40" : "ring-transparent"
            )}
        >
            {menu ? (
                <ContextMenu>
                    <ContextMenuTrigger asChild>{heading}</ContextMenuTrigger>
                    <ContextMenuContent className="w-52">{menu}</ContextMenuContent>
                </ContextMenu>
            ) : (
                heading
            )}
            {!folded && <div className="mt-0.5 flex flex-col gap-px">{children}</div>}
        </div>
    );
}

/**
 * One person sitting in a voice room, under its name in the rail.
 *
 * Right-clicking them is where a moderator mutes, deafens or disconnects them -
 * the rail is where a server's voice rooms are watched from, and nobody should
 * have to join a call to act on it. Offered only to a reader who moderates the
 * channel, and never over their own row: their own buttons do that.
 */
function VoicePerson({
    person,
    moderates,
    stage,
    onModerated
}: {
    person: VoicePresence;
    moderates: boolean;
    /** Whether the room is a stage, which offers moving people between its
     *  speakers and its audience. */
    stage: boolean;
    onModerated?: () => void;
}) {
    const { viewerId } = useChat();
    const row = (
        <PersonRow
            as="li"
            personId={person.userId}
            plate="never"
            className="flex h-8 min-w-0 items-center gap-2 rounded-md px-2 text-sm text-muted-foreground transition-colors hover:bg-card-hover hover:text-foreground data-[state=open]:bg-card-hover"
            title={person.name}
        >
            <Avatar
                size={24}
                person={{
                    // A guest has no account behind them, so no picture to ask
                    // for: the initials of the name they gave is all there is.
                    id: person.userId,
                    name: person.name
                }}
            />
            {/* Takes the rest of the row, so the marks after it are pinned
                to the right edge and appearing never moves the name. Normal
                weight; a name look the person chose still applies, as it does
                everywhere in Chat. */}
            <span className="min-w-0 flex-1 truncate font-normal" title={person.name}>
                <PersonName id={person.userId} name={person.name} />
            </span>
            {person.streaming && <LiveBadge />}
            <VoiceStateIcons person={person} className="size-3.5" />
        </PersonRow>
    );
    return (
        <SeatMenu person={person} moderation={{ moderates, viewerId, stage, onDone: onModerated }}>
            {row}
        </SeatMenu>
    );
}

function Row({
    href,
    active,
    unread,
    muted,
    label,
    icon,
    personId,
    channel,
    chat,
    onManage,
    move: moveTo,
    occupancy = null,
    roomy = false,
    detailed = false,
    picking
}: {
    href: string;
    active: boolean;
    unread: number;
    muted: boolean;
    label: string;
    icon: React.ReactNode;
    /** How many are in a limited voice room over how many it holds, or null. */
    occupancy?: string | null;
    /**
     * Whose conversation it is, for a direct message with one other person.
     *
     * The label of such a row IS somebody's name, so it wears what they chose:
     * their plate behind the row and their colors across the letters. Absent on
     * a group, a channel or the link to what you saved - a plate belongs to a
     * person, and a room of four has no one person to take it from.
     */
    personId?: string | null;
    /** What a right-click acts on. Absent on the rows that are not a
     *  conversation, such as the link to what somebody has saved. */
    channel?: ChatChannelView;
    chat: RowChat;
    /** Present for somebody who administers the space, so the menu can offer
     *  what only they may do. */
    onManage?: (channel: ChatChannelView, action: ChannelManage) => void;
    /** Present for somebody who may arrange the space: the Move to menu. */
    move?: RowMove;
    /**
     * Drawn large on a phone, the way a messenger lists its conversations: a
     * bigger face, a bigger name, and when the last message was. On a phone the
     * list is the whole screen and is worked with a thumb; the compact row is a
     * desktop rail's, and from `md` up that is exactly what this still draws.
     */
    roomy?: boolean;
    /** The messenger row: the last message, when, and its ticks. Needs `channel`. */
    detailed?: boolean;
    /** Picked with others, its face being the checkbox. Needs `channel`. */
    picking?: { readonly picked: boolean; readonly selecting: boolean; readonly onPick: PickRow };
}) {
    const t = useTranslations("chat");
    // A muted conversation still counts its messages - it just does not shout
    // about them, which is the difference between muting and leaving.
    const shout = unread > 0 && !muted;
    /**
     * What they have said they are doing, under their name.
     *
     * Only on a row that is one person - a group of four has no one status to
     * show - and only while they are actually here, which the presence store
     * already decides: a note under a gray dot is a line from a day that is
     * over. Truncated rather than wrapped, because the rail is narrow and a row
     * that grows to three lines pushes the conversation below it off the screen.
     */
    // Or, when they said nothing, what they are playing or listening to.
    const where = usePresence(personId);
    const presence = presenceLine(where, useTranslations("components"), useDisplayFormat());
    // Marked the moment it is pressed, and read ahead while the pointer rests on it.
    const intent = useRowIntent(channel?.id ?? null, channel?.locked === true);
    const marked = intent.opening ? intent.opening === channel?.id : active;
    const me = chat.viewerId;
    // Somebody writing here says so in place of the presence line, as Discord's
    // list does; the detailed row puts it in place of the last message.
    // It replaces a line that is there and never adds one: a row that grew a
    // second line when somebody started writing moved every row below it, under
    // the pointer of somebody aiming at one (BUG-0171). With no line to take,
    // it is the dots beside the name - and the face's own dots in a DM.
    const typing = typingLine(useTypingIn(channel?.id ?? "", me), channel?.others.length === 1, t);
    const said = presence ? (typing ?? presence) : null;
    const typingBesideName = presence ? null : typing;
    // The game's picture in front of "Playing <game>", as Discord's list draws it.
    const doing = typing ? null : presenceActivity(where);
    const row = (
        <PersonRow
            as={IntentLink}
            personId={personId}
            href={href}
            onPointerEnter={intent.onPointerEnter}
            onPointerLeave={intent.onPointerLeave}
            onFocus={intent.onFocus}
            onTouchStart={intent.onTouchStart}
            onClick={intent.onClick}
            // Held back until this is the row under the pointer or the
            // conversation that is open. A gradient behind every row down a
            // column of thirty makes the column unreadable and paints over the
            // marks that said where you were - so here the plate IS those
            // marks.
            plate="active"
            data-active={marked ? "" : undefined}
            className={cn(
                "flex items-center gap-2 rounded-md px-2 py-1.5 text-sm transition-colors hover:bg-card-hover data-[state=open]:bg-card-hover",
                // A finger's height on a touch screen, whatever the row draws.
                TOUCH_TARGET,
                // Every size here has its `md:` twin set back to the line above,
                // so the desktop rail is untouched.
                roomy &&
                    "gap-3 rounded-lg py-2.5 text-[0.9375rem] md:gap-2 md:rounded-md md:py-1.5 md:text-sm",
                detailed && "gap-3 rounded-lg py-2 md:gap-3 md:rounded-lg md:py-2",
                marked ? "bg-card-hover text-foreground" : "text-muted-foreground",
                picking && "group-hover/pick:bg-card-hover",
                picking?.picked && "bg-primary/10 text-foreground",
                shout && "font-medium text-foreground"
            )}
        >
            {picking ? (
                // The face's place: the checkbox is drawn over it, beside the link.
                <span aria-hidden className={cn("size-10 shrink-0", !detailed && "md:size-6")} />
            ) : (
                icon
            )}
            {detailed && channel ? (
                <DetailedLine
                    channel={channel}
                    viewerId={chat.viewerId}
                    label={label}
                    personId={personId ?? null}
                    unread={unread}
                    muted={muted}
                />
            ) : (
                <>
                    <span
                        className={cn(
                            "flex min-w-0 flex-1 flex-col leading-tight",
                            roomy && "gap-0.5 md:gap-0"
                        )}
                    >
                        <span className="flex min-w-0 items-baseline" title={label}>
                            <span className="min-w-0 truncate">
                                <PersonName id={personId} name={label} />
                            </span>
                            {typingBesideName && (
                                <span
                                    role="status"
                                    aria-label={typingBesideName}
                                    title={typingBesideName}
                                    className="typing-dots ms-0.5 shrink-0 text-primary"
                                >
                                    <span aria-hidden="true">.</span>
                                    <span aria-hidden="true">.</span>
                                    <span aria-hidden="true">.</span>
                                </span>
                            )}
                        </span>
                        {said && (
                            <span
                                className={cn(
                                    "flex min-w-0 items-center gap-1 text-[0.6875rem] text-foreground-subtle",
                                    typing && "text-primary",
                                    roomy && "text-[0.75rem] md:text-[0.6875rem]"
                                )}
                                title={said}
                            >
                                {doing ? <ActivityMark activity={doing} /> : null}
                                <span className="min-w-0 truncate">{said}</span>
                            </span>
                        )}
                    </span>
                    {/* When they last wrote, on a phone only: the rail beside a
                        conversation has no room for it, and there the list is not what
                        somebody is reading. */}
                    {roomy && channel?.lastMessageAt && (
                        <RelativeTime
                            iso={channel.lastMessageAt}
                            formatStyle="narrow"
                            className="shrink-0 text-xs text-foreground-subtle md:hidden"
                        />
                    )}
                    {/* A game server talks through this conversation: its call is on
                        the server's panel, and members may ask it `/online` here. */}
                    {channel && channel.gameLinks.length > 0 && (
                        <GameLinkMark links={channel.gameLinks} />
                    )}
                    {/* Said quietly, and only because a row that sits above a newer
                        conversation with nothing to explain it reads as a bug. */}
                    {channel?.locked && (
                        <Lock
                            className="size-3 shrink-0 text-foreground-subtle"
                            aria-label={t("lock.locked")}
                        />
                    )}
                    {channel?.pinned && (
                        <Pin
                            className="size-3 shrink-0 text-foreground-subtle"
                            aria-label={t("sidebar.pinned")}
                        />
                    )}
                    {occupancy && (
                        <span
                            className="shrink-0 rounded bg-muted px-1 text-[0.625rem] font-medium tabular-nums leading-4 text-muted-foreground"
                            aria-label={t("sidebar.placesTaken", {
                                places: occupancy.replace("/", t("sidebar.of"))
                            })}
                            title={t("sidebar.placesTaken", {
                                places: occupancy.replace("/", t("sidebar.of"))
                            })}
                        >
                            {occupancy}
                        </span>
                    )}
                    {unread > 0 && (
                        <span
                            className={cn(
                                "shrink-0 rounded-full px-1.5 text-[0.625rem] font-medium leading-4",
                                muted
                                    ? "bg-muted text-muted-foreground"
                                    : "bg-primary text-primary-foreground"
                            )}
                        >
                            {unread > 98 ? "99+" : unread}
                        </span>
                    )}
                </>
            )}
        </PersonRow>
    );

    const pressedWith = useRef("");
    const pickable = (body: React.ReactNode) => {
        if (!picking || !channel) return body;
        return (
            <div
                className="group/pick relative"
                onPointerDownCapture={(event) => {
                    pressedWith.current = event.pointerType;
                }}
                onClickCapture={(event) => {
                    // Picking on a phone: a tap picks or unpicks, as in Mail.
                    if (!picking.selecting || !isTouch(pressedWith.current)) return;
                    event.preventDefault();
                    event.stopPropagation();
                    picking.onPick(channel.id, !picking.picked, false);
                }}
            >
                {body}
                <PickFace
                    className="absolute start-2 top-1/2 -translate-y-1/2"
                    face={icon}
                    picked={picking.picked}
                    label={t("directBulk.select", { name: label })}
                    onToggle={(event) =>
                        picking.onPick(channel.id, !picking.picked, event.shiftKey)
                    }
                />
            </div>
        );
    };

    // The gear on the row, Discord's: for whoever may change the channel - the
    // same `mayAdminister` the settings page and every save behind it check -
    // shown on hover and always on the open one, which is where a finger with
    // no hover finds it.
    const settingsHref =
        channel && channel.spaceId && channel.mayAdminister
            ? `/chat/c/${channel.id}/settings`
            : null;
    const body = settingsHref ? (
        <div className="group/row relative">
            {row}
            <IntentLink
                href={settingsHref}
                aria-label={t("sidebar.editChannelNamed", { name: label })}
                title={t("sidebar.editChannel")}
                className={cn(
                    "absolute end-1 top-1/2 flex size-6 -translate-y-1/2 items-center justify-center rounded bg-card-hover text-muted-foreground transition-opacity hover:text-foreground focus-visible:opacity-100",
                    active ? "opacity-100" : "opacity-0 group-hover/row:opacity-100"
                )}
            >
                <Settings2 className="size-3.5 shrink-0" />
            </IntentLink>
        </div>
    ) : (
        row
    );

    return channel ? (
        <RowMenu
            channel={channel}
            chat={chat}
            active={active}
            onManage={onManage}
            move={moveTo}
            onSelect={
                picking && !picking.picked
                    ? () => picking.onPick(channel.id, true, false)
                    : undefined
            }
        >
            {/* No callout: on iOS a held link opens Safari's own preview, which
                would stand where the peek does. */}
            <div data-chat-row={channel.id} className="min-w-0 [-webkit-touch-callout:none]">
                {pickable(body)}
            </div>
        </RowMenu>
    ) : (
        body
    );
}

/** The view the conversation list draws, chosen from its heading. */
function ListViewMenu({
    view,
    onChoose
}: {
    view: ChatListView;
    onChoose: (next: ChatListView) => void;
}) {
    const t = useTranslations("chat");
    const options: { value: ChatListView; label: string }[] = [
        { value: "auto", label: t("listView.auto") },
        { value: "compact", label: t("listView.compact") },
        { value: "detailed", label: t("listView.detailed") }
    ];
    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <button
                    type="button"
                    aria-label={t("listView.label")}
                    title={t("listView.label")}
                    className="flex size-5 shrink-0 items-center justify-center rounded text-foreground-subtle transition-colors hover:text-foreground"
                >
                    <LayoutList className="size-3.5 shrink-0" />
                </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-48">
                {options.map((option) => (
                    <DropdownMenuItem key={option.value} onSelect={() => onChoose(option.value)}>
                        <Check
                            className={cn(
                                "size-3.5 shrink-0",
                                view === option.value ? "opacity-100" : "opacity-0"
                            )}
                        />
                        {option.label}
                    </DropdownMenuItem>
                ))}
            </DropdownMenuContent>
        </DropdownMenu>
    );
}

/** What the last message says, in the words a list row has room for. */
/**
 * What the list says while somebody is writing: "typing..." in a conversation
 * with one other person, who is named by the row already; who it is in a group.
 * Null when nobody is.
 */
function typingLine(
    typists: readonly ListTypist[],
    oneToOne: boolean,
    t: ReturnType<typeof useTranslations>
): string | null {
    if (typists.length === 0) return null;
    const recording = typists.some((entry) => entry.activity === "recording");
    if (oneToOne) return t(recording ? "listView.recording" : "listView.typing");
    const doing = recording ? "recording" : "typing";
    return typists.length === 1
        ? t(`typing.${doing}One`, { name: typists[0]!.name })
        : typists.length === 2
          ? t(`typing.${doing}Two`, { first: typists[0]!.name, second: typists[1]!.name })
          : t(`typing.${doing}Many`);
}

/**
 * The messenger-style row: name and when on the first line; the ticks or the
 * call, what was said and by whom, the mute and the count on the second.
 */
function DetailedLine({
    channel,
    viewerId,
    label,
    personId,
    unread,
    muted
}: {
    channel: ChatChannelView;
    viewerId: string;
    label: string;
    personId: string | null;
    unread: number;
    muted: boolean;
}) {
    const t = useTranslations("chat");
    const locale = useLocale();
    // A list kept from before this field existed has none: read as nothing said.
    const last = useOpenedLast(channel.id, channel.last ?? null);
    const mine = last !== null && last.authorId === viewerId;
    const oneToOne = channel.others.length === 1;
    const sender =
        last && !oneToOne
            ? mine
                ? t("listView.you")
                : (channel.others.find((person) => person.id === last.authorId)?.name ?? "")
            : "";
    const text = last ? previewText(last, t) : "";
    const typing = typingLine(useTypingIn(channel.id, viewerId), oneToOne, t);
    const line = typing ?? (sender && text ? t("listView.from", { sender, text }) : text);
    return (
        <span className="flex min-w-0 flex-1 flex-col gap-0.5 leading-tight">
            <span className="flex min-w-0 items-baseline gap-2">
                <span className="min-w-0 flex-1 truncate text-foreground" title={label}>
                    <PersonName id={personId} name={label} />
                </span>
                {last && (
                    <time
                        dateTime={last.at}
                        className={cn(
                            "shrink-0 text-[0.6875rem] tabular-nums",
                            unread > 0 ? "text-primary" : "text-foreground-subtle"
                        )}
                    >
                        {listTime(last.at, new Date(), locale, t("listView.yesterday"))}
                    </time>
                )}
            </span>
            <span className="flex min-w-0 items-center gap-1 text-xs text-foreground-subtle">
                {last?.kind === "call" ? (
                    <Phone className="size-3.5 shrink-0" aria-hidden />
                ) : mine && last.receipts ? (
                    last.read ? (
                        <CheckCheck
                            className="size-3.5 shrink-0 text-primary"
                            aria-label={t("listView.read")}
                        />
                    ) : last.delivered ? (
                        <CheckCheck
                            className="size-3.5 shrink-0"
                            aria-label={t("listView.delivered")}
                        />
                    ) : (
                        <Check className="size-3.5 shrink-0" aria-label={t("listView.sent")} />
                    )
                ) : null}
                <span
                    className={cn("min-w-0 flex-1 truncate", typing && "text-primary")}
                    title={line || undefined}
                >
                    {line}
                </span>
                {channel.locked && (
                    <Lock className="size-3 shrink-0" aria-label={t("lock.locked")} />
                )}
                {channel.pinned && (
                    <Pin className="size-3 shrink-0" aria-label={t("sidebar.pinned")} />
                )}
                {muted && (
                    <BellOff className="size-3.5 shrink-0" aria-label={t("listView.muted")} />
                )}
                {unread > 0 && (
                    <span
                        className={cn(
                            "shrink-0 rounded-full px-1.5 text-[0.625rem] font-medium leading-4",
                            muted
                                ? "bg-muted text-muted-foreground"
                                : "bg-primary text-primary-foreground"
                        )}
                    >
                        {unread > 98 ? "99+" : unread}
                    </span>
                )}
            </span>
        </span>
    );
}

/**
 * The face of a one-to-one conversation in the list, whose dot turns into the
 * typing pill while they write here - Discord's list. A group's row has no one
 * face to put it on, so it keeps saying who in words instead.
 */
function DirectFace({
    channelId,
    viewerId,
    person,
    size
}: {
    channelId: string;
    viewerId: string;
    person: React.ComponentProps<typeof Avatar>["person"];
    size: number;
}) {
    const typists = useTypingIn(channelId, viewerId);
    const typing = typists.some((typist) => typist.userId === person.id);
    return <Avatar decorated person={person} size={size} typing={typing} />;
}

/**
 * One of two renderings by screen width: `large` below `md`, `small` from it.
 *
 * For the faces in the direct-message list, whose size is a number the avatar
 * lays its presence dot out from, not a class a breakpoint can change.
 */
function PhoneSized({ small, large }: { small: React.ReactNode; large: React.ReactNode }) {
    return (
        <>
            <span className="contents md:hidden">{large}</span>
            <span className="hidden md:contents">{small}</span>
        </>
    );
}

/**
 * Right-click a conversation in the list.
 *
 * The address is the point of it: every conversation is a URL, and the place
 * somebody looks for it is the row with its name on, not the room after opening
 * it. Muting is here because it is the other thing anybody does to a row without
 * wanting to read it first.
 */
/**
 * Which row the rename key means: the one with focus, then the one under the pointer,
 * then the open conversation. A list row rarely holds focus, since opening a
 * conversation moves it to the composer.
 */
function renameKeyMeans(channelId: string, active: boolean): boolean {
    const row = (selector: string) =>
        document.querySelector<HTMLElement>(selector)?.dataset.chatRow ?? null;
    const named = row("[data-chat-row]:focus-within") ?? row("[data-chat-row]:hover");
    return named === null ? active : named === channelId;
}

function RowMenu({
    channel,
    chat,
    active,
    onManage,
    move: moveTo,
    onSelect,
    children
}: {
    channel: ChatChannelView;
    chat: RowChat;
    active: boolean;
    onManage?: (channel: ChatChannelView, action: ChannelManage) => void;
    move?: RowMove;
    /** Starts picking rows with this one, where the list can. */
    onSelect?: () => void;
    children: React.ReactNode;
}) {
    const baseUrl = useAppUrl();
    const router = useRouter();
    const here = usePathname();
    const { blocked, friends, refresh, spaces, change } = chat;
    const t = useTranslations("chat");
    const toast = useToast();
    const chatLock = useChatLock();
    const [unlocking, setUnlocking] = useState(false);
    // A long press on a phone peeks inside above the same menu - see
    // `ConversationPeek`. Mounted only while the menu is open, so a list of
    // thirty rows asks for nothing until one is held.
    const phone = usePhone();
    const [peeking, setPeeking] = useState(false);
    /** Drawn at once, put back on a refusal - which `change` toasts. */
    function patch(
        fields: Partial<ChatChannelView>,
        call: () => Promise<{ error?: string } | void>,
        options?: { readonly toast?: boolean }
    ): Promise<string | null> {
        return change({ [channel.id]: fields }, call, options);
    }
    async function lockThis(): Promise<void> {
        if (!chatLock.state.hasCode) {
            chatLock.openSettings();
            return;
        }
        await patch({ locked: true }, () =>
            lockActions.setChannelLockedAction({ channelId: channel.id, on: true })
        );
    }
    async function hideThis(hidden: boolean): Promise<void> {
        await patch({ hidden }, () =>
            lockActions.setChannelHiddenAction({ channelId: channel.id, on: hidden })
        );
    }
    const [removeFriend, removeFriendDialog] = useRemoveFriend(
        (message) => toast.show({ title: message }),
        refresh
    );
    const [naming, setNaming] = useState(false);
    const [renamingGroup, setRenamingGroup] = useState(false);
    const [leaving, setLeaving] = useState(false);
    const [inviting, setInviting] = useState(false);
    // The space a channel lives in, and whether this reader may bring people
    // into it: the same rule the space's own menu in the server rail uses.
    const space = channel.spaceId
        ? (spaces.find((entry) => entry.id === channel.spaceId) ?? null)
        : null;
    const mayInvite = space !== null && core.spaceInviteAllowed(space.access, space.visibility);
    const [error, setError] = useState("");
    // A one-to-one conversation, which is the only kind where there is one
    // person to have a name for. A group is called what the group is called.
    const person = channel.kind === "dm" && channel.others.length === 1 ? channel.others[0]! : null;
    // Only a group can be left. A direct message is between two people and has
    // no door; a channel in a space is left by leaving the space.
    const group = channel.kind === "group";
    // Only the conversation on screen can be closed; any other row is already
    // closed.
    const showing = here === `/chat/c/${channel.id}` || here.startsWith(`/chat/c/${channel.id}/`);
    const mayNameGroup = group && channel.mayPicture;
    const mayEdit = onManage !== undefined && channel.spaceId !== null;

    // What renaming is depends on the row: a group's name, a channel's settings, or
    // what you call the person on the other end. A row with none of them does nothing.
    useEffect(() => {
        if (!person && !mayNameGroup && !mayEdit) return;
        function onKey(event: KeyboardEvent): void {
            if (!shortcutPressed(event, "general.rename")) return;
            if (document.querySelector('[role="dialog"]')) return;
            if (!renameKeyMeans(channel.id, active)) return;
            event.preventDefault();
            if (person) setNaming(true);
            else if (mayNameGroup) setRenamingGroup(true);
            else onManage?.(channel, "edit");
        }
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [active, channel, mayEdit, mayNameGroup, onManage, person]);

    return (
        <>
            <ContextMenu onOpenChange={setPeeking}>
                <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
                <ContextMenuContent
                    // On a phone it opens under the finger and centered on it,
                    // so the peek takes the screen's width (less a margin)
                    // whichever side of the screen the row was held on -
                    // beside the finger it only had the room to one side.
                    {...(phone ? PHONE_MENU_PLACEMENT : {})}
                    className={phone ? PHONE_MENU_WIDTH : "w-52"}
                >
                    {phone && peeking ? (
                        <>
                            <ConversationPeek channel={channel} />
                            <ContextMenuSeparator />
                        </>
                    ) : null}
                    {/* Grouped, a line between each group and never one at an
                        edge or two together - see `joinMenuGroups`, which is
                        what makes a group with nothing in it for this reader
                        simply not there. */}
                    {joinMenuGroups(
                        [
                            // The conversation itself: leave it, or ring it.
                            [
                                // Back to the empty screen, as Escape does.
                                // Nothing is left or deleted: the
                                // conversation is only no longer open.
                                showing && (
                                    <ContextMenuItem onSelect={() => router.push("/chat")}>
                                        <X className="size-3.5" />
                                        {t("sidebar.closeChat")}
                                    </ContextMenuItem>
                                ),
                                // Ring them from the row. The address is the
                                // whole mechanism - arriving with `answer` on
                                // it starts the call, the same path answering
                                // a missed one takes.
                                (channel.kind === "dm" ||
                                    channel.kind === "group" ||
                                    channel.kind === "voice") && (
                                    <ContextMenuItem
                                        onSelect={() =>
                                            router.push(`/chat/c/${channel.id}?answer=1`)
                                        }
                                    >
                                        <Phone className="size-3.5" />
                                        {t("sidebar.startACall")}
                                    </ContextMenuItem>
                                )
                            ],
                            [
                                onSelect && (
                                    <ContextMenuItem onSelect={onSelect}>
                                        <CheckSquare className="size-3.5" />
                                        {t("directBulk.start")}
                                    </ContextMenuItem>
                                )
                            ],
                            // Read state. A conversation already carrying a
                            // badge has nothing to mark unread, so the item
                            // is whichever of the two would do something.
                            [
                                channel.unread === 0 ? (
                                    <ContextMenuItem
                                        onSelect={() => {
                                            // What this tab read ahead of the
                                            // server must not hide the badge
                                            // being put back.
                                            readMarks.forgetReadMark(channel.id);
                                            void patch({ unread: 1 }, () =>
                                                actions.markUnreadAction({
                                                    channelId: channel.id
                                                })
                                            );
                                        }}
                                    >
                                        <Mail className="size-3.5" />
                                        {t("sidebar.markAsUnread")}
                                    </ContextMenuItem>
                                ) : (
                                    <ContextMenuItem
                                        onSelect={() =>
                                            void patch({ unread: 0 }, () =>
                                                actions.markChannelsReadAction({
                                                    channelIds: [channel.id]
                                                })
                                            )
                                        }
                                    >
                                        <CheckCheck className="size-3.5" />
                                        {t("channelMenu.markRead")}
                                    </ContextMenuItem>
                                )
                            ],
                            // Sharing it and where it sits for this reader.
                            [
                                // An invitation into the space the channel is
                                // in: a channel has no door of its own.
                                mayInvite && (
                                    <ContextMenuItem onSelect={() => setInviting(true)}>
                                        <UserPlus className="size-3.5" />
                                        {t("channelMenu.invite")}
                                    </ContextMenuItem>
                                ),
                                // Kept for this reader and nobody else.
                                <ContextMenuItem
                                    onSelect={() =>
                                        void patch({ pinned: !channel.pinned }, () =>
                                            actions.setPinnedAction(channel.id, !channel.pinned)
                                        )
                                    }
                                >
                                    {channel.pinned ? (
                                        <PinOff className="size-3.5" />
                                    ) : (
                                        <Pin className="size-3.5" />
                                    )}
                                    {channel.pinned ? t("sidebar.unpin") : t("sidebar.pinToTheTop")}
                                </ContextMenuItem>,
                                <ContextMenuItem
                                    onSelect={() =>
                                        channel.locked ? setUnlocking(true) : void lockThis()
                                    }
                                >
                                    {channel.locked ? (
                                        <LockOpen className="size-3.5" />
                                    ) : (
                                        <Lock className="size-3.5" />
                                    )}
                                    {channel.locked ? t("lock.unlockChat") : t("lock.lock")}
                                </ContextMenuItem>,
                                <ContextMenuItem onSelect={() => void hideThis(!channel.hidden)}>
                                    {channel.hidden ? (
                                        <Eye className="size-3.5" />
                                    ) : (
                                        <EyeOff className="size-3.5" />
                                    )}
                                    {channel.hidden ? t("lock.unhide") : t("lock.hide")}
                                </ContextMenuItem>,
                                <ContextMenuItem
                                    onSelect={() => void copyText(channelLink(baseUrl, channel.id))}
                                >
                                    <Link2 className="size-3.5" />
                                    {t("sidebar.copyLink")}
                                </ContextMenuItem>,
                                // What a bot, an integration or an API call
                                // names it by.
                                <ContextMenuItem onSelect={() => void copyText(channel.id)}>
                                    <Fingerprint className="size-3.5" />
                                    {t("channelMenu.copyId")}
                                </ContextMenuItem>
                            ],
                            // How loud it is.
                            [
                                <MuteOptions
                                    channel={channel}
                                    parts={CONTEXT_PARTS}
                                    onChoose={(minutes) =>
                                        void patch(conversationList.mutedFields(minutes), () =>
                                            actions.setMutedAction(channel.id, minutes)
                                        )
                                    }
                                    onMentions={(on) =>
                                        void patch({ muteMentions: on }, () =>
                                            actions.setMuteMentionsAction(channel.id, on)
                                        )
                                    }
                                />,
                                // Not in a one-to-one conversation: every
                                // message in one is addressed to you, so "only
                                // mentions" would mean nothing.
                                channel.kind !== "dm" && (
                                    <NotifyOptions
                                        level={channel.notifyLevel}
                                        parts={CONTEXT_PARTS}
                                        inheritable={channel.spaceId !== null}
                                        onChoose={(level) =>
                                            void patch(
                                                {
                                                    notifyLevel:
                                                        level as ChatChannelView["notifyLevel"]
                                                },
                                                () => actions.setChannelNotifyAction(channel.id, level)
                                            )
                                        }
                                    />
                                )
                            ],
                            // The person on the other end, for a one-to-one
                            // conversation: what you call them, and - below
                            // that and marked - being done with them, decided
                            // looking at the row with their name on.
                            [
                                person && (
                                    <ContextMenuItem onSelect={() => setNaming(true)}>
                                        <Pencil className="size-3.5" />
                                        {t("sidebar.nickname")}
                                        <ShortcutHint id="general.rename" />
                                    </ContextMenuItem>
                                ),
                                mayNameGroup && (
                                    <ContextMenuItem onSelect={() => setRenamingGroup(true)}>
                                        <Pencil className="size-3.5" />
                                        {t("editGroup.menu")}
                                        <ShortcutHint id="general.rename" />
                                    </ContextMenuItem>
                                ),
                                person && friends.has(person.id) && (
                                    <ContextMenuItem
                                        onSelect={() =>
                                            void removeFriend({ id: person.id, name: person.name })
                                        }
                                    >
                                        <UserMinus className="size-3.5" />
                                        {t("removeFriend.menu")}
                                    </ContextMenuItem>
                                ),
                                person && (
                                    <ContextMenuItem
                                        variant={blocked.has(person.id) ? undefined : "danger"}
                                        onSelect={async () => {
                                            const result = await runAction(
                                                () =>
                                                    blocked.has(person.id)
                                                        ? unblockPersonAction({ userId: person.id })
                                                        : blockPersonAction({ userId: person.id }),
                                                setError
                                            );
                                            if (!result?.error) refresh();
                                        }}
                                    >
                                        {blocked.has(person.id) ? (
                                            <ShieldOff className="size-3.5" />
                                        ) : (
                                            <Ban className="size-3.5" />
                                        )}
                                        {blocked.has(person.id)
                                            ? t("sidebar.unblock")
                                            : t("sidebar.block")}
                                    </ContextMenuItem>
                                )
                            ],
                            // Where it sits in the space, for whoever may
                            // arrange it.
                            [moveTo && channel.spaceId && <MoveToOptions move={moveTo} />],
                            // The channel itself, for somebody who administers
                            // the space. Deleting is below, and asked first.
                            onManage && channel.spaceId
                                ? [
                                      <ContextMenuItem onSelect={() => onManage(channel, "edit")}>
                                          <Settings2 className="size-3.5" />
                                          {t("sidebar.editChannel")}
                                      </ContextMenuItem>,
                                      // The settings, people and access rules,
                                      // under a new name. Never the messages.
                                      <ContextMenuItem
                                          onSelect={() => onManage(channel, "duplicate")}
                                      >
                                          <Copy className="size-3.5" />
                                          {t("channelMenu.duplicate")}
                                      </ContextMenuItem>,
                                      // Under the same heading as this one.
                                      <ContextMenuItem onSelect={() => onManage(channel, "create")}>
                                          <Plus className="size-3.5" />
                                          {t("channelMenu.create")}
                                      </ContextMenuItem>
                                  ]
                                : [],
                            // The way out, on its own at the bottom. Leaving a
                            // group is a decision about the conversation, made
                            // from the list where somebody is when they decide
                            // they are done with it.
                            [
                                onManage && channel.spaceId && (
                                    <ContextMenuItem
                                        variant="danger"
                                        onSelect={() => onManage(channel, "delete")}
                                    >
                                        <Trash2 className="size-3.5" />
                                        {t("channelMenu.delete")}
                                    </ContextMenuItem>
                                ),
                                group && (
                                    <ContextMenuItem
                                        variant="danger"
                                        onSelect={() => setLeaving(true)}
                                    >
                                        <LogOut className="size-3.5" />
                                        {t("sidebar.leaveThisGroup")}
                                    </ContextMenuItem>
                                )
                            ]
                        ],
                        ContextMenuSeparator
                    )}
                </ContextMenuContent>
            </ContextMenu>
            {/* Outside the menu, which closes on the item that opens this: a dialog
            mounted inside one is unmounted the moment it is asked for. */}
            {removeFriendDialog}
            <LockCodeDialog
                open={unlocking}
                onOpenChange={setUnlocking}
                title={t("lock.removeLockAsk")}
                submit={async (code) =>
                    (await patch(
                        { locked: false },
                        () =>
                            lockActions.setChannelLockedAction({
                                channelId: channel.id,
                                on: false,
                                code
                            }),
                        { toast: false }
                    )) ?? undefined
                }
            />
            {renamingGroup ? (
                <EditGroupDialog
                    channel={channel}
                    open
                    onOpenChange={setRenamingGroup}
                    onSaved={refresh}
                />
            ) : null}
            <NicknameDialog
                open={naming}
                onOpenChange={setNaming}
                person={person}
                onSaved={refresh}
            />
            {/* Mounted only while asked for: one per row, closed, would be a
                dialog per channel down the whole rail. */}
            {inviting && mayInvite && (
                <InviteDialog
                    space={space}
                    channelId={channel.private ? null : channel.id}
                    onOpenChange={(next: boolean) => !next && setInviting(false)}
                />
            )}
            {group && (
                <LeaveDialog
                    open={leaving}
                    onOpenChange={setLeaving}
                    kind="group"
                    name={channel.name}
                    error={leaving ? error : ""}
                    onLeave={async (quietly) => {
                        setError("");
                        const result = await runAction(
                            () => actions.leaveChannelAction(channel.id, quietly),
                            setError
                        );
                        // Left open on a refusal, with the reason on it: a dialog
                        // that closes and leaves you in the group is a dialog that
                        // looks like it worked.
                        if (!result || result.error) {
                            if (result?.error) setError(result.error);
                            return;
                        }
                        setLeaving(false);
                        refresh();
                        // Only when it is the room on screen. Leaving one from
                        // the list while reading another must not throw the
                        // reader out of what they were reading.
                        if (here.startsWith(`/chat/c/${channel.id}`)) router.push("/chat");
                    }}
                />
            )}
        </>
    );
}

/**
 * Right-click a heading.
 *
 * Reading and folding are anybody's, since they only change this reader's view.
 * Making, renaming and deleting are the space administrator's. Deleting a
 * heading keeps its channels: they move up to the ones under no heading.
 */
function CategoryMenuItems({
    folded,
    unread,
    onMarkRead,
    onToggle,
    onFoldAll,
    manage
}: {
    folded: boolean;
    /** Whether anything under it is unread, so "mark as read" has a point. */
    unread: boolean;
    onMarkRead: () => void;
    onToggle: () => void;
    onFoldAll: (fold: boolean) => void;
    manage: { onCreate: () => void; onRename: () => void; onDelete: () => void } | null;
}) {
    const t = useTranslations("chat");
    return (
        <>
            {joinMenuGroups(
                [
                    [
                        unread && (
                            <ContextMenuItem onSelect={onMarkRead}>
                                <CheckCheck className="size-3.5" />
                                {t("channelMenu.markRead")}
                            </ContextMenuItem>
                        )
                    ],
                    [
                        <ContextMenuItem onSelect={onToggle}>
                            <ChevronDown className={cn("size-3.5", folded && "-rotate-90")} />
                            {folded ? t("channelMenu.expand") : t("channelMenu.collapse")}
                        </ContextMenuItem>,
                        <ContextMenuItem onSelect={() => onFoldAll(true)}>
                            <ChevronsDownUp className="size-3.5" />
                            {t("channelMenu.collapseAll")}
                        </ContextMenuItem>,
                        <ContextMenuItem onSelect={() => onFoldAll(false)}>
                            <ChevronsUpDown className="size-3.5" />
                            {t("channelMenu.expandAll")}
                        </ContextMenuItem>
                    ],
                    manage
                        ? [
                              <ContextMenuItem onSelect={manage.onCreate}>
                                  <Plus className="size-3.5" />
                                  {t("channelMenu.create")}
                              </ContextMenuItem>,
                              <ContextMenuItem onSelect={manage.onRename}>
                                  <Pencil className="size-3.5" />
                                  {t("channelMenu.editCategory")}
                              </ContextMenuItem>,
                              <ContextMenuItem variant="danger" onSelect={manage.onDelete}>
                                  <Trash2 className="size-3.5" />
                                  {t("channelMenu.deleteCategory")}
                              </ContextMenuItem>
                          ]
                        : []
                ],
                ContextMenuSeparator
            )}
        </>
    );
}

function SidebarSkeleton() {
    return (
        <div className="flex flex-col gap-4 px-1 pt-1" aria-hidden="true">
            {[0, 1].map((group) => (
                <div key={group} className="flex flex-col gap-1.5">
                    <Skeleton className="h-3 w-24" />
                    {[0, 1, 2].map((row) => (
                        <Skeleton key={row} className="h-6 w-full" />
                    ))}
                </div>
            ))}
        </div>
    );
}
