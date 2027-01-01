"use client";

/**
 * The list of conversations, and whatever is open beside it.
 *
 * Two things about it are worth knowing before changing it.
 *
 * **A row says which mailbox it came from.** In a merged view the color down
 * the left of each row is the mailbox's own, the same one the rail draws beside
 * that mailbox. Without it a merged inbox is a list where nobody can tell work
 * from personal, which is the reason people keep separate tabs open instead.
 *
 * **Selection is the toolbar.** Nothing is done to a conversation by hovering
 * over it. Picking rows turns the header into what can be done to them, which is
 * one place to look rather than a row of icons that appear under the pointer and
 * cannot be reached from a keyboard.
 *
 * Actions are optimistic and roll back. Every one of them is a round trip to
 * somebody's mail server, which can be slow and can refuse, so the row moves at
 * once and comes back with a message if the server said no.
 */

import { Marked, useSearchNeedles } from "./search-marks";
import Link from "next/link";
import * as core from "@polaris/core";
import { useMail } from "./mail-shell";
import type { UnreadHandle } from "@/lib/mailbox/unread-overlay";
import { ThreadView } from "./thread-view";
import { PickFace } from "@/components/pick-face";
import { SenderFace } from "./sender-face";
import { isTouch, useLongPress } from "@/components/use-long-press";
import { MailSearch } from "./mail-search";
import { mailOptionLabel } from "./option-label";
import { useMailLayout } from "./use-mail-layout";
import { ThreadContextMenu } from "./thread-menu";
import type { DisplayFormat } from "@polaris/core";
import { RefusedMailboxes } from "./refused-notice";
import { answerSeed } from "./answering";
import { missingFolderRole, refusalOf, refusalOrFailure } from "./refusal";
import { UnsubscribeButton } from "./unsubscribe-button";
import type { MailAction } from "@/lib/mailbox/messages";
import { usePolarContext } from "@/components/polar/polar-state";
import { RelativeTime } from "@/components/relative-time";
import type { NamespaceTranslator } from "@/lib/i18n/types";
import { mailRefusalText } from "@/lib/mailbox/refusal-text";
import { useMailKeys } from "./use-mail-keys";
import { ShortcutsDialog } from "@/components/shortcuts/shortcuts-dialog";
import { goShallow, mailAddress, plainClick } from "./address";
import { useDisplayFormat } from "@/components/display-format";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import type { MailMessageView, MailThreadView } from "@/lib/mailbox/views";
import { mailPageParams, type MailPageNarrow } from "@/lib/mailbox/page-params";
import { warmSanitizer } from "./sanitize";
import { optimistically, type ThreadPatch } from "./optimistic";
import {
    beginChange,
    noteListAnswer,
    overlaysFor,
    pendingChanges,
    pendingChangesVersion,
    subscribePendingChanges,
    type PendingHandle
} from "./pending-changes";
import {
    LIST_NOT_LOADED,
    useMailList,
    useMailThread,
    warmThread,
    type MailListAnswer
} from "./use-mail-list";
import { leavesTheView, runBetween, scopeOf, MAIL_DRAG_TYPE } from "./mail-actions";
import * as droppedItems from "@/lib/polar/dropped-items";
import {
    useCallback,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
    useSyncExternalStore,
    type ComponentPropsWithRef,
    type RefObject
} from "react";
import { useBusy } from "./use-busy";
import { listWait, nextCursor } from "./list-wait";
import { closeDesktopNotice } from "@/lib/desktop-notify";
import { readMessage, warmMessage } from "./message-store";
import {
    actOnAction,
    applyLabelAction,
    blockSenderAction,
    emptyFolderAction,
    moveToFolderAction,
    snoozeAction,
    syncAllAction,
    setConversationStateAction
} from "./actions";
import {
    Archive,
    BellOff,
    Bookmark,
    Bug,
    Check,
    Clock,
    Pin,
    Columns2,
    Inbox,
    ListFilter,
    Mail,
    MailOpen,
    Paperclip,
    RefreshCw,
    ShieldCheck,
    Undo2,
    Rows3,
    Star,
    Trash2,
    Ellipsis,
    X
} from "lucide-react";
import {
    Button,
    Checkbox,
    cn,
    ConfirmDeleteDialog,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
    EmptyState,
    ScrollRow,
    Skeleton,
    useToast
} from "@polaris/ui";

/**
 * How long the pointer rests on a conversation before its body is fetched.
 *
 * Long enough that running down a list of fifty asks for nothing, short enough
 * that it is already on its way by the time somebody has decided to click. A
 * quarter of a second is roughly how long a person takes to stop moving.
 */
const WARM_AFTER_MS = 250;

/** One array rather than a new one per render, so nothing downstream re-runs on
 *  a screen with no conversation open. */
const EMPTY_MESSAGES: MailMessageView[] = [];

/** What the list is showing, so the empty state and the toolbar can say the
 *  right thing: "no mail" in an inbox and "nothing in the trash" are different
 *  sentences and lead somewhere different. */
export interface MailViewContext {
    readonly title: string;
    readonly emptyTitle: string;
    readonly emptyBody: string;
    /** Whether Archive is offered. It is not, in the folder it archives into. */
    readonly canArchive: boolean;
    /** Whether Delete means "for ever" rather than "to the trash". */
    readonly permanentDelete: boolean;
    /** Whether a conversation here can be put back where it was deleted from.
     *  The trash, and only the trash: nowhere else has a note of where its mail
     *  came from. */
    readonly restorable: boolean;
    /** Which folder this screen can empty in one go, or "" for the screens that
     *  are not a folder anybody empties. */
    readonly emptyRole: "trash" | "junk" | "";
}

/** What the address says the tab is, when it says something Polaris knows.
 *  Anything else is somebody editing a URL, and the answer to that is the whole
 *  list. */
function asCategory(value: string | null): string {
    return value && (core.MAIL_CATEGORIES as readonly string[]).includes(value) ? value : "";
}

export function MailView({
    context,
    openThreadId: openedWhenRendered,
    page: pageWhenRendered,
    categorised,
    preferences,
    fixedFilter
}: {
    context: MailViewContext;
    /** The conversation the address named when the server read it. What is open
     *  now is read from the address itself - see `opened` below - and this is
     *  only the value the first paint starts from. */
    openThreadId: string;
    /** The same, for the list: what the server made of the address. */
    page: MailPageNarrow;
    /** Whether this list is worth sorting into tabs. An inbox is; Sent is not,
     *  and neither is a search - a search is already a narrowing. */
    categorised: boolean;
    /** How this person reads mail - see `mail-prefs`. Two of the four are
     *  answered on this screen: when an opened message stops being unread, and
     *  where the reader is left after one is filed. */
    preferences: core.MailPreferences;
    /** The narrowing this screen IS, which the buttons then leave alone: the
     *  Starred list does not offer a Starred filter. */
    fixedFilter: core.MailFilter | "";
}) {
    const router = useRouter();
    /**
     * What the address says right now.
     *
     * The two props above are what the server read when it rendered this. They
     * are right for the first paint and stale a moment later, because opening a
     * conversation, choosing a tab, narrowing the list and reordering it all
     * change the address WITHOUT asking the server for the page again - which is
     * the whole of why a press on a row used to sit there, and why a press that
     * failed left a screen only a reload could fix. See `address`.
     *
     * So everything this screen can answer for itself is read from here. The
     * server still decides what it alone knows - whether there are any mailboxes,
     * and what a search should be called.
     */
    const live = useSearchParams();
    const path = usePathname();
    /**
     * Which conversation is open, and why the prop is only a fallback on one
     * route.
     *
     * On every list route `open` is a search parameter, and this screen changes
     * it without asking the server for the page again - so the address is the
     * only thing that knows. The prop is the server's reading of an OLDER
     * address, and falling back to it whenever the parameter is absent meant a
     * conversation could not be closed: anything that re-rendered the page while
     * one was open (marking it read does) baked its id into the prop, and
     * closing the pane then put it straight back. Deleting the message you were
     * reading sat there until the next render - seconds, over somebody else's
     * IMAP server - which is the bug this is.
     *
     * `/mail/t/<id>` is the exception and the reason the prop exists at all:
     * there the conversation is named by the PATH, never by a parameter, so the
     * server's reading is the only one there is. Closing from that route is a
     * real navigation to `/mail` - see `closeOpen` - which drops the prop with
     * it.
     */
    const openThreadId =
        live.get("open") ?? (path.startsWith("/mail/t/") ? openedWhenRendered : "");
    const category = categorised ? asCategory(live.get("tab")) : "";
    // A screen that IS one of the filters keeps its own narrowing whatever the
    // address says, exactly as the server decides it.
    const filter = fixedFilter || core.readMailFilter(live.get("filter"));
    const sort = core.readMailSort(live.get("sort"), preferences.sort);
    /**
     * Which list to fetch, rebuilt from that.
     *
     * `page` as it arrived is the server's reading of the same address, so on the
     * first render the two agree; after a shallow change this is the one that has
     * moved. It is the identity of the list as far as the fetch and the copy this
     * tab keeps are concerned, so reading it from the live address is what makes
     * a tab draw its own rows instead of the previous tab's.
     */
    const page = useMemo(
        () => ({
            ...pageWhenRendered,
            unreadOnly: filter === "unread",
            readOnly: filter === "read",
            starredOnly: filter === "starred",
            withAttachments: filter === "attachments",
            category,
            sort
        }),
        [pageWhenRendered, filter, category, sort]
    );
    const {
        accounts,
        accountColor,
        askFolderRole,
        composing,
        folders,
        identities,
        labels,
        nudgeUnread,
        openComposer,
        refresh,
        refreshMailbox,
        registerFiler,
        reloadLists,
        revision,
        shelf
    } = useMail();

    /**
     * Which folder a row in this list is sitting in.
     *
     * The rail draws a number per folder, so taking one off it takes knowing
     * which folder the mail was in - and a row does not carry that, because in
     * the merged views it is a different folder per mailbox. It is the folder
     * being looked at when the list is one folder, and each mailbox's folder of
     * that role when the list is a merged view of a role.
     *
     * Null for a label or a search, which span folders: no folder is named, so
     * no number is moved, and the count simply arrives with the server's answer
     * as it always did. A guess here would be a number going down on a folder
     * nothing happened in.
     */
    const listedFolder = useCallback(
        (accountId: string): string | null => {
            if (page.folderId) return page.folderId;
            if (!page.role) return null;
            return (
                folders.find((one) => one.accountId === accountId && one.role === page.role)?.id ??
                null
            );
        },
        [folders, page.folderId, page.role]
    );

    /**
     * What a set of conversations leaving unread behind means for the rail.
     *
     * A count either way: unread mail leaving a folder takes off it, and mail
     * marked unread again is handed in negative and puts the same number back.
     * Filtering on "more than nothing" here is what left marking a conversation
     * unread with a bold row and a count that disagreed with it until the server
     * answered.
     */
    const unreadNudges = useCallback(
        (rows: readonly { accountId: string; unreadCount: number }[]) =>
            rows.flatMap((row) => {
                const folderId = listedFolder(row.accountId);
                return folderId && row.unreadCount !== 0
                    ? [{ folderId, by: -row.unreadCount }]
                    : [];
            }),
        [listedFolder]
    );

    /**
     * The list, and the conversation open beside it.
     *
     * Both fetched here rather than rendered into the page. What that buys is
     * the whole reason this screen changed shape: pressing Starred draws the
     * toolbar, the tabs and the search box now, with the rows this tab already
     * had under them, and the request that confirms them lands behind that. A
     * mailbox never opened in this tab is the only case that waits, and it waits
     * behind rows shaped like rows rather than behind nothing.
     */
    const list = useMailList(page, revision, shelf);
    const firstPage = list.threads;
    const firstCursor = list.cursor;
    const opened = useMailThread(openThreadId, revision);
    const toast = useToast();
    const t = useTranslations("mail");
    const [selected, setSelected] = useState<string[]>([]);
    const [busy, startBusy] = useBusy();
    // Which row the keyboard is on. Separate from the selection on purpose: the
    // pointer and the keyboard are two ways of pointing at a row, and a keyboard
    // walk that picked every row on the way past would be unusable.
    const [onIndex, setOnIndex] = useState(0);
    /**
     * The last row picked on its own, which is where a run measured with Shift
     * starts from.
     *
     * Held as an id rather than an index because the list is redrawn from the
     * server between clicks - a sync lands, a message arrives - and an index
     * would then be pointing at a different conversation than the one somebody
     * clicked.
     */
    const [anchor, setAnchor] = useState("");
    const [helpOpen, setHelpOpen] = useState(false);
    const [blocking, setBlocking] = useState<{
        accountId: string;
        address: string;
        name: string;
    } | null>(null);
    const [layout, setLayout] = useMailLayout();

    /**
     * What the reader has just done, before the server has said so.
     *
     * Every action here is a round trip to somebody's mail server - a socket, a
     * command, a wait - and waiting for it before the row changes is what made
     * marking a message read feel broken. So the row moves now and the truth
     * arrives after: a refusal puts it back and says why, and a success is
     * simply the server agreeing with a screen that already showed it.
     *
     * How long a change is laid over what the server sends is decided by when
     * that answer was asked for, not by when it arrived - see `patched` below
     * and `pending-changes`.
     */
    /**
     * The pages fetched below the first one.
     *
     * The first page is the server's, and it is re-rendered whenever anything
     * changes - a sync, an action, a refresh. Everything under it was asked for
     * by scrolling, so it is thrown away the moment the first page is redrawn:
     * keeping it would mean a list whose top is current and whose bottom is a
     * snapshot of some earlier minute, with the same conversation in both.
     */
    const [older, setOlder] = useState<MailThreadView[]>([]);
    const [cursor, setCursor] = useState(firstCursor);
    const [loadingMore, setLoadingMore] = useState(false);
    /**
     * The last reach for the next page failed. Below a list of rows that is a
     * marker the next scroll asks through again; under nothing at all it is the
     * only thing on screen, and a skeleton that stays up because a request
     * failed is a list that never loads - so an empty list says so instead,
     * with the retry.
     */
    const [olderFailed, setOlderFailed] = useState(false);
    /**
     * The element the list scrolls in, which `MoreRows` watches inside.
     *
     * Nothing on this screen scrolls the window - the layout is exactly the
     * viewport and the panes move under it - so the window is the one root an
     * observer here must not be given. A margin only ever grows the ROOT's
     * rectangle; the target's is still clipped by every scrolling ancestor
     * between them, unexpanded. Left to default, the marker at the bottom of
     * this pane was therefore reported as in view only once it genuinely was,
     * and the whole point of the margin - asking for the next page while the
     * last one is still a screen away - never happened.
     */
    const pane = useRef<HTMLDivElement | null>(null);
    /** Which first page the older pages hang off. A page asked for under an
     *  earlier one is dropped when it lands: it can predate a delete the new
     *  first page already reflects, and appending it put the row back. */
    const olderFor = useRef(0);
    useEffect(() => {
        olderFor.current += 1;
        setOlder([]);
        setCursor(firstCursor);
        setOlderFailed(false);
    }, [firstPage, firstCursor]);

    const threads = useMemo(() => [...firstPage, ...older], [firstPage, older]);
    const openSubject = threads.find((thread) => thread.id === openThreadId)?.subject;
    usePolarContext(
        openThreadId
            ? {
                  record: {
                      kind: "mail conversation",
                      id: openThreadId,
                      name: openSubject || undefined
                  }
              }
            : null
    );

    /**
     * The conversation being read, and what is in it.
     *
     * The row comes from the list when the list has it, so everything the reader
     * has just done to that row - starred it, marked it read - is on the pane's
     * header as well; and from the conversation's own answer when it does not,
     * which is a link somebody was sent, a conversation older than this page, or
     * one that has just been filed out from under them. A name that resolves to
     * nothing is a list with nothing open beside it, and never a not-found page.
     */
    const openThread = useMemo(
        () => threads.find((thread) => thread.id === openThreadId) ?? opened.answer?.thread ?? null,
        [threads, openThreadId, opened.answer]
    );
    const openMessages = opened.answer?.messages ?? EMPTY_MESSAGES;

    /**
     * What the reader has just done, laid over every answer that could not know
     * it yet - see `pending-changes`, which holds the rule: an answer may say
     * otherwise only if it was asked for after the server confirmed the change.
     *
     * That replaced dropping the overlay whenever a new list arrived. A list is
     * not the answer to what was just done: the copy this tab or the device
     * kept, a refresh the live channel started a moment earlier and the one
     * closing the reading pane triggers were all asked for before, and on each
     * of them a message opened and left at once went back to bold, and a
     * conversation just deleted came back.
     */
    const ledgerVersion = useSyncExternalStore(
        subscribePendingChanges,
        pendingChangesVersion,
        pendingChangesVersion
    );
    const patched = useMemo(
        () => overlaysFor(pendingChanges(), list.requestedAt, Date.now(), list.key),
        // The ledger is read through its version: a change begun, settled or
        // abandoned is a new number.
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [ledgerVersion, list.requestedAt, list.key]
    );
    // And what each answer says back to it: a row taken out of this list stays
    // out until an answer asked for after the server confirmed it comes back
    // without it. Without this, a list asked for a moment after the delete -
    // while a sync pass still held the old folder - put the row back for a
    // second, until the next one dropped it again.
    useEffect(() => {
        if (list.requestedAt === 0) return;
        noteListAnswer(list.key, list.requestedAt, new Set(threads.map((thread) => thread.id)));
    }, [threads, list.key, list.requestedAt]);

    /**
     * Ask for the next page.
     *
     * Guarded on its own flag rather than on a transition, because the observer
     * below fires again while the request is in the air - a list that is still
     * short after appending is a list whose bottom is still on screen - and
     * without the guard that is the same page asked for four times.
     */
    const loadMore = useCallback(() => {
        if (!cursor || loadingMore) return;
        setLoadingMore(true);
        setOlderFailed(false);
        const under = olderFor.current;
        void (async () => {
            try {
                const response = await fetch(
                    `/api/mail/threads?${mailPageParams(page, cursor).toString()}`,
                    { cache: "no-store" }
                );
                if (!response.ok) throw new Error(LIST_NOT_LOADED);
                const outcome = (await response.json()) as MailListAnswer;
                if (under !== olderFor.current) return;
                const known = new Set([...firstPage, ...older].map((thread) => thread.id));
                const fresh = outcome.threads.filter((thread) => !known.has(thread.id));
                // Anything already on screen is dropped rather than repeated: a
                // message arriving between two pages shifts everything down by
                // one, and the row on the seam would otherwise appear twice.
                setOlder((held) => {
                    const shown = new Set(held.map((thread) => thread.id));
                    return [...held, ...fresh.filter((thread) => !shown.has(thread.id))];
                });
                setCursor(nextCursor(cursor, outcome.cursor, fresh.length));
            } catch {
                // The bottom of the list stays where it is and the observer will
                // ask again the next time it comes into view. Nothing is said
                // over rows: this was not something anybody pressed. Over no
                // rows it is said - see `olderFailed`.
                setOlderFailed(true);
            } finally {
                setLoadingMore(false);
            }
        })();
    }, [cursor, firstPage, older, loadingMore, page]);

    /** Draw a change now, until the server's answer and every list asked for
     *  before it are behind us. Settle it on a yes, abandon it on a no. */
    const patchUntilAnswered = useCallback(
        (ids: readonly string[], change: ThreadPatch): PendingHandle =>
            beginChange(ids, change, list.key),
        [list.key]
    );

    /** Whether the question about emptying this folder is on screen. */
    const [emptying, setEmptying] = useState(false);

    /** The row as the reader should see it: what the server sent, with anything
     *  they have just done laid over it. */
    const shown = useCallback(
        (thread: MailThreadView): MailThreadView => {
            const over = patched[thread.id];
            return over ? { ...thread, ...over } : thread;
        },
        [patched]
    );

    /**
     * Stop the address naming a conversation.
     *
     * Archiving, trashing or deleting drops the rows the reading pane was drawn
     * from - a move is re-fetched under the destination's own uids rather than
     * guessed at - so a moment after the action the pane is asking the server for
     * something that is not there. Left alone that took the whole screen away
     * rather than the one message; leaving it open would be a pane that says the
     * conversation is gone next to a list it is no longer in.
     *
     * `/mail/t/<id>` names the conversation in the path instead of the query and
     * has nothing to strip, so the way out of it is the list itself. Replaced
     * rather than pushed: a Back into a conversation that has been filed is a
     * step nobody wants offered.
     */
    const closeOpen = useCallback(() => {
        const url = new URL(window.location.href);
        url.searchParams.delete("open");
        if (url.pathname.startsWith("/mail/t/")) {
            // A different screen rather than a narrower one, so this one is a
            // real navigation: /mail is a page this tab may not have.
            router.replace(`/mail${url.search}`, { scroll: false });
            return;
        }
        goShallow(`${url.pathname}${url.search}`, { replace: true });
    }, [router]);

    /**
     * Go and get a conversation's body before anybody asks for it.
     *
     * Opening a message that has never been opened is a round trip to somebody
     * else's IMAP server, and that is the whole of why Polaris felt slower to
     * open mail than a webmail holding everything itself. It is also avoidable:
     * by the time somebody clicks a row they have been pointing at it for a
     * moment, and that moment is enough.
     *
     * Once per message and never again - the answer is kept on the row, so a
     * second ask would be a database read for nothing. Fired on a rest rather
     * than on every crossing, so running the pointer down a list of fifty does
     * not ask for fifty bodies.
     *
     * And one at a time. A body that is not held yet is a whole IMAP session -
     * connect, authenticate, fetch, log out - and nothing about a pointer moving
     * down a list bounds how many of those start at once: a rest every second on
     * cold mail opens one a second, each of which takes several, and the large
     * mail hosts answer a dozen simultaneous logins by locking the account out
     * of its own mailbox. So one runs, and what is waiting is a single slot
     * holding the latest - which is the only one worth having, because whatever
     * the pointer is on now is what is about to be opened.
     */
    const warmed = useRef(new Set<string>());
    const warming = useRef<ReturnType<typeof setTimeout> | null>(null);
    const wanted = useRef("");
    const fetching = useRef(false);
    const onScreen = useRef(true);
    const warmSoon = useCallback((messageId: string) => {
        wanted.current = messageId;
        if (fetching.current) return;
        fetching.current = true;
        void (async () => {
            try {
                while (onScreen.current && wanted.current) {
                    const next = wanted.current;
                    wanted.current = "";
                    if (warmed.current.has(next)) continue;
                    // Marked here rather than where it was asked for, so a row
                    // the pointer passed over and left behind is not remembered
                    // as fetched when it never was.
                    warmed.current.add(next);
                    await warmMessage(next);
                }
            } finally {
                fetching.current = false;
            }
        })();
    }, []);
    const warm = useCallback(
        (messageId: string, threadId = "") => {
            // The conversation itself as well as its newest body: opening one is
            // two requests, and warming only the body left the other one standing
            // between the press and the pane. It is a database read with no
            // mail server behind it, so it does not wait in the body's queue.
            const bodyWanted = Boolean(messageId) && !warmed.current.has(messageId);
            if (!bodyWanted && !threadId) return;
            if (warming.current) clearTimeout(warming.current);
            warming.current = setTimeout(() => {
                warming.current = null;
                warmThread(threadId, revision);
                if (bodyWanted) warmSoon(messageId);
            }, WARM_AFTER_MS);
        },
        [revision, warmSoon]
    );
    /**
     * The same, with the wait taken off.
     *
     * The wait exists so that running the pointer down a list of fifty does not
     * ask for fifty bodies. A press is not that: it is somebody having decided,
     * and it happens a moment before the navigation it starts - which is exactly
     * the moment worth spending. Without this, anybody who clicks without
     * hovering first - which is most people, most of the time - got none of the
     * head start and waited the full round trip with a spinner in front of them.
     */
    const warmNow = useCallback(
        (messageId: string, threadId = "") => {
            warmThread(threadId, revision);
            if (!messageId || warmed.current.has(messageId)) return;
            if (warming.current) {
                clearTimeout(warming.current);
                warming.current = null;
            }
            warmSoon(messageId);
        },
        [revision, warmSoon]
    );

    /**
     * The sanitizer, while the reader is still looking at the list.
     *
     * It is fetched on demand because nothing before a conversation needs it,
     * which made it the last thing the first open of a session waited for - a
     * script download after the message had already arrived. Asked for once the
     * list has had its turn, so it never competes with the rows.
     */
    useEffect(() => {
        const timer = setTimeout(warmSanitizer, 1_000);
        return () => clearTimeout(timer);
    }, []);

    // Nothing outlives the screen: a timer that fires after this list is gone,
    // or a slot drained after it, asks for a body nobody is waiting for.
    useEffect(() => {
        // Set on the way in as well as cleared on the way out: development
        // mounts every screen twice, and a flag only ever cleared would leave
        // the second mount unable to fetch anything.
        onScreen.current = true;
        return () => {
            onScreen.current = false;
            wanted.current = "";
            if (warming.current) clearTimeout(warming.current);
        };
    }, []);

    /**
     * Put the conversation back on screen after the server refused to move it.
     *
     * The other half of leaving before the answer arrives. Replaced rather than
     * pushed, like the close it undoes: a Back that walks through a conversation
     * closing and reopening is a Back nobody meant.
     */
    const openAgain = useCallback((threadId: string) => {
        goShallow(mailAddress({ open: threadId }), { replace: true });
    }, []);

    /**
     * Open the conversation under the one that is leaving.
     *
     * What somebody clearing four hundred messages actually wants: going back to
     * the list to click the row beneath the one they just archived is the job
     * done twice. Off by default, because the safe answer to "the thing you were
     * reading is gone" is the list - see `MAIL_AFTER_FILING`.
     *
     * "Under" is under the conversation being READ, not under the first row the
     * action happened to name. Filing a scattered selection while the fifth of
     * them is open would otherwise land on the row after the first, which is
     * above where the reader was and on its way out of the view as well.
     *
     * The next one is read off the rows this screen is already showing, skipping
     * everything the same action took with it: archiving a selection of ten must
     * not open the second of the ten. Nothing left below is the end of the list,
     * and the end of the list is the list.
     */
    const openNext = useCallback(
        (leaving: readonly string[]) => {
            const rows = threads.map((thread) => thread.id);
            const from = openThread ? rows.indexOf(openThread.id) : -1;
            const next =
                from < 0 ? undefined : rows.slice(from + 1).find((id) => !leaving.includes(id));
            if (!next) {
                closeOpen();
                return;
            }
            openAgain(next);
        },
        [closeOpen, openAgain, openThread, threads]
    );

    /** The conversations an action was aimed at, from the messages it named. */
    const threadsOf = useCallback(
        (messageIds: readonly string[]) =>
            threads
                .filter((thread) => messageIds.includes(thread.leadMessageId))
                .map((thread) => thread.id),
        [threads]
    );

    // The lead message of each selected conversation. Every action here is
    // against messages rather than conversations, because a conversation lives
    // in two folders at once and archiving "the conversation" would be a promise
    // about mail this view is not showing.
    const selectedMessageIds = useMemo(
        () =>
            threads
                .filter((thread) => selected.includes(thread.id))
                .map((thread) => thread.leadMessageId)
                .filter(Boolean),
        [threads, selected]
    );

    /**
     * A conversation stops being unread the moment it is OPENED.
     *
     * It used to stop when its body finished arriving, because the mark lived on
     * the message rows inside the reading pane and there are no rows until the
     * conversation has been fetched. Opening one and going back before that
     * landed - which is most of what triaging a mailbox is - left it bold, and
     * "I opened it and it did not go read" is how that was reported.
     *
     * So it is marked from here, off the row the list already holds, in the same
     * breath as the address changes. The pane still marks anything opened inside
     * it: an older message somebody expands by hand is a message they have read,
     * and `delay` waits on purpose. What this covers is the conversation itself.
     *
     * The whole conversation, not its newest message - see `scopeOf`.
     */
    const [readOnOpen, setReadOnOpen] = useState("");
    // Whatever was marked belonged to the conversation that was open. Declared
    // above the effect that marks, so on a change the two run in that order.
    useEffect(() => setReadOnOpen(""), [openThreadId]);
    useEffect(() => {
        if (preferences.markRead !== "open" || !openThread) return;
        const row = shown(openThread);
        // Nothing to mark, already marked, or a conversation with no message to
        // name it by - a row still being fetched.
        if (readOnOpen === row.id || row.unreadCount === 0 || !row.leadMessageId) return;
        setReadOnOpen(row.id);
        // And the notice the system drew about it, if it drew one. A message
        // that has been opened is not something to go on telling somebody about,
        // and a browser keeps a notice on screen until it is taken back.
        closeDesktopNotice(`mail:${row.id}`);
        // The row and the rail both stop saying unread now. The mail server is
        // told in the same breath and nobody waits on it: a refusal leaves the
        // message unread, which is the truth, and the next list brings the bold
        // row back on its own.
        const counts = nudgeUnread(unreadNudges([row]), [row.id]);
        const pending = patchUntilAnswered([row.id], { unreadCount: 0 });
        // Carried on past this conversation closing - leaving at once is most of
        // what triaging is - and the list read again once the server has it, so
        // a list asked for in the meantime cannot put the bold row back.
        void actOnAction({
            messageIds: [row.leadMessageId],
            action: "read",
            scope: "conversation"
        }).then(
            (outcome) => {
                if (refusalOf(outcome)) {
                    pending.abandon();
                    counts.abandon();
                    return;
                }
                pending.settle();
                counts.settle();
                refreshMailbox();
            },
            () => {
                pending.abandon();
                counts.abandon();
            }
        );
    }, [
        nudgeUnread,
        openThread,
        patchUntilAnswered,
        preferences.markRead,
        readOnOpen,
        refreshMailbox,
        shown,
        unreadNudges
    ]);

    const act = useCallback(
        (action: MailAction, messageIds: readonly string[], announce: string) => {
            if (messageIds.length === 0) return;
            const aimed = threadsOf(messageIds);
            const ahead = optimistically(action);
            // The row moves now. A mail server is slow enough that waiting for it
            // reads as the screen having ignored the click.
            const pending = ahead ? patchUntilAnswered(aimed, ahead) : null;
            // And so does the number in the rail beside it. Measured off what
            // the reader can already see rather than off the server's last word,
            // so marking an already-read conversation read again takes nothing
            // off - the row had stopped being bold, and the count has to agree
            // with the row or the screen is arguing with itself.
            const aimedRows = aimed.flatMap((id) => {
                const row = threads.find((thread) => thread.id === id);
                return row ? [shown(row)] : [];
            });
            // Every count outside the list moves with it, on one handle: the
            // rail, the badges, the bell. Answered below with the rows.
            let counts: UnreadHandle | null = null;
            if (action === "read" || leavesTheView(action)) {
                // Read, archived, binned: dealt with, whichever it was, so the
                // notice about it goes with the row - the system's and the bell's.
                for (const id of aimed) closeDesktopNotice(`mail:${id}`);
                counts = nudgeUnread(unreadNudges(aimedRows), aimed);
            } else if (action === "unread") {
                counts = nudgeUnread(
                    unreadNudges(
                        aimedRows.map((row) => ({
                            accountId: row.accountId,
                            unreadCount: -(row.messageCount - row.unreadCount)
                        }))
                    )
                );
            }
            // And the conversation being read closes now, for the same reason and
            // more so: the row it came from is already gone from the list behind
            // it, so waiting left somebody looking at a message that had been
            // filed, in a list that no longer had it, for as long as their mail
            // server took to answer.
            const leaving =
                leavesTheView(action) && openThread !== null && aimed.includes(openThread.id);
            const reopen = leaving ? openThread.id : "";
            if (leaving) {
                if (preferences.afterFiling === "next") openNext(aimed);
                else closeOpen();
            }
            // The selection goes with the press as well: the rows have already
            // changed, and a toolbar still saying "3 picked" over them, every
            // button grayed out, read as the action waiting on the server. It
            // comes back with the rows on a refusal.
            const picked = selected;
            setSelected([]);
            const putBack = () => {
                pending?.abandon();
                counts?.abandon();
                if (reopen) openAgain(reopen);
                setSelected((held) => (held.length === 0 ? picked : held));
            };

            startBusy(async () => {
                const outcome = await actOnAction({
                    messageIds: [...messageIds],
                    action,
                    scope: scopeOf(action)
                }).catch((caught: unknown) => {
                    // Nothing answered. Everything goes back, and it is said: a
                    // row quietly returning looks like the press never landed.
                    console.error("polaris: a mail action failed:", caught);
                    return null;
                });
                if (!outcome) {
                    putBack();
                    toast.show({ title: t("list.changeFailed") });
                    return;
                }
                // This mailbox has no folder for what was asked. Ask which one it
                // is and do the action again once it is settled, so the answer
                // costs one question rather than the action being lost.
                const missing = missingFolderRole(outcome);
                if (missing) {
                    putBack();
                    askFolderRole(missing, () => act(action, messageIds, announce));
                    return;
                }
                const said = refusalOf(outcome);
                if (said) {
                    // Put it back, both halves of it. A screen that kept showing
                    // the change after the server refused it would be lying about
                    // somebody's mail - and a reader taken out of a conversation
                    // that was never filed has to be put back in it.
                    putBack();
                    toast.show({ title: said });
                    return;
                }
                counts?.settle();
                // Done. A flag the server has now written stops being carried:
                // what comes back next says it too, and holding it past that is
                // the screen disagreeing with the mailbox for ever.
                //
                // A conversation that LEFT is the exception and keeps its
                // overlay. The list on screen was fetched before this happened
                // and still has the row in it - the effect on `threads` above is
                // what lets it go, the first time a list comes back without it.
                pending?.settle();
                toast.show({ title: announce });
                // Done from the list, but it may have been aimed at whatever is
                // open beside it - the conversation's own row, or the whole
                // selection with it in.
                //
                // One of the two, never both, and which one changed when the
                // list stopped being the server's.
                //
                // Closing the pane is a navigation, and asking the router to
                // refresh in the same breath is a second fetch racing it - the
                // navigation is the one that loses, which left the address still
                // naming a conversation that had been deleted. That is still
                // true. What is no longer true is that the navigation re-reads
                // the list: the list is fetched by the browser against the
                // narrowing, and dropping `?open=` does not change the
                // narrowing, so nothing was re-read at all and the row somebody
                // had just deleted sat there until they reloaded the page.
                //
                // So the data is pulled either way; only the router is left
                // alone on the path that is already navigating.
                if (leaving) {
                    reloadLists();
                    return;
                }
                refreshMailbox();
            });
        },
        [
            askFolderRole,
            closeOpen,
            nudgeUnread,
            openAgain,
            openNext,
            openThread,
            patchUntilAnswered,
            preferences.afterFiling,
            refreshMailbox,
            reloadLists,
            selected,
            shown,
            t,
            threads,
            threadsOf,
            toast,
            unreadNudges
        ]
    );

    /**
     * File conversations into the folder somebody dropped them on.
     *
     * The rail owns the folder that was dropped on and this owns the rows, so
     * the drop arrives here through the shell - see `registerFiler` below. What
     * happens then is what happens for every other action on this screen: the
     * rows go now, the counts in the rail go with them, and both come back if
     * the mail server refuses.
     *
     * Dropping into the folder already being looked at is the one case that
     * moves nothing on screen. The mail is still filed - a conversation can sit
     * in several folders, and a merged view is showing more than this one - but
     * hiding the rows would be the list claiming the mail had left a folder it
     * has this moment arrived in.
     */
    const fileMail = useCallback(
        (folderId: string, folderName: string, messageIds: readonly string[]) => {
            if (messageIds.length === 0) return;
            const aimed = threadsOf(messageIds);
            const leaves = page.folderId !== folderId;
            // The rows move now. A mail server is slow enough that waiting for
            // it reads as the drop having been ignored - and a drop that looks
            // ignored is one somebody does again.
            const pending = leaves ? patchUntilAnswered(aimed, { gone: true }) : null;

            const aimedRows = aimed.flatMap((id) => {
                const row = threads.find((thread) => thread.id === id);
                return row ? [shown(row)] : [];
            });
            let counts: UnreadHandle | null = null;
            if (leaves) {
                // Filed is dealt with, whichever folder it went to, so the
                // notice about it goes with the row - the system's and the bell's.
                for (const id of aimed) closeDesktopNotice(`mail:${id}`);
                counts = nudgeUnread(unreadNudges(aimedRows), aimed);
            }

            // And the conversation being read closes, for the reason `act` gives:
            // the row behind it has already gone, so leaving it open is somebody
            // looking at a message that is no longer in the list it came from.
            const leaving = leaves && openThread !== null && aimed.includes(openThread.id);
            const reopen = leaving ? openThread.id : "";
            if (leaving) {
                if (preferences.afterFiling === "next") openNext(aimed);
                else closeOpen();
            }

            const picked = selected;
            setSelected([]);
            const putBack = () => {
                pending?.abandon();
                counts?.abandon();
                if (reopen) openAgain(reopen);
                setSelected((held) => (held.length === 0 ? picked : held));
            };

            startBusy(async () => {
                const outcome = await moveToFolderAction({
                    folderId,
                    messageIds: [...messageIds],
                    scope: "folder"
                }).catch((caught: unknown) => {
                    console.error("polaris: filing mail failed:", caught);
                    return null;
                });
                const said = outcome ? refusalOf(outcome) : t("list.changeFailed");
                if (said) {
                    // Both halves back: the rows, and the reader who was taken
                    // out of a conversation that was never actually filed.
                    putBack();
                    toast.show({ title: said });
                    return;
                }
                // A conversation that LEFT keeps its overlay: the list on screen
                // was fetched before this and still holds the row, so it is let
                // go the first time a list comes back without it.
                pending?.settle();
                counts?.settle();
                toast.show({
                    title: t("shell.moved", { count: messageIds.length, folder: folderName })
                });
                if (leaving) {
                    reloadLists();
                    return;
                }
                refreshMailbox();
            });
        },
        [
            closeOpen,
            nudgeUnread,
            openAgain,
            openNext,
            openThread,
            page.folderId,
            patchUntilAnswered,
            preferences.afterFiling,
            refreshMailbox,
            reloadLists,
            selected,
            shown,
            t,
            threads,
            threadsOf,
            toast,
            unreadNudges
        ]
    );

    /**
     * Do the filing for as long as this list is on screen.
     *
     * Handed back on the way out, so a drop onto the rail from a screen with no
     * list is never answered by a list that has gone - which would lay an
     * overlay over rows nothing is drawing and announce a move nobody can see.
     * The shell files it plainly instead.
     */
    useEffect(() => {
        registerFiler(fileMail);
        return () => registerFiler(null);
    }, [fileMail, registerFiler]);

    /**
     * Pin a conversation to the top, or mute it - or undo either.
     *
     * The row changes now and changes back if the server refuses, like every
     * other action here. Neither goes near the mail server, so the wait is one
     * database write; the overlay is still what makes the click feel answered.
     */
    const setConversation = useCallback(
        (
            messageIds: readonly string[],
            state: { pinned?: boolean; muted?: boolean },
            announce: string
        ) => {
            if (messageIds.length === 0) return;
            const pending = patchUntilAnswered(threadsOf(messageIds), state);
            const picked = selected;
            setSelected([]);
            startBusy(async () => {
                const said = await refusalOrFailure(
                    setConversationStateAction({ messageIds: [...messageIds], ...state }),
                    t("list.changeFailed")
                );
                if (said) {
                    pending.abandon();
                    setSelected((held) => (held.length === 0 ? picked : held));
                    toast.show({ title: said });
                    return;
                }
                pending.settle();
                toast.show({ title: announce });
                refreshMailbox();
            });
        },
        [patchUntilAnswered, refreshMailbox, selected, t, threadsOf, toast]
    );

    /**
     * Put conversations away until later.
     *
     * Out of the list now, with the unread they carried, the way filing them
     * is: a snoozed conversation is not in this folder until it wakes. Back,
     * counts and all, if the server refuses.
     */
    const snooze = useCallback(
        (messageIds: readonly string[], until: Date) => {
            if (messageIds.length === 0) return;
            const aimed = threadsOf(messageIds);
            const aimedRows = aimed.flatMap((id) => {
                const row = threads.find((thread) => thread.id === id);
                return row ? [shown(row)] : [];
            });
            const pending = patchUntilAnswered(aimed, { gone: true });
            const counts = nudgeUnread(unreadNudges(aimedRows), aimed);
            const leaving = openThread !== null && aimed.includes(openThread.id);
            const reopen = leaving ? openThread.id : "";
            if (leaving) {
                if (preferences.afterFiling === "next") openNext(aimed);
                else closeOpen();
            }
            const picked = selected;
            setSelected([]);
            startBusy(async () => {
                const said = await refusalOrFailure(
                    snoozeAction({ messageIds: [...messageIds], until }),
                    t("list.changeFailed")
                );
                if (said) {
                    pending.abandon();
                    counts.abandon();
                    if (reopen) openAgain(reopen);
                    setSelected((held) => (held.length === 0 ? picked : held));
                    toast.show({ title: said });
                    return;
                }
                // Kept until a list comes back without the rows - see `act`.
                pending.settle();
                counts.settle();
                if (leaving) {
                    reloadLists();
                    return;
                }
                refreshMailbox();
            });
        },
        [
            closeOpen,
            nudgeUnread,
            openAgain,
            openNext,
            openThread,
            patchUntilAnswered,
            preferences.afterFiling,
            refreshMailbox,
            reloadLists,
            selected,
            shown,
            t,
            threads,
            threadsOf,
            toast,
            unreadNudges
        ]
    );

    const onRow = threads[Math.min(onIndex, threads.length - 1)] ?? null;

    // The keyboard's own pointer. Somebody arrowing down a list is deciding what
    // to open exactly as somebody hovering is, and the wait afterwards is the
    // same wait.
    useEffect(() => {
        if (onRow?.leadMessageId) warm(onRow.leadMessageId, onRow.id);
    }, [onRow?.leadMessageId, onRow?.id, warm]);

    /**
     * The conversations either side of the one being read.
     *
     * Reading a mailbox is mostly going to the next one - by arrow, by filing
     * this one, by "open the next" - so those two are fetched while this one is
     * being read, and the step costs nothing. The next one's body as well, through
     * the same one-at-a-time queue a pointer uses; the previous one has usually
     * just been read.
     */
    useEffect(() => {
        if (!openThreadId) return;
        const at = threads.findIndex((thread) => thread.id === openThreadId);
        if (at < 0) return;
        const next = threads[at + 1];
        const previous = threads[at - 1];
        if (previous) warmThread(previous.id, revision);
        if (next) warm(next.leadMessageId, next.id);
    }, [openThreadId, threads, warm, revision]);
    const rowMessageIds = onRow ? [onRow.leadMessageId].filter(Boolean) : [];

    /**
     * The list's keys stand down entirely while the composer is open.
     *
     * Guarding on "is something being typed into" is not enough: the composer is
     * a surface of its own, and a key pressed anywhere in it - a button, the
     * toolbar, the gap between fields - belongs to it. Enter reaching the list
     * from the recipient box opened whichever conversation the list's cursor
     * happened to be on, in the middle of somebody typing an address.
     */
    /** The conversation a key that answers means: the one being read if there
     *  is one, otherwise the one the keyboard is on. */
    const answeredId = (openThread ?? onRow)?.leadMessageId ?? "";
    useMailKeys(
        composing
            ? {}
            : {
                  compose: () => openComposer({}),
                  reply: () => answer("reply", answeredId),
                  replyAll: () => answer("reply-all", answeredId),
                  forward: () => answer("forward", answeredId),
                  important: () => {
                      if (!onRow) return;
                      act(
                          shown(onRow).important ? "unimportant" : "important",
                          rowMessageIds,
                          shown(onRow).important
                              ? t("thread.announce.unimportant")
                              : t("thread.announce.important")
                      );
                  },
                  pin: () => {
                      if (!onRow) return;
                      const pinned = shown(onRow).pinned;
                      setConversation(
                          rowMessageIds,
                          { pinned: !pinned },
                          pinned ? t("thread.announce.unpinned") : t("thread.announce.pinned")
                      );
                  },
                  mute: () => {
                      if (!onRow) return;
                      const muted = shown(onRow).muted;
                      setConversation(
                          rowMessageIds,
                          { muted: !muted },
                          muted ? "Unmuted." : "Muted. New messages in it will not be announced."
                      );
                  },
                  help: () => setHelpOpen((held) => !held),
                  next: () =>
                      setOnIndex((held) => Math.min(held + 1, Math.max(0, threads.length - 1))),
                  previous: () => setOnIndex((held) => Math.max(0, held - 1)),
                  open: () => {
                      if (onRow) goShallow(mailAddress({ open: onRow.id }));
                  },
                  back: () => {
                      // Through `closeOpen` rather than by stripping the
                      // parameter here: on `/mail/t/<id>` there is no parameter
                      // to strip and the key did nothing at all.
                      if (openThread) closeOpen();
                  },
                  archive: () => {
                      if (context.canArchive)
                          act("archive", rowMessageIds, t("thread.announce.archived"));
                  },
                  trash: () =>
                      act(
                          context.permanentDelete ? "delete" : "trash",
                          rowMessageIds,
                          context.permanentDelete
                              ? t("thread.announce.deleted")
                              : t("thread.announce.trashed")
                      ),
                  // In the spam folder the same key answers "not spam", as the
                  // buttons there do, rather than filing it where it already is.
                  junk: () =>
                      context.emptyRole === "junk"
                          ? act("not-junk", rowMessageIds, t("thread.announce.notJunk"))
                          : act("junk", rowMessageIds, t("thread.announce.junk")),
                  star: () => {
                      if (!onRow) return;
                      act(
                          onRow.starred ? "unstar" : "star",
                          rowMessageIds,
                          onRow.starred
                              ? t("thread.announce.unstarred")
                              : t("thread.announce.starred")
                      );
                  },
                  markUnread: () => act("unread", rowMessageIds, t("thread.announce.unread")),
                  search: () => {
                      const box = document.querySelector<HTMLInputElement>(SEARCH_BOX);
                      box?.focus();
                  },
                  refresh: () =>
                      startBusy(async () => {
                          await syncAllAction(shelf);
                          refresh();
                      }),
                  selectAll: () => {
                      setSelected(threads.map((thread) => thread.id));
                      setAnchor(threads[0]?.id ?? "");
                  },
                  // Answers whether it had anything to let go of, so Escape falls through
                  // to closing the conversation when nothing is picked.
                  clearSelection: () => {
                      if (selected.length === 0) return false;
                      setSelected([]);
                      setAnchor("");
                      return true;
                  }
              }
    );

    const label = useCallback(
        (labelId: string, messageIds: readonly string[]) => {
            if (messageIds.length === 0) return;
            const chosen = labels.find((one) => one.id === labelId);
            // The chip goes on each row now, beside the labels that row already
            // has - a change per row, because no two rows hold the same ones.
            const pending = chosen
                ? threadsOf(messageIds).flatMap((id) => {
                      const row = threads.find((thread) => thread.id === id);
                      if (!row) return [];
                      const held = shown(row).labels;
                      if (held.some((one) => one.id === labelId)) return [];
                      return [patchUntilAnswered([id], { labels: [...held, chosen] })];
                  })
                : [];
            startBusy(async () => {
                const said = await refusalOrFailure(
                    applyLabelAction({ labelId, messageIds: [...messageIds], applied: true }),
                    t("list.changeFailed")
                );
                if (said) {
                    for (const one of pending) one.abandon();
                    toast.show({ title: said });
                    return;
                }
                for (const one of pending) one.settle();
                refreshMailbox();
            });
        },
        [labels, patchUntilAnswered, refreshMailbox, shown, t, threads, threadsOf, toast]
    );

    /**
     * Every address that is the reader's own.
     *
     * A conversation's participants include whoever it was addressed to, and in
     * an inbox that is always the person looking at it. Printing their own name
     * in the sender column of every row is a column of noise: no mail client
     * does it, because the one thing a reader already knows about their inbox is
     * that it is theirs. The mailboxes and every address they may send as, so an
     * alias is recognized as them too.
     */
    const mine = useMemo(() => {
        const held = new Set<string>();
        for (const account of accounts) {
            held.add(account.address.trim().toLowerCase());
            for (const identity of identities[account.id] ?? []) {
                held.add(identity.address.trim().toLowerCase());
            }
        }
        return held;
    }, [accounts, identities]);

    /**
     * Pick a row the way every list of anything is picked.
     *
     * A plain click on the box adds or removes the one row. Shift takes the run
     * between the last one picked on its own and this one, which is the whole
     * reason anybody selects with a keyboard hand on the shift key: fifty
     * newsletters in one gesture rather than fifty clicks. The run is added to
     * what is already picked rather than replacing it, so two runs can be
     * gathered - and it is added rather than toggled, or dragging back over a
     * run would unpick what was just picked.
     */
    const pick = useCallback(
        (threadId: string, wanted: boolean, run: boolean) => {
            if (!run || !anchor) {
                setAnchor(threadId);
                setSelected((held) =>
                    wanted
                        ? [...new Set([...held, threadId])]
                        : held.filter((id) => id !== threadId)
                );
                return;
            }
            const between = runBetween(
                threads.map((thread) => thread.id),
                anchor,
                threadId
            );
            setSelected((held) => [...new Set([...held, ...between])]);
        },
        [anchor, threads]
    );

    /**
     * Reply, reply to everybody, or forward - from the list, without opening the
     * conversation first.
     *
     * The body is fetched before the composer opens rather than after, because a
     * reply whose quote arrives a second later is one somebody has already
     * started typing above the wrong place. The plain text, never the HTML:
     * quoting markup into a reply is how a thread turns into nested tables.
     */
    const answer = useCallback(
        (kind: "reply" | "reply-all" | "forward", messageId: string) => {
            if (!messageId) return;
            startBusy(async () => {
                const opened = await readMessage(messageId).catch((caught: unknown) => {
                    toast.show({
                        title:
                            caught instanceof Error && caught.message
                                ? mailRefusalText(t, caught.message)
                                : t("thread.openFailed")
                    });
                    return null;
                });
                if (!opened) return;
                const envelope = opened.envelope;
                const quoted = opened.readable.text;
                openComposer(
                    answerSeed(
                        kind,
                        envelope,
                        accounts.map((account) => account.address),
                        quoted
                    )
                );
            });
        },
        [accounts, openComposer, toast, t]
    );

    /**
     * Refuse a sender.
     *
     * Confirmed first, because it is the one action here that acts on every
     * message somebody will ever get from an address rather than on the one in
     * front of them - and because what it does is throw mail away.
     */
    const block = useCallback((accountId: string, address: string, name = "") => {
        if (!address) return;
        setBlocking({ accountId, address, name });
    }, []);

    /**
     * What a drag is carrying.
     *
     * Whatever is selected when the drag starts, or the one row under the
     * pointer when nothing is. That is what every file manager does and what
     * anybody dragging a row expects: dragging one of five picked rows moves the
     * five, and dragging an unpicked row moves that one and leaves the selection
     * alone.
     */
    const dragging = useCallback(
        (thread: MailThreadView): string[] => {
            if (selected.includes(thread.id) && selectedMessageIds.length > 0)
                return selectedMessageIds;
            return [thread.leadMessageId].filter(Boolean);
        },
        [selected, selectedMessageIds]
    );

    /**
     * Whether the mail is on its way rather than absent.
     *
     * A mailbox connected a moment ago has its folder list and every folder's
     * count - those come from one LIST on the first pass - and none of the
     * messages, which arrive folder by folder over the minutes after. In between,
     * a list drawn from what Polaris holds is empty, and it said so: "Inbox is
     * empty", beside a rail saying the inbox held four thousand.
     *
     * The server's own count is the answer. It is on the folder row, it is right
     * before a single envelope has been read, and a folder that says it holds
     * mail while this list holds none of it is a first sync in progress and
     * nothing else.
     *
     * Only for the plain view of a folder. A search, a tab or a filter has every
     * right to come back empty out of a folder that is full, and saying "still
     * fetching" over one of those would be an excuse rather than a fact.
     */
    const feeding = useMemo(
        () =>
            folders.filter(
                (folder) =>
                    (!page.accountId || folder.accountId === page.accountId) &&
                    (page.folderId
                        ? folder.id === page.folderId
                        : page.role
                          ? folder.role === page.role
                          : false)
            ),
        [folders, page.accountId, page.folderId, page.role]
    );
    const narrowed = Boolean(page.query) || filter !== "" || category !== "";
    // And only while something is still on its way: a mailbox feeding the list
    // has not finished its first pass yet (the rail says so when it has), or the
    // server still says there is more to bring down - the cursor is its word
    // that the folder holds mail this list does not have, and `MoreRows` under
    // the skeleton is what goes and gets it. Once both have answered, an empty
    // list is an empty list: the count alone kept this skeleton up for ever
    // over a mailbox whose mail Polaris could not bring down.
    const { failed: listFailed, fetching: stillFetching } = listWait({
        narrowed,
        shown: threads.length,
        feeding,
        accounts,
        cursor,
        olderFailed,
        listFailed: list.failed
    });

    const allPicked = threads.length > 0 && selected.length === threads.length;
    /**
     * Whether the screen is split, which is not quite "there is a conversation".
     *
     * A conversation named in the address is being fetched before it is a row, so
     * the panes have to take their reading shape the moment it is asked for
     * rather than the moment it arrives - otherwise opening one moves the list
     * twice, once to nothing and once to narrow. A name that turns out to be
     * nothing puts it back, which is the same screen as never having asked.
     */
    const reading = Boolean(openThreadId) && (opened.loading || openThread !== null);

    // A list that is hidden while a message is read (a phone, or the full
    // layout) loses its scroll position with its box. Kept when the message
    // opens and put back before the list is painted again, so Back returns to the
    // row that was being looked at rather than to the top.
    const listScroll = useRef(0);
    const wasReading = useRef(false);
    useLayoutEffect(() => {
        if (reading === wasReading.current) return;
        wasReading.current = reading;
        if (reading) return;
        if (pane.current) pane.current.scrollTop = listScroll.current;
    }, [reading]);
    useEffect(() => {
        const box = pane.current;
        if (!box) return;
        const keep = () => {
            listScroll.current = box.scrollTop;
        };
        box.addEventListener("scroll", keep, { passive: true });
        return () => box.removeEventListener("scroll", keep);
    }, []);

    /**
     * The menu a right click opens on a row, opened on the first row picked -
     * for a phone, which has no right click and whose held finger picks.
     */
    const moreFor = (from: HTMLElement) => {
        let row: Element | null = null;
        for (const id of selected) {
            row = document.querySelector(`[data-thread-row="${CSS.escape(id)}"]`);
            if (row) break;
        }
        if (!row) return;
        const at = from.getBoundingClientRect();
        row.dispatchEvent(
            new MouseEvent("contextmenu", {
                bubbles: true,
                cancelable: true,
                clientX: at.left + at.width / 2,
                clientY: at.top
            })
        );
    };

    /** What can be done to the rows picked: in the header on a wide screen,
     *  and in a bar over the bottom of the list on a phone. */
    const bulkActions = (
        <>
            {context.canArchive ? (
                <Button
                    variant="ghost"
                    size="icon"
                    aria-label={t("view.archive")}
                    title={t("view.archive")}
                    disabled={busy}
                    onClick={() =>
                        act("archive", selectedMessageIds, t("thread.announce.archived"))
                    }
                >
                    <Archive className="size-4 shrink-0" aria-hidden />
                </Button>
            ) : null}
            <Button
                variant="ghost"
                size="icon"
                aria-label={t("list.markRead")}
                title={t("list.markRead")}
                disabled={busy}
                onClick={() => act("read", selectedMessageIds, t("thread.announce.read"))}
            >
                <MailOpen className="size-4 shrink-0" aria-hidden />
            </Button>
            <Button
                variant="ghost"
                size="icon"
                aria-label={t("view.markUnread")}
                title={t("view.markUnread")}
                disabled={busy}
                onClick={() => act("unread", selectedMessageIds, t("thread.announce.unread"))}
            >
                <Mail className="size-4 shrink-0" aria-hidden />
            </Button>
            <Button
                variant="ghost"
                size="icon"
                aria-label={t("list.snoozeTomorrow")}
                title={t("list.snoozeTomorrow")}
                disabled={busy}
                onClick={() => snooze(selectedMessageIds, tomorrowMorning())}
            >
                <Clock className="size-4 shrink-0" aria-hidden />
            </Button>
            {context.restorable ? (
                <Button
                    variant="ghost"
                    size="icon"
                    aria-label={t("view.restore")}
                    title={t("view.restore")}
                    disabled={busy}
                    onClick={() =>
                        act("restore", selectedMessageIds, t("thread.announce.restored"))
                    }
                >
                    <Undo2 className="size-4 shrink-0" aria-hidden />
                </Button>
            ) : context.emptyRole === "junk" ? (
                <Button
                    variant="ghost"
                    size="icon"
                    aria-label={t("list.notJunk")}
                    title={t("list.notJunk")}
                    disabled={busy}
                    onClick={() =>
                        act("not-junk", selectedMessageIds, t("thread.announce.notJunk"))
                    }
                >
                    <ShieldCheck className="size-4 shrink-0" aria-hidden />
                </Button>
            ) : (
                <Button
                    variant="ghost"
                    size="icon"
                    aria-label={t("list.junk")}
                    title={t("list.junk")}
                    disabled={busy}
                    onClick={() => act("junk", selectedMessageIds, t("thread.announce.junk"))}
                >
                    <Bug className="size-4 shrink-0" aria-hidden />
                </Button>
            )}
            <Button
                variant="ghost"
                size="icon"
                aria-label={context.permanentDelete ? t("view.deleteForever") : t("view.trash")}
                title={context.permanentDelete ? t("view.deleteForever") : t("view.trash")}
                disabled={busy}
                onClick={() =>
                    act(
                        context.permanentDelete ? "delete" : "trash",
                        selectedMessageIds,
                        context.permanentDelete
                            ? t("thread.announce.deleted")
                            : t("thread.announce.trashed")
                    )
                }
            >
                <Trash2 className="size-4 shrink-0" aria-hidden />
            </Button>
            <Button
                variant="ghost"
                size="icon"
                aria-label={t("list.moreActions")}
                title={t("list.moreActions")}
                disabled={busy}
                onClick={(event) => moreFor(event.currentTarget)}
            >
                <Ellipsis className="size-4 shrink-0" aria-hidden />
            </Button>
        </>
    );

    return (
        <div className="flex h-full min-h-0">
            <section
                className={cn(
                    // `min-h-0` is what keeps the two panes scrolling apart.
                    // A flex item's floor is its content, so without it the
                    // `overflow-y-auto` inside never gets shorter than the list
                    // and the scroll escapes to whatever contains both - which
                    // is one scrollbar moving the message and the list together.
                    "relative flex min-h-0 min-w-0 flex-col",
                    // Two shapes, and which one is a decision its reader makes.
                    //
                    // `split` keeps a narrow list beside the conversation, which
                    // is what somebody triaging a hundred messages wants. `full`
                    // gives the list the whole width and hands the whole width to
                    // the message once one is open, which is what somebody who
                    // reads one message at a time wants. Neither is right for
                    // both, which is why this is not a constant.
                    //
                    // In `split` the list is the same width the whole time. It
                    // used to take the screen until something was opened and then
                    // snap to a fifth of it, so choosing the reading pane meant
                    // watching the list jump every time you came back to an empty
                    // one - a column that changes width is a column nobody can
                    // learn to read. Narrow only where there is room for the pane
                    // beside it; a phone gets the list and then the message.
                    layout === "split"
                        ? reading
                            ? "hidden w-80 shrink-0 border-e border-border lg:flex"
                            : "flex flex-1 lg:w-80 lg:flex-none lg:shrink-0 lg:border-e lg:border-border"
                        : reading
                          ? "hidden"
                          : "flex flex-1"
                )}
                aria-label={context.title}
            >
                <header className="flex shrink-0 flex-col gap-2 border-b border-border px-3 py-2">
                    <div className="flex items-center gap-2">
                        {selected.length === 0 ? (
                            <Checkbox
                                checked={allPicked}
                                aria-label={
                                    allPicked ? t("list.clearSelection") : t("keys.selectAll")
                                }
                                onChange={(event) =>
                                    setSelected(
                                        event.target.checked
                                            ? threads.map((thread) => thread.id)
                                            : []
                                    )
                                }
                            />
                        ) : (
                            // Picking is a mode, and this is its way out - the
                            // same as unpicking the last row.
                            <Button
                                variant="ghost"
                                size="icon"
                                className="-ms-1.5 shrink-0"
                                aria-label={t("list.clearSelection")}
                                title={t("list.clearSelection")}
                                onClick={() => setSelected([])}
                            >
                                <X className="size-4 shrink-0" aria-hidden />
                            </Button>
                        )}
                        {selected.length === 0 ? (
                            <>
                                <h1
                                    className="min-w-0 flex-1 truncate text-[17px] font-semibold tracking-tight"
                                    title={context.title}
                                >
                                    {context.title}
                                </h1>
                                <Button
                                    variant="ghost"
                                    size="icon"
                                    aria-label={
                                        layout === "split" ? t("list.oneAtATime") : t("list.split")
                                    }
                                    title={
                                        layout === "split" ? t("list.oneAtATime") : t("list.split")
                                    }
                                    onClick={() => setLayout(layout === "split" ? "full" : "split")}
                                >
                                    {layout === "split" ? (
                                        <Rows3 className="size-4 shrink-0" aria-hidden />
                                    ) : (
                                        <Columns2 className="size-4 shrink-0" aria-hidden />
                                    )}
                                </Button>
                                <ListFilters filter={filter} sort={sort} fixed={fixedFilter} />
                                {context.emptyRole && threads.length > 0 ? (
                                    <Button
                                        variant="ghost"
                                        size="sm"
                                        className="shrink-0 text-danger"
                                        onClick={() => setEmptying(true)}
                                    >
                                        {t("list.emptyNow")}
                                    </Button>
                                ) : null}
                                <Button
                                    variant="ghost"
                                    size="icon"
                                    aria-label={t("commands.refresh")}
                                    title={t("commands.refresh")}
                                    disabled={busy || accounts.length === 0}
                                    onClick={() =>
                                        startBusy(async () => {
                                            await syncAllAction(shelf);
                                            refresh();
                                        })
                                    }
                                >
                                    <RefreshCw
                                        className={cn("size-4 shrink-0", busy && "animate-spin")}
                                        aria-hidden
                                    />
                                </Button>
                            </>
                        ) : (
                            <div className="flex min-w-0 flex-1 items-center gap-1">
                                <span
                                    className="me-1 min-w-0 max-w-full shrink-0 truncate text-[12px] text-muted-foreground tabular-nums"
                                    title={t("list.picked", { count: selected.length })}
                                >
                                    {t("list.picked", { count: selected.length })}
                                </span>
                                <Button
                                    variant="secondary"
                                    size="sm"
                                    className="me-auto h-7 shrink-0 rounded-full px-3"
                                    aria-pressed={allPicked}
                                    onClick={() =>
                                        setSelected(
                                            allPicked ? [] : threads.map((thread) => thread.id)
                                        )
                                    }
                                >
                                    {allPicked ? (
                                        <Check className="size-3.5 shrink-0" aria-hidden />
                                    ) : null}
                                    {t("list.selectAllShort")}
                                </Button>
                                <div className="hidden min-w-0 items-center gap-1 md:flex">
                                    {bulkActions}
                                </div>
                            </div>
                        )}
                    </div>
                    <MailSearch />
                    {categorised ? <CategoryTabs current={category} /> : null}
                    {/* Where somebody looks when mail stops arriving. One
                        mailbox's list names only that mailbox; a merged one
                        names every mailbox feeding it that has gone quiet. */}
                    <RefusedMailboxes
                        accounts={accounts.filter(
                            (account) => !page.accountId || account.id === page.accountId
                        )}
                    />
                </header>

                {selected.length > 0 ? (
                    // A phone's header has no room for these beside the count,
                    // and a thumb is at the bottom of the screen anyway.
                    <div
                        role="toolbar"
                        aria-label={t("list.picked", { count: selected.length })}
                        className="absolute inset-x-3 bottom-3 z-10 flex items-center justify-around gap-1 rounded-full border border-border bg-elevated px-2 py-1 shadow-lg md:hidden"
                    >
                        {bulkActions}
                    </div>
                ) : null}
                <div ref={pane} className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
                    {list.loading ? (
                        // Nothing kept for this list and nothing arrived yet,
                        // which is a first visit rather than the ordinary case.
                        // Rows shaped like rows, under a toolbar that is already
                        // real: a spinner over the whole screen would take away
                        // the tabs and the search box, which work.
                        <ThreadRowsSkeleton />
                    ) : listFailed ? (
                        <div className="p-6">
                            <EmptyState
                                icon={<Inbox className="size-5 shrink-0" aria-hidden />}
                                title={t("list.failedTitle")}
                                description={mailRefusalText(t, listFailed)}
                                action={
                                    <Button
                                        variant="secondary"
                                        onClick={list.failed ? refresh : loadMore}
                                    >
                                        {t("list.retry")}
                                    </Button>
                                }
                            />
                        </div>
                    ) : stillFetching ? (
                        // On its way. The shape of the rows that are coming,
                        // under a line saying why there are none yet - the same
                        // answer a first visit gets, because it is the same
                        // situation: this list is not empty, it is not here yet.
                        <>
                            <p className="border-b border-border px-4 py-3 text-[13px] text-muted-foreground">
                                {t("list.fetching")}
                            </p>
                            <ThreadRowsSkeleton />
                        </>
                    ) : threads.every((thread) => patched[thread.id]?.gone) ? (
                        <div className="p-6">
                            <EmptyState
                                icon={<Inbox className="size-5 shrink-0" aria-hidden />}
                                title={context.emptyTitle}
                                description={context.emptyBody}
                            />
                        </div>
                    ) : (
                        <ul>
                            {threads
                                .filter((thread) => !patched[thread.id]?.gone)
                                .map((thread) => (
                                    <ThreadContextMenu
                                        key={thread.id}
                                        thread={shown(thread)}
                                        // Inside a selection, the menu is about
                                        // the selection; outside one, about the
                                        // row it was opened on. The same rule a
                                        // drag from a row already follows.
                                        selection={
                                            selected.length > 1 && selected.includes(thread.id)
                                                ? selectedMessageIds
                                                : null
                                        }
                                        canArchive={context.canArchive}
                                        permanentDelete={context.permanentDelete}
                                        restorable={context.restorable}
                                        inJunk={context.emptyRole === "junk"}
                                        onAct={act}
                                        onSnooze={snooze}
                                        onLabel={label}
                                        onAnswer={answer}
                                        onBlock={block}
                                        onConversation={setConversation}
                                    >
                                        <ThreadRow
                                            thread={shown(thread)}
                                            onCursor={onRow?.id === thread.id}
                                            onPeek={() => warm(thread.leadMessageId, thread.id)}
                                            onDecided={() =>
                                                warmNow(thread.leadMessageId, thread.id)
                                            }
                                            open={openThread?.id === thread.id}
                                            picked={selected.includes(thread.id)}
                                            color={accountColor(thread.accountId)}
                                            showColor={accounts.length > 1}
                                            wide={layout === "full" && !reading}
                                            mine={mine}
                                            sort={sort}
                                            onPick={(next, run) => pick(thread.id, next, run)}
                                            selecting={selected.length > 0}
                                            dragging={() => dragging(thread)}
                                            canArchive={context.canArchive}
                                            permanentDelete={context.permanentDelete}
                                            restorable={context.restorable}
                                            inJunk={context.emptyRole === "junk"}
                                            onAct={(action, announce) =>
                                                act(action, [thread.leadMessageId], announce)
                                            }
                                            onSnooze={() =>
                                                snooze([thread.leadMessageId], tomorrowMorning())
                                            }
                                            onStar={() =>
                                                act(
                                                    shown(thread).starred ? "unstar" : "star",
                                                    [thread.leadMessageId],
                                                    shown(thread).starred
                                                        ? t("thread.announce.unstarred")
                                                        : t("thread.announce.starred")
                                                )
                                            }
                                        />
                                    </ThreadContextMenu>
                                ))}
                        </ul>
                    )}

                    {cursor ? <MoreRows pane={pane} onReach={loadMore} busy={loadingMore} /> : null}
                    {/* Room under the last row for the bar over the bottom. */}
                    {selected.length > 0 ? <div aria-hidden className="h-20 md:hidden" /> : null}
                </div>
            </section>

            <ShortcutsDialog app="mail" open={helpOpen} onOpenChange={setHelpOpen} />

            {blocking ? (
                <ConfirmDeleteDialog
                    open
                    name={blocking.address}
                    kind="sender"
                    // A plain confirmation rather than typing the address out:
                    // it is one sender of many and it can be undone from the
                    // Blocked screen in one press.
                    requireTyping={false}
                    title={t("list.blockTitle", { address: blocking.address })}
                    question={t("list.blockQuestion", { address: blocking.address })}
                    description={t("list.blockBody")}
                    confirmLabel={t("subscriptions.block")}
                    pendingLabel={t("subscriptions.block")}
                    pending={busy}
                    onOpenChange={(next) => (next ? undefined : setBlocking(null))}
                    onConfirm={() =>
                        startBusy(async () => {
                            const outcome = await blockSenderAction(blocking.accountId, {
                                value: blocking.address,
                                name: blocking.name,
                                as: "trash"
                            });
                            setBlocking(null);
                            const said = refusalOf(outcome);
                            if (said) {
                                toast.show({ title: said });
                                return;
                            }
                            toast.show({ title: t("list.blocked", { address: blocking.address }) });
                            refresh();
                        })
                    }
                />
            ) : null}

            {emptying && context.emptyRole ? (
                <ConfirmDeleteDialog
                    open
                    name={context.title}
                    kind="folder"
                    // Plainly rather than by typing: this is a folder whose
                    // whole purpose is holding what somebody already threw away,
                    // and the question names what it is about to destroy.
                    requireTyping={false}
                    title={t("list.emptyTitle", { name: context.title })}
                    question={t("list.emptyQuestion", { name: context.title })}
                    description={t("list.emptyBody")}
                    confirmLabel={t("list.emptyConfirm")}
                    onOpenChange={(next) => (next ? undefined : setEmptying(false))}
                    onConfirm={() => {
                        setEmptying(false);
                        // The screen empties now. What it is waiting for is a
                        // command that walks a whole folder on somebody else's
                        // server, which is the slowest thing in this app.
                        const here = threads.map((thread) => thread.id);
                        const pending = patchUntilAnswered(here, { gone: true });
                        if (openThread) closeOpen();
                        void (async () => {
                            const outcome = await emptyFolderAction({
                                role: context.emptyRole,
                                // The mailboxes this screen is actually
                                // showing. Never "all of them": the merged
                                // trash is one shelf's worth, and emptying a
                                // mailbox that is not on screen - an
                                // organization's, while somebody stands in
                                // their own - is not what was asked for.
                                accountIds: page.accountId
                                    ? [page.accountId]
                                    : accounts.map((account) => account.id)
                            });
                            const said = refusalOf(outcome);
                            if (said) {
                                pending.abandon();
                                toast.show({ title: said });
                                return;
                            }
                            pending.settle();
                            toast.show({ title: t("list.emptied", { name: context.title }) });
                            refreshMailbox();
                        })();
                    }}
                />
            ) : null}

            <section
                className={cn(
                    // Same reason as the list beside it: this pane owns its own
                    // scrollbar, and it only can while its own height is bounded.
                    "min-h-0 min-w-0 flex-1",
                    reading ? "flex" : layout === "split" ? "hidden lg:flex" : "hidden"
                )}
                aria-label={t("list.conversation")}
            >
                {openThread ? (
                    <ThreadView
                        thread={shown(openThread)}
                        messages={openMessages}
                        context={context}
                        // Opening a message marks it read on the server, which
                        // takes a round trip. The row stops being bold now.
                        onRead={() => {
                            const counts = nudgeUnread(unreadNudges([openThread]), [openThread.id]);
                            const pending = patchUntilAnswered([openThread.id], {
                                unreadCount: 0
                            });
                            return (accepted) => {
                                if (accepted) {
                                    pending.settle();
                                    counts.settle();
                                } else {
                                    pending.abandon();
                                    counts.abandon();
                                }
                            };
                        }}
                        // Starred, marked unread, pinned or labeled from its own
                        // header: the row and the rail show it now as well.
                        onChange={(change) => {
                            const row = shown(openThread);
                            const patch =
                                typeof change === "string" ? optimistically(change) : change;
                            const pending =
                                patch && !patch.gone
                                    ? patchUntilAnswered([openThread.id], patch)
                                    : null;
                            const counts =
                                change === "read"
                                    ? nudgeUnread(unreadNudges([row]), [row.id])
                                    : change === "unread"
                                      ? nudgeUnread(
                                            unreadNudges([
                                                {
                                                    accountId: row.accountId,
                                                    unreadCount: -(
                                                        row.messageCount - row.unreadCount
                                                    )
                                                }
                                            ])
                                        )
                                      : null;
                            return (accepted) => {
                                if (accepted) {
                                    pending?.settle();
                                    counts?.settle();
                                } else {
                                    pending?.abandon();
                                    counts?.abandon();
                                }
                            };
                        }}
                        // Filed or thrown away from its own header. Same reason
                        // as above, from the other side of the screen.
                        markRead={preferences.markRead}
                        // Already marked, on the way in - see `readOnOpen`. Told
                        // so rather than left to work it out, because the body it
                        // is drawn from was fetched beside that mark and can
                        // still say unread: without this every open cost a second
                        // round trip to the mail server to mark what was read.
                        readAlready={readOnOpen === openThread.id}
                        // Filed from its own header. The row goes from the list
                        // in the same breath as the pane closes, held until the
                        // mail server answers: without it the conversation
                        // somebody just deleted was still sitting in the list
                        // beside the empty space where they had been reading it,
                        // which reads as the delete not having happened.
                        onGone={() => {
                            const pending = patchUntilAnswered([openThread.id], { gone: true });
                            if (preferences.afterFiling === "next") openNext([openThread.id]);
                            else closeOpen();
                            return (accepted) => (accepted ? pending.settle() : pending.abandon());
                        }}
                        // Refused. Both halves go back: the row returns to the
                        // list (the change is abandoned in `onGone`'s answer) and
                        // the reader returns to the conversation.
                        onStayed={() => {
                            openAgain(openThread.id);
                        }}
                        // The same block the list's own menu offers, from an
                        // address in the header of the message being read.
                        onBlock={block}
                        // Reading one message at a time needs a way back, because
                        // the list it came from is not on screen.
                        //
                        // The same close the toolbar uses, and for the reason
                        // this whole screen stopped navigating: `router.push`
                        // asked the server to render the page again, so going
                        // back to a list this tab was already holding waited on a
                        // round trip. `closeOpen` changes the address and nothing
                        // else - except on `/mail/t/<id>`, where the conversation
                        // IS the page and leaving it is a real navigation.
                        onBack={layout === "full" ? closeOpen : undefined}
                    />
                ) : opened.loading ? (
                    // On its way. The shape of a message rather than a spinner,
                    // for the same reason the list has one: what is coming is a
                    // header and some paragraphs, and drawing that is the
                    // difference between waiting and watching nothing.
                    <ConversationSkeleton />
                ) : (
                    <div className="flex flex-1 items-center justify-center p-8">
                        <p className="text-[13px] text-foreground-subtle">{t("list.pick")}</p>
                    </div>
                )}
            </section>
        </div>
    );
}

/**
 * The bottom of the list, which asks for more of it when it comes into view.
 *
 * Watched rather than clicked: a mail list is scrolled, and a button at the
 * bottom of one is a thing somebody has to notice and aim at every fifty rows.
 * The margin is what makes it feel like there is no bottom at all - the next
 * page is asked for while the last one is still a screen away, so it has
 * usually arrived by the time anybody reaches it.
 */
function MoreRows({
    pane,
    onReach,
    busy
}: {
    /** The scrolling element this sits in - see the ref in `MailView`. The
     *  margin below is measured from its edge, and from the window's if it is
     *  somehow not mounted, which is a late page rather than no page. */
    pane: RefObject<HTMLDivElement | null>;
    onReach: () => void;
    busy: boolean;
}) {
    const t = useTranslations("mail");
    const mark = useRef<HTMLDivElement | null>(null);
    // Held in a ref so the observer is not torn down and rebuilt every time the
    // list grows, which is every time it fires.
    const reach = useRef(onReach);
    reach.current = onReach;

    useEffect(() => {
        const node = mark.current;
        if (!node) return;
        const watcher = new IntersectionObserver(
            (entries) => {
                if (entries.some((entry) => entry.isIntersecting)) reach.current();
            },
            { root: pane.current, rootMargin: "600px" }
        );
        watcher.observe(node);
        return () => watcher.disconnect();
    }, [pane]);

    return (
        // A marker while it is only watching, and a row's worth of space only
        // while a page is actually on its way.
        //
        // It used to be the second of those the whole time: forty-odd pixels of
        // shimmering bars sitting under the last conversation of every list that
        // has another page, which reads as a row that never finishes loading and
        // adds height to a screen whose whole layout is "exactly the viewport,
        // nothing scrolls but the panes". The observer does not need the space -
        // it fires 600px before this comes into view, on an element that is one
        // pixel tall.
        <div ref={mark} className={busy ? "p-3" : "h-px"}>
            {busy ? (
                // Shaped like the rows it is about to become, so the list does
                // not jump when they land.
                <div className="space-y-2" aria-hidden>
                    <div className="h-3 w-1/3 animate-pulse rounded bg-card" />
                    <div className="h-3 w-2/3 animate-pulse rounded bg-card" />
                </div>
            ) : null}
            <span className="sr-only" role="status">
                {busy ? t("list.loadingOlder") : ""}
            </span>
        </div>
    );
}

/**
 * The list before there is a list.
 *
 * Only ever seen once per list per tab: a mailbox that has been looked at is
 * painted from what this tab kept, and the request behind that replaces it
 * without any of this. It exists for the first visit, and it is shaped like the
 * rows that are coming rather than like a spinner - the face, the tick, the
 * star, two lines of text and a date - so the screen does not jump when they
 * arrive.
 *
 * The widths differ down the column on purpose. A stack of identical bars reads
 * as a placeholder; a stack of uneven ones reads as writing that has not
 * finished loading, which is what it is.
 */
function ThreadRowsSkeleton() {
    const t = useTranslations("mail");
    // Deliberately not random: a re-render must not reshuffle the shape of
    // something that is standing still.
    const widths = ["w-2/5", "w-3/5", "w-1/3", "w-1/2", "w-2/3", "w-2/5", "w-3/5", "w-1/2"];
    return (
        <ul aria-hidden>
            {widths.map((width, index) => (
                <li key={index} className="border-b border-border/60">
                    <div className="flex items-start gap-2 py-2 ps-3 pe-2">
                        <Skeleton className="mt-0.5 size-7 shrink-0 rounded-full" />
                        <Skeleton className="mt-1 size-4 shrink-0" />
                        <Skeleton className="mt-1 size-4 shrink-0" />
                        <div className="min-w-0 flex-1 space-y-1.5 py-0.5">
                            <Skeleton className={cn("h-3", width)} />
                            <Skeleton className="h-3 w-11/12" />
                        </div>
                        <Skeleton className="mt-1 h-3 w-10 shrink-0" />
                    </div>
                </li>
            ))}
            <li className="sr-only" role="status">
                {t("list.loading")}
            </li>
        </ul>
    );
}

/**
 * The conversation before it arrives.
 *
 * The same argument as the rows beside it: what is coming is a subject, a
 * sender, and some paragraphs, so that is what stands in for it. A pane that
 * went blank and then filled was the one part of opening a message that still
 * felt like a page load.
 */
function ConversationSkeleton() {
    const t = useTranslations("mail");
    return (
        <div className="flex min-h-0 flex-1 flex-col" aria-hidden>
            <div className="shrink-0 space-y-2 border-b border-border px-4 py-3">
                <Skeleton className="h-4 w-2/3" />
                <div className="flex items-center gap-2">
                    <Skeleton className="size-7 shrink-0 rounded-full" />
                    <Skeleton className="h-3 w-40" />
                </div>
            </div>
            <div className="min-h-0 flex-1 space-y-2 px-4 py-4">
                {["w-full", "w-11/12", "w-4/5", "w-full", "w-3/5"].map((width, index) => (
                    <Skeleton key={index} className={cn("h-3", width)} />
                ))}
            </div>
            <span className="sr-only" role="status">
                {t("list.loadingOne")}
            </span>
        </div>
    );
}

/**
 * The tabs above the inbox.
 *
 * Not filing: a message stays in exactly the folder it was in, with the same
 * flags, and every one of them is still in the list with no tab chosen. This is
 * a way of looking at the same inbox, which is why it lives in the address as a
 * parameter rather than anywhere that would outlive the visit.
 *
 * The one Polaris has that others do not is the codes: they are the most
 * time-sensitive mail anybody gets and the least worth keeping, and gathering
 * them is what makes it possible to offer to clear them up.
 */
/**
 * The two questions above the list that are not a search: which of it, and in
 * what order.
 *
 * They live in the address rather than in state, exactly as the tabs and the
 * search do, so a list narrowed to what is unread is a page somebody can go
 * back to, bookmark, and open beside the one they came from. It also means the
 * server builds the query - "unread" is a column with an index on it, answered
 * over the whole folder, and not the search window read and matched.
 *
 * Unread gets a button of its own beside the menu because it is not one filter
 * of four: it is the one somebody presses twenty times a day, and burying it a
 * click deeper than the other nineteen things in this header would be a strange
 * thing to have decided.
 *
 * A screen that already IS one of these - Starred - does not offer it again, and
 * never offers its opposite: a Read button on the Unread list is a switch whose
 * only effect is an empty page.
 */
function ListFilters({
    filter,
    sort,
    fixed
}: {
    filter: core.MailFilter | "";
    sort: core.MailSort;
    fixed: core.MailFilter | "";
}) {
    function go(change: { filter?: core.MailFilter | ""; sort?: core.MailSort }): void {
        // Narrowing and reordering are the same shape of change as a tab, and
        // are made the same way: the address moves, the list this tab fetches
        // moves with it, and no page is rendered again for it.
        goShallow(
            mailAddress({
                ...(change.filter === undefined ? {} : { filter: change.filter || null }),
                ...(change.sort === undefined
                    ? {}
                    : { sort: change.sort === core.DEFAULT_MAIL_SORT ? null : change.sort }),
                before: null,
                open: null
            })
        );
    }

    /** Whether an option would fight the narrowing the screen already is. Only
     *  the same question asked twice conflicts: read and unread are one switch,
     *  and starred on the Starred list is a tick that cannot be untucked. */
    function settled(option: core.MailFilter): boolean {
        if (!fixed) return false;
        if (option === fixed) return true;
        return (
            (fixed === "unread" && option === "read") || (fixed === "read" && option === "unread")
        );
    }

    const t = useTranslations("mail");
    const offered = core.MAIL_FILTERS.filter((option) => !settled(option));
    const narrowed = core.mailListIsNarrowed(filter, sort);

    return (
        <>
            {settled("unread") ? null : (
                <Button
                    variant="ghost"
                    size="icon"
                    aria-pressed={filter === "unread"}
                    aria-label={filter === "unread" ? t("list.showAll") : t("list.showUnread")}
                    title={filter === "unread" ? t("list.showAll") : t("list.showUnread")}
                    className={cn(filter === "unread" && "bg-muted text-foreground")}
                    onClick={() => go({ filter: filter === "unread" ? "" : "unread" })}
                >
                    <Mail className="size-4 shrink-0" aria-hidden />
                </Button>
            )}
            <DropdownMenu>
                <DropdownMenuTrigger asChild>
                    <Button
                        variant="ghost"
                        size="icon"
                        aria-label={t("list.filterSort")}
                        title={t("list.filterSort")}
                        className={cn(narrowed && "text-primary")}
                    >
                        <ListFilter className="size-4 shrink-0" aria-hidden />
                    </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-56">
                    {offered.length > 0 ? (
                        <>
                            <DropdownMenuLabel>{t("list.show")}</DropdownMenuLabel>
                            <Choice
                                label={t("list.everything")}
                                chosen={!filter}
                                onChoose={() => go({ filter: "" })}
                            />
                            {offered.map((option) => (
                                <Choice
                                    key={option}
                                    label={mailOptionLabel(t, "filter", option)}
                                    chosen={filter === option}
                                    onChoose={() => go({ filter: option })}
                                />
                            ))}
                            <DropdownMenuSeparator />
                        </>
                    ) : null}
                    <DropdownMenuLabel>{t("list.order")}</DropdownMenuLabel>
                    {core.MAIL_SORTS.map((option) => (
                        <Choice
                            key={option}
                            label={mailOptionLabel(t, "sort", option)}
                            chosen={sort === option}
                            onChoose={() => go({ sort: option })}
                        />
                    ))}
                </DropdownMenuContent>
            </DropdownMenu>
        </>
    );
}

/** One option in that menu. A tick rather than a radio, because the menu closes
 *  on the choice and what it is showing is where the ticks are. */
function Choice({
    label,
    chosen,
    onChoose
}: {
    label: string;
    chosen: boolean;
    onChoose: () => void;
}) {
    return (
        <DropdownMenuItem onSelect={onChoose}>
            <Check
                className={cn("size-3.5 shrink-0", chosen ? "opacity-100" : "opacity-0")}
                aria-hidden
            />
            {label}
        </DropdownMenuItem>
    );
}

function CategoryTabs({ current }: { current: string }) {
    const t = useTranslations("mail");
    function go(next: string): void {
        // A different tab is a different list: the cursor and whatever was open
        // belong to the one being left. No request - the list beneath is fetched
        // by this tab, so asking the server to render the page again would only
        // put a round trip in front of a press. See `address`.
        goShallow(mailAddress({ tab: next || null, before: null, open: null }));
    }

    return (
        <ScrollRow
            className="-mb-2 flex items-center gap-1"
            role="tablist"
            aria-label={t("list.sortInbox")}
        >
            <TabButton label={t("list.all")} active={!current} onClick={() => go("")} />
            {core.MAIL_CATEGORIES.map((one) => (
                <TabButton
                    key={one}
                    label={mailOptionLabel(t, "category", one)}
                    title={t(`categoryNotes.${one}`)}
                    active={current === one}
                    onClick={() => go(one)}
                />
            ))}
        </ScrollRow>
    );
}

function TabButton({
    label,
    title,
    active,
    onClick
}: {
    label: string;
    title?: string;
    active: boolean;
    onClick: () => void;
}) {
    return (
        <button
            type="button"
            role="tab"
            aria-selected={active}
            title={title}
            className={cn(
                "shrink-0 border-b-2 px-2 pb-1.5 pt-0.5 text-[12px]",
                active
                    ? "border-primary text-foreground"
                    : "border-transparent text-muted-foreground hover:text-foreground"
            )}
            onClick={onClick}
        >
            {label}
        </button>
    );
}

/** How `/` finds the search box, and which elements own a key press rather than
 *  the screen. Named because two places read each. */
const SEARCH_BOX = "input[data-mail-search]";

/**
 * What a row says about itself besides who and what: important, pinned, muted.
 *
 * Small and in the row's own gray, because they are facts about the row rather
 * than calls to act - and each carries its name for a screen reader and on
 * hover, since three unlabelled glyphs in a row are three things nobody learns.
 */
function RowMarks({ thread }: { thread: MailThreadView }) {
    const t = useTranslations("mail");
    if (!thread.important && !thread.pinned && !thread.muted) return null;
    return (
        <span className="flex shrink-0 items-center gap-1 text-foreground-subtle">
            {thread.important ? (
                <span title={t("list.important")} className="text-warning">
                    <Bookmark className="size-3 shrink-0 fill-current" aria-hidden />
                    <span className="sr-only">{t("list.important")}</span>
                </span>
            ) : null}
            {thread.pinned ? (
                <span title={t("list.pinned")}>
                    <Pin className="size-3 shrink-0" aria-hidden />
                    <span className="sr-only">{t("list.pinnedShort")}</span>
                </span>
            ) : null}
            {thread.muted ? (
                <span title={t("list.muted")}>
                    <BellOff className="size-3 shrink-0" aria-hidden />
                    <span className="sr-only">{t("list.mutedShort")}</span>
                </span>
            ) : null}
        </span>
    );
}

/** Eight tomorrow morning, in the reader's own clock. The one snooze everybody
 *  reaches for; the rest are on the conversation's own menu. */
function tomorrowMorning(): Date {
    const when = new Date();
    when.setDate(when.getDate() + 1);
    when.setHours(8, 0, 0, 0);
    return when;
}

/**
 * One row.
 *
 * It takes and passes on whatever else it is handed, and that is not tidiness:
 * the right-click menu wraps this in a Radix trigger with `asChild`, which works
 * by cloning the child and handing it the handler and the ref that make the menu
 * open. A component that declares its props and drops the rest swallows both
 * silently - no error, no warning, and a right-click on a conversation that does
 * nothing at all. That is what it did.
 */
function ThreadRow({
    thread,
    onCursor,
    onPeek,
    onDecided,
    open,
    picked,
    color,
    showColor,
    wide,
    mine,
    onPick,
    selecting,
    dragging,
    canArchive,
    permanentDelete,
    restorable,
    inJunk,
    sort,
    onAct,
    onSnooze,
    onStar,
    ...rest
}: ComponentPropsWithRef<"li"> & {
    thread: MailThreadView;
    /** Whether the keyboard is on this row. Drawn as an edge rather than a fill,
     *  so it stays legible over the fill an open or picked row already has. */
    onCursor: boolean;
    /** Somebody is looking at this row. Fetching its body now is what makes
     *  opening it feel instant - see `WARM_AFTER_MS`. */
    onPeek: () => void;
    /** Somebody has decided on this row - a press, which is a moment before the
     *  navigation it starts. Worth spending, unlike a pointer crossing. */
    onDecided: () => void;
    open: boolean;
    picked: boolean;
    color: string;
    showColor: boolean;
    /** Whether the list has the whole width. Then a row is one line - sender,
     *  subject, snippet, date - the way a full-width list is read; narrow, it
     *  stacks, because three columns in twenty rems is unreadable. */
    wide: boolean;
    /** Every address belonging to the reader, so their own name is kept out of
     *  the column that says who a conversation is with. */
    mine: ReadonlySet<string>;
    /** `run` is Shift being held: take everything between the last row picked
     *  on its own and this one. */
    onPick: (next: boolean, run: boolean) => void;
    /** Rows are being picked. On a touch screen a tap then picks or unpicks a
     *  row instead of opening it, the way a held finger started the picking. */
    selecting: boolean;
    /** What a drag from this row is carrying, asked as it starts. */
    dragging: () => readonly string[];
    canArchive: boolean;
    permanentDelete: boolean;
    /** Whether this row can go back where it was deleted from. */
    restorable: boolean;
    /** Whether this is the spam folder, where a row offers "not spam". */
    inJunk: boolean;
    /** Which way the list is ordered, which decides what the corner of the row
     *  says. */
    sort: core.MailSort;
    onAct: (action: MailAction, announce: string) => void;
    onSnooze: () => void;
    onStar: () => void;
}) {
    const t = useTranslations("mail");
    const needles = useSearchNeedles();
    const unread = thread.unreadCount > 0;
    /** Whether this list is being read by size rather than by date - see
     *  `Stamp`, which is what the row shows for it. */
    const bySize = sort === "largest" || sort === "smallest";
    /** What the last press on this row was made with, for the tap that picks. */
    const pressedWith = useRef("mouse");
    // A finger held on the row picks it. It answers before the system's long
    // press does, and stands in for this row's own menu on touch, which opened
    // on the same gesture - the menu stays a right click away, and on a phone
    // it is the selection bar's More.
    const press = useLongPress(() => onPick(true, false));
    return (
        <li
            {...rest}
            data-thread-row={thread.id}
            // A pointer resting here, or focus landing on it, is enough to go
            // and fetch what is in it - so opening it is a screen drawing rather
            // than a wait on somebody else's mail server.
            //
            // Both call on through: this row is a context-menu trigger and it is
            // handed handlers by it, so replacing one rather than adding to it
            // would cost the right-click menu to save a fetch.
            onPointerEnter={(event) => {
                rest.onPointerEnter?.(event);
                onPeek();
            }}
            // A press, which is the moment somebody has decided: no wait, and it
            // lands before the navigation does. Most people click a row without
            // hovering it first, and they were the ones paying the whole round
            // trip with a spinner in front of them.
            onPointerDown={(event) => {
                pressedWith.current = event.pointerType;
                press.start(event);
                // The menu's own touch long press is not started: a held finger
                // picks the row here.
                if (!isTouch(event.pointerType)) rest.onPointerDown?.(event);
                onDecided();
            }}
            onPointerMove={(event) => {
                press.move(event);
                rest.onPointerMove?.(event);
            }}
            onPointerUp={(event) => {
                press.end();
                rest.onPointerUp?.(event);
            }}
            onPointerCancel={(event) => {
                press.end();
                rest.onPointerCancel?.(event);
            }}
            // A browser that answers a held finger with its own context menu
            // event is answered by the pick instead; a menu asked for any other
            // way - a right click, More in the selection bar - still opens.
            onContextMenu={(event) => {
                if (press.holding()) {
                    event.preventDefault();
                    return;
                }
                rest.onContextMenu?.(event);
            }}
            // The click a long press ends with is not a tap on the row.
            onClickCapture={(event) => {
                rest.onClickCapture?.(event);
                if (!press.consumed()) return;
                event.preventDefault();
                event.stopPropagation();
            }}
            onFocus={(event) => {
                rest.onFocus?.(event);
                onPeek();
            }}
            // Dragged onto a folder in the rail to file it there. The payload is
            // ids and nothing else: what is dropped is looked up and authorized
            // on the server, so a drag cannot become a way of naming somebody
            // else's mail.
            draggable
            onDragStart={(event) => {
                const carried = dragging();
                if (carried.length === 0) {
                    event.preventDefault();
                    return;
                }
                event.dataTransfer.effectAllowed = "move";
                event.dataTransfer.setData(MAIL_DRAG_TYPE, carried.join(","));
                // Firefox refuses a drag with no plain payload at all.
                event.dataTransfer.setData("text/plain", "");
                // And onto Polar, to ask about them.
                droppedItems.writeDraggedItems(
                    event.dataTransfer,
                    carried.map((id) => ({
                        kind: "mail-message" as const,
                        id,
                        title:
                            carried.length === 1 && thread.subject
                                ? thread.subject.slice(0, 255)
                                : undefined
                    }))
                );
            }}
            className={cn(
                // Rows scrolled out of view are not laid out or painted. A list
                // somebody has scrolled a few pages down is a few hundred of
                // these, and every one of them was being redrawn on each change
                // to the selection; `auto` remembers each row's real height, so
                // the scrollbar does not jump as they come back.
                "group relative border-b border-border/60 [contain-intrinsic-size:auto_64px] [content-visibility:auto]",
                // Unread is a lift off the page as well as bolder text. Weight
                // alone is what a list of forty read messages and three unread
                // ones looked like: three rows in a slightly darker gray,
                // which is not something anybody scans for. A tone difference
                // is - it is what every mail client people already use does,
                // and on the light theme it is exactly Protonmail's: the page
                // is gray and an unread row is white.
                //
                // A tier rather than a wash of its own, and `card` rather than
                // `surface`: on the dark theme surface is two per cent off the
                // page, which measures as a lift and reads as nothing. Card is
                // the first tone anybody actually sees there, and on the light
                // theme both are the same white.
                unread && !open && !picked && "bg-card hover:bg-card-hover",
                // The one being read, and the ones ticked, take the accent
                // instead of a tone. They have to outrank unread and they
                // cannot do it by being another shade of the same gray - on the
                // light theme every tier above the page is white, so a selected
                // row and an unread row were the same color the moment unread
                // had one. Accent for "this one", tone for "not read yet"; the
                // rail already spends its color the same way.
                open || picked ? "bg-primary/10" : !unread && "hover:bg-card/60",
                onCursor && "ring-1 ring-inset ring-border-strong",
                rest.className
            )}
        >
            {showColor ? (
                <span
                    className="absolute inset-y-0 start-0 w-0.5"
                    style={{ backgroundColor: color }}
                    aria-hidden
                />
            ) : null}
            <div className="flex items-start gap-2 py-2 ps-3 pe-2">
                {/* Who it is from, before the name is read. Drawn from the
                    first person who is not the reader, which in an inbox is the
                    sender and in Sent is who it went to. */}
                <PickFace
                    className="mt-0.5"
                    face={<SenderFace name={faceOf(thread, mine).name} address={faceOf(thread, mine).address} />}
                    picked={picked}
                    label={
                        thread.subject
                            ? t("list.select", { subject: thread.subject })
                            : t("list.selectUntitled")
                    }
                    // Read off the click rather than off a key handler: the
                    // browser tells us which modifiers were down when the face
                    // was clicked, and tracking that ourselves would be wrong
                    // every time somebody alt-tabbed away holding shift.
                    onToggle={(event) => onPick(!picked, event.shiftKey)}
                />
                <button
                    type="button"
                    className="mt-0.5 shrink-0 text-foreground-subtle hover:text-foreground"
                    aria-label={thread.starred ? t("view.unstar") : t("view.star")}
                    title={thread.starred ? t("view.unstar") : t("view.star")}
                    onClick={onStar}
                >
                    <Star
                        className={cn(
                            "size-4 shrink-0",
                            thread.starred && "fill-current text-warning"
                        )}
                        aria-hidden
                    />
                </button>
                <Link
                    href={`?open=${thread.id}`}
                    scroll={false}
                    // Not a drag source. An anchor is draggable by default and
                    // wins over the row it sits in, so the only part of a
                    // conversation that could be dragged onto a folder was the
                    // few pixels this does not cover.
                    draggable={false}
                    // A press opens the conversation by changing the address,
                    // with no request: the pane beside the list fetches the
                    // conversation itself, so a round trip here bought nothing
                    // and cost everything - a slow one sat there, a failed one
                    // did nothing at all. Anything that is not a plain press -
                    // a middle click, a modifier - is left to the browser, so
                    // opening a conversation in a new tab still works.
                    onClick={(event) => {
                        if (!plainClick(event.nativeEvent)) return;
                        event.preventDefault();
                        // Picking on a phone: a tap picks or unpicks, as the
                        // held finger that started it did.
                        if (selecting && isTouch(pressedWith.current)) {
                            onPick(!picked, false);
                            return;
                        }
                        goShallow(mailAddress({ open: thread.id }));
                    }}
                    // Wide is one line - sender, subject, snippet, date - but only
                    // where a line has room for all four. Below `md` (a phone, a
                    // narrow window) it is two: who and when, then what. One
                    // line at 390 px cut the subject, the preview and the date
                    // off the right-hand edge.
                    className={cn("min-w-0 flex-1", wide && "md:flex md:items-baseline md:gap-3")}
                    aria-current={open ? "true" : undefined}
                >
                    <div
                        className={cn(
                            "flex min-w-0 items-baseline gap-2",
                            wide && "md:w-56 md:shrink-0"
                        )}
                    >
                        <span
                            // Same reason, same row: three names in a group
                            // conversation are cut after the first, and which
                            // three it is decides whether this is the thread
                            // somebody meant.
                            title={people(t, thread, mine)}
                            className={cn(
                                "min-w-0 flex-1 truncate text-[13px]",
                                unread ? "font-semibold text-foreground" : "text-muted-foreground"
                            )}
                        >
                            {people(t, thread, mine)}
                        </span>
                        {thread.messageCount > 1 ? (
                            <span className="shrink-0 text-[11px] tabular-nums text-foreground-subtle">
                                {thread.messageCount}
                            </span>
                        ) : null}
                        <RowMarks thread={thread} />
                        <Stamp
                            thread={thread}
                            bySize={bySize}
                            className={wide ? "md:hidden" : undefined}
                        />
                    </div>
                    <div
                        className={cn(
                            "min-w-0",
                            wide && "mt-0.5 flex items-baseline gap-2 md:mt-0 md:flex-1"
                        )}
                    >
                        <p
                            // The whole of it, for a row that is showing half.
                            // A subject is the one thing in a row somebody is
                            // actually deciding on, and in a narrow list it is
                            // the thing most likely to be cut - "Re: your invoice
                            // for Aug..." is not an answer to whether this is the
                            // message they are looking for. Every other mail
                            // client answers it by hovering; this is that.
                            title={thread.subject || t("noSubject")}
                            className={cn(
                                "truncate text-[13px]",
                                wide && "shrink-0 max-w-[50%]",
                                unread ? "font-medium text-foreground" : "text-muted-foreground"
                            )}
                        >
                            {thread.subject ? (
                                <Marked text={thread.subject} needles={needles} />
                            ) : (
                                t("noSubject")
                            )}
                        </p>
                        <div className="flex min-w-0 flex-1 items-center gap-1.5">
                            <p
                                title={thread.snippet}
                                className="min-w-0 flex-1 truncate text-[12px] text-foreground-subtle"
                            >
                                <Marked text={thread.snippet} needles={needles} />
                            </p>
                            {thread.matches && thread.matches.length > 0 ? (
                                <span
                                    className="shrink-0 rounded bg-warning-soft px-1 text-[10px] font-medium tabular-nums text-foreground"
                                    data-row-matches=""
                                >
                                    {t("searchBox.matchCount", { count: thread.matches.length })}
                                </span>
                            ) : null}
                        </div>
                    </div>
                    {wide ? (
                        <Stamp thread={thread} bySize={bySize} className="hidden md:flex" />
                    ) : null}
                    {thread.labels.length > 0 && !wide ? (
                        <div className="mt-1 flex flex-wrap gap-1">
                            {thread.labels.map((label) => (
                                <span
                                    key={label.id}
                                    className="rounded px-1 text-[10px] font-medium"
                                    style={{
                                        backgroundColor: `${label.color}22`,
                                        color: label.color
                                    }}
                                >
                                    {label.name}
                                </span>
                            ))}
                        </div>
                    ) : null}
                </Link>
                {/* What somebody triaging a list reaches for, on the row rather
                    than after selecting it. Shown on hover and on keyboard
                    focus, never on a touch screen where there is no hover and
                    the menu is a long press away - `hidden sm:flex`.

                    They sit ON TOP of the row rather than in its flow, so a row
                    does not change width when the pointer crosses it, which is
                    a list that shivers as you read down it. */}
                <div className="pointer-events-none absolute inset-y-0 end-0 hidden items-center pe-2 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100 sm:flex">
                    <div className="pointer-events-auto flex items-center gap-0.5 rounded-md border border-border bg-surface px-0.5 py-0.5 shadow-sm">
                        {thread.unsubscribe && thread.unsubscribeKind ? (
                            <UnsubscribeButton
                                iconOnly
                                label={t("list.stopFrom", { name: people(t, thread, mine) })}
                                target={{
                                    kind: thread.unsubscribeKind,
                                    url: thread.unsubscribe,
                                    source: thread.unsubscribeSource || "header",
                                    sender: people(t, thread, mine),
                                    messageId: thread.leadMessageId
                                }}
                            />
                        ) : null}
                        {canArchive ? (
                            <RowAction
                                icon={Archive}
                                label={t("view.archive")}
                                onClick={() => onAct("archive", t("thread.announce.archived"))}
                            />
                        ) : null}
                        <RowAction
                            icon={unread ? MailOpen : Mail}
                            label={unread ? t("list.markRead") : t("view.markUnread")}
                            onClick={() =>
                                onAct(
                                    unread ? "read" : "unread",
                                    unread ? t("thread.announce.read") : t("thread.announce.unread")
                                )
                            }
                        />
                        <RowAction
                            icon={Clock}
                            label={t("list.snoozeTomorrow")}
                            onClick={onSnooze}
                        />
                        {restorable ? (
                            <RowAction
                                icon={Undo2}
                                label={t("view.restore")}
                                onClick={() => onAct("restore", t("thread.announce.restored"))}
                            />
                        ) : null}
                        {inJunk ? (
                            <RowAction
                                icon={ShieldCheck}
                                label={t("list.notJunk")}
                                onClick={() => onAct("not-junk", t("thread.announce.notJunk"))}
                            />
                        ) : null}
                        <RowAction
                            icon={Trash2}
                            danger
                            label={permanentDelete ? t("view.deleteForever") : t("view.trash")}
                            onClick={() =>
                                onAct(
                                    permanentDelete ? "delete" : "trash",
                                    permanentDelete
                                        ? t("thread.announce.deleted")
                                        : t("thread.announce.trashed")
                                )
                            }
                        />
                    </div>
                </div>
            </div>
        </li>
    );
}

/**
 * One of the buttons that appear on a row under the pointer.
 *
 * A link when it goes somewhere and a button when it does something, rather than
 * one element pretending to be both: the unsubscribe is an address on somebody
 * else's server and has to open in its own tab, with the referrer withheld -
 * a mailing list does not get told which message the click came from.
 */
function RowAction({
    icon: Icon,
    label,
    href,
    danger,
    onClick
}: {
    icon: typeof Archive;
    label: string;
    href?: string;
    danger?: boolean;
    onClick?: () => void;
}) {
    const look = cn(
        "flex size-6 items-center justify-center rounded text-foreground-subtle hover:bg-card hover:text-foreground",
        danger && "hover:text-danger"
    );
    if (href) {
        return (
            <a
                href={href}
                target="_blank"
                rel="noopener noreferrer nofollow"
                aria-label={label}
                title={label}
                className={look}
                // The row underneath is a link to the conversation.
                onClick={(event) => event.stopPropagation()}
            >
                <Icon className="size-3.5 shrink-0" aria-hidden />
            </a>
        );
    }
    return (
        <button
            type="button"
            aria-label={label}
            title={label}
            className={look}
            onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                onClick?.();
            }}
        >
            <Icon className="size-3.5 shrink-0" aria-hidden />
        </button>
    );
}

/** Whose face a row wears: the first participant who is not the reader, so an
 *  inbox shows the sender and Sent shows who it went to. */
function faceOf(
    thread: MailThreadView,
    mine: ReadonlySet<string>
): { name: string; address: string } {
    const other = thread.participants.find((one) => !mine.has(one.address.trim().toLowerCase()));
    const chosen = other ?? thread.participants[0];
    return { name: chosen?.name ?? "", address: chosen?.address ?? "" };
}

/**
 * Who a conversation is with, as a list shows it.
 *
 * The people, not the addresses, and never more than three names before it says
 * how many more. The reader themself is not one of the people: they are on every
 * conversation in their own mailbox, so their name in that column is a word
 * repeated down the whole screen that tells nobody anything. A message somebody
 * sent to themself is the one case where it is all there is, and then it stands.
 */
function people(
    t: NamespaceTranslator<"mail">,
    thread: MailThreadView,
    mine: ReadonlySet<string>
): string {
    const others = thread.participants.filter(
        (entry) => !mine.has(entry.address.trim().toLowerCase())
    );
    const shown = others.length > 0 ? others : thread.participants;
    const names = shown.map(
        (entry) => entry.name.trim() || entry.address.split("@")[0] || entry.address
    );
    if (names.length === 0) return t("view.nobody");
    if (names.length <= 3) return names.join(", ");
    return t("list.andOthers", { names: names.slice(0, 2).join(", "), count: names.length - 2 });
}

/**
 * The right-hand end of a row: whether it carries anything, and how old it is.
 *
 * How old rather than when, and that is a reversal. This used to print the time
 * for today and the date for everything else, on the argument that a list is
 * scanned for a date somebody half remembers and a relative one makes that
 * arithmetic the reader's job. The argument holds for a message from March and
 * not at all for one from this morning, which is most of an inbox: "14:02" is
 * itself arithmetic, against a clock the reader has to go and look at.
 *
 * So it says the age, keeps saying it as the minutes pass, and holds the exact
 * moment on the hover - and past a fortnight it goes back to printing the date,
 * because "14 months ago" is a worse answer than the month it happened in. The
 * half-remembered date is answered where it was actually being asked.
 *
 * Narrow, because this column is a few characters wide beside a subject that is
 * already being truncated: "3h ago" rather than "3 hours ago".
 *
 * The paperclip sits here rather than out on the preview line, where it was.
 * Whether a conversation has something attached is read in the same glance as
 * how old it is - both are why somebody picks one row out of forty - and the
 * preview line is the one thing on the row that is genuinely prose.
 */
function Stamp({
    thread,
    bySize,
    className
}: {
    thread: MailThreadView;
    bySize: boolean;
    className?: string;
}) {
    const format = useDisplayFormat();
    const t = useTranslations("mail");
    return (
        <span
            className={cn(
                "flex shrink-0 items-center gap-1 text-[11px] tabular-nums text-foreground-subtle",
                className
            )}
        >
            {thread.hasAttachments ? (
                <Paperclip className="size-3 shrink-0" aria-label={t("list.hasAttachments")} />
            ) : null}
            {bySize ? (
                // A list sorted by size says the size where it would say the
                // age, and keeps the date on the hover - sorting by something a
                // row does not show is a list somebody has to take on trust.
                <span title={shortDate(thread.lastMessageAt, format)}>
                    {core.formatBytes(thread.size)}
                </span>
            ) : (
                <RelativeTime iso={thread.lastMessageAt} formatStyle="narrow" threshold="P14D" />
            )}
        </span>
    );
}

/**
 * The absolute form, for the hover and for a list read by size.
 *
 * Both halves go through the display format, which is where the clock and the
 * date order this deployment uses are decided - never through the browser's
 * locale, because the whole point of that setting is that the order is chosen
 * rather than implied.
 */
function shortDate(iso: string, format: DisplayFormat): string {
    const when = new Date(iso);
    const now = new Date();
    return when.toDateString() === now.toDateString() ? format.time(when) : format.date(when);
}
