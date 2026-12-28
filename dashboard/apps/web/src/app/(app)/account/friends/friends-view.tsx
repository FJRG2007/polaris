"use client";

/**
 * Friends, and the two ways to gain one.
 *
 * Its own screen rather than a card under the privacy settings, because it is a
 * list of people that grows and a settings screen is a set of switches that does
 * not. What it is FOR still lives next door: "friends only" is the middle answer
 * to every question over there, and until this list has somebody in it that
 * answer means the same as "nobody".
 *
 * Being friends grants nothing. It is not a way into a conversation, a space or
 * a file - a relationship that also carried permissions would be two ideas
 * wearing one name.
 *
 * The list is a page at a time and loads the next as it is scrolled: this can be
 * empty and it can be thousands, and a screen that sends all of them is a screen
 * that works until somebody popular opens it. It also keeps itself current -
 * being accepted arrives as an alert, and a screen that showed the request still
 * pending underneath that alert is a screen people reload by hand.
 */

import { Avatar } from "@/components/avatar";
import { runAction } from "@/lib/run-action";
import { useConfirm } from "@/components/confirm-dialog";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { PersonName, PersonRow } from "@/components/person-name";
import {
    Button,
    Card,
    CardBody,
    cn,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    Input,
    settingType,
    Textarea,
    useResetOnOpen,
    useOptimisticRemove
} from "@polaris/ui";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { friendMatches } from "@/lib/friend-search";
import { FRIEND_NOTE_MAX, normalizeFriendNote } from "@/lib/friend-note";
import { Loader2, MessageSquarePlus, Search, UserMinus, UserPlus, X } from "lucide-react";
import { useNotificationFeed } from "@/components/notifications/notifications-provider";
import type { FriendCursor, FriendRequestView, FriendView } from "@/lib/friends-service";
import {
    removeFriendAction,
    requestFriendAction,
    requestFriendByUsernameAction,
    respondToRequestAction,
    searchPeopleAction
} from "../privacy/actions";
import * as polls from "../account-polls";

/** Below this nothing is asked at all - the floor the server keeps, said here
 *  too so the request is never made. */
const SHORTEST = 2;

/** How long the field sits still before it asks. */
const SEARCH_AFTER = 220;

/** The event a friend alert arrives as. The screen listens for this one rather
 *  than for any alert at all, so a deploy finishing does not reload a list of
 *  people. */
const FRIEND_EVENT = "account.friend";

export function FriendsView({
    friends,
    requests,
    more
}: {
    /** The first page, rendered by the server so the screen opens with people on
     *  it rather than with a spinner. */
    friends: readonly FriendView[];
    requests: readonly FriendRequestView[];
    /** Where that page ended, or null when it was the whole list. */
    more: FriendCursor | null;
}) {
    return <FriendsCard friends={friends} requests={requests} more={more} />;
}

function FriendsCard({
    friends,
    requests,
    more
}: {
    friends: readonly FriendView[];
    requests: readonly FriendRequestView[];
    more: FriendCursor | null;
}) {
    const [confirm, confirmElement] = useConfirm();
    const t = useTranslations("account");
    const { items: alerts } = useNotificationFeed();
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);

    const [people, setPeople] = useState<readonly FriendView[]>(friends);
    const [waiting, setWaiting] = useState<readonly FriendRequestView[]>(requests);
    const [cursor, setCursor] = useState<FriendCursor | null>(more);
    const [loading, setLoading] = useState(false);

    // What the server sent last. A navigation back to this screen re-renders it
    // with a fresh first page, and the list has to take that rather than keep
    // showing the one it built up.
    useEffect(() => {
        setPeople(friends);
        setCursor(more);
    }, [friends, more]);
    useEffect(() => setWaiting(requests), [requests]);

    /**
     * Read the whole list again from the top.
     *
     * Used after anything that changes who is on it, including something that
     * happened on somebody else's screen. A page at a time is how it grows; this
     * is how it corrects itself, and it deliberately drops the pages already
     * loaded rather than trying to patch one row into the middle of them - a
     * name that moved is a name in a different page.
     */
    const reload = async () => {
        const [page, pending] = await Promise.all([
            polls.friendsPage(null),
            polls.friendRequests()
        ]);
        setPeople(page.items);
        setCursor(page.cursor);
        setWaiting(pending.requests);
    };

    const removal = useOptimisticRemove(people, (friend) => friend.id);

    const act = async (run: () => Promise<{ error?: string }>) => {
        setBusy(true);
        setError("");
        const result = await runAction(run, setError);
        setBusy(false);
        if (!result || result.error) return false;
        await reload();
        return true;
    };

    /**
     * Follow the alerts.
     *
     * Being accepted arrives in the feed, which is already live and already
     * shared with the bell - so this screen has nothing of its own to connect.
     * The newest friend alert's id is what is watched: the same alert marked
     * read must not count as news, and re-reading the list on every feed tick
     * would be a query per second for a screen nobody is touching.
     */
    const newest = alerts.find((alert) => alert.type === FRIEND_EVENT)?.id ?? "";
    const seen = useRef(newest);
    useEffect(() => {
        if (!newest || newest === seen.current) return;
        seen.current = newest;
        void reload();
        // `reload` only ever calls setState and two actions, neither of which
        // this needs to re-run for.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [newest]);

    /**
     * The search over the list. What is already loaded is filtered as the reader
     * types; the server's answer - which also finds friends on pages not loaded
     * yet - replaces it a moment later, and pages on with its own cursor.
     */
    const [filter, setFilter] = useState("");
    const [found, setFound] = useState<{
        query: string;
        items: readonly FriendView[];
        cursor: FriendCursor | null;
    } | null>(null);
    const query = filter.trim();
    useEffect(() => {
        if (!query) {
            setFound(null);
            return;
        }
        const controller = new AbortController();
        const timer = setTimeout(() => {
            void polls
                .friendsPage(null, controller.signal, query)
                .then((page) => setFound({ query, items: page.items, cursor: page.cursor }))
                .catch(() => undefined);
        }, 250);
        return () => {
            clearTimeout(timer);
            controller.abort();
        };
        // `people` is in the list so a reload while searching asks again.
    }, [query, people]);
    const answered = found && found.query === query ? found : null;
    const shown = !query
        ? people
        : answered
          ? answered.items
          : people.filter((friend) => friendMatches(friend, query));
    const next = !query ? cursor : (answered?.cursor ?? null);

    /** The next page, asked for when the end of the list comes into view. */
    const loadMore = async () => {
        if (query) {
            if (loading || !answered?.cursor) return;
            setLoading(true);
            const page = await polls
                .friendsPage(answered.cursor, undefined, query)
                .catch(() => null);
            setLoading(false);
            if (!page) return;
            setFound((current) => {
                if (!current || current.query !== query) return current;
                const held = new Set(current.items.map((friend) => friend.id));
                return {
                    query,
                    items: [
                        ...current.items,
                        ...page.items.filter((friend) => !held.has(friend.id))
                    ],
                    cursor: page.cursor
                };
            });
            return;
        }
        if (loading || !cursor) return;
        setLoading(true);
        const page = await polls.friendsPage(cursor);
        setPeople((current) => {
            // The pages are read in order, but a reload can land between two of
            // them - so anybody already on the list is not added twice.
            const held = new Set(current.map((friend) => friend.id));
            return [...current, ...page.items.filter((friend) => !held.has(friend.id))];
        });
        setCursor(page.cursor);
        setLoading(false);
    };

    const askToRemove = async (friend: FriendView) => {
        const sure = await confirm({
            title: t("friends.removeTitle", { name: friend.name }),
            description: t("friends.removeDescription"),
            confirmLabel: t("friends.remove"),
            danger: true
        });
        if (!sure) return;
        void removal.remove(friend.id, () => removeFriendAction(friend.id), {
            onRemoved: () => void reload()
        });
    };

    return (
        <Card>
            <CardBody className="flex flex-col gap-4 p-4">
                <AddFriend exclude={people.map((friend) => friend.id)} onAsk={act} />

                {waiting.length > 0 && (
                    <ul className="flex flex-col gap-1">
                        {waiting.map((request) => (
                            <PersonRow
                                as="li"
                                key={request.id}
                                personId={request.person.id}
                                className="flex items-center gap-2 rounded-md border border-border px-3 py-2"
                            >
                                <Avatar openable person={request.person} size={24} />
                                <span className="min-w-0 flex-1">
                                    <span className={cn(settingType.body, "block truncate")}>
                                        <PersonName
                                            id={request.person.id}
                                            name={request.person.name}
                                        />
                                    </span>
                                    <span className={cn(settingType.hint, "block")}>
                                        {request.outgoing
                                            ? t("friends.youAsked")
                                            : t("friends.wantsAdding")}
                                    </span>
                                    {request.note ? (
                                        <span
                                            className={cn(
                                                settingType.small,
                                                "mt-1 block whitespace-pre-wrap break-words rounded bg-muted px-2 py-1"
                                            )}
                                            aria-label={t("friends.noteLabel")}
                                        >
                                            {request.note}
                                        </span>
                                    ) : null}
                                </span>
                                {!request.outgoing && (
                                    <Button
                                        size="xs"
                                        disabled={busy}
                                        onClick={() =>
                                            void act(() => respondToRequestAction(request.id, true))
                                        }
                                    >
                                        <UserPlus className="size-3.5" />
                                        {t("friends.accept")}
                                    </Button>
                                )}
                                <Button
                                    size="xs"
                                    variant="ghost"
                                    disabled={busy}
                                    aria-label={
                                        request.outgoing
                                            ? t("friends.withdraw")
                                            : t("friends.turnDown")
                                    }
                                    onClick={() =>
                                        void act(() => respondToRequestAction(request.id, false))
                                    }
                                >
                                    <X className="size-3.5" />
                                </Button>
                            </PersonRow>
                        ))}
                    </ul>
                )}

                {(people.length > 0 || query) && (
                    <div className="relative min-w-0">
                        <Search className="pointer-events-none absolute start-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                        <Input
                            type="search"
                            value={filter}
                            onChange={(event) => setFilter(event.target.value)}
                            maxLength={100}
                            placeholder={t("friends.filterPlaceholder")}
                            aria-label={t("friends.filterLabel")}
                            className="ps-7"
                        />
                    </div>
                )}

                {shown.length === 0 ? (
                    <p className={settingType.hint}>
                        {query ? t("friends.noMatch", { query }) : t("friends.empty")}
                    </p>
                ) : (
                    <>
                        <ul className="flex flex-col gap-1">
                            {removal.among(shown).map((friend) => (
                                <PersonRow
                                    as="li"
                                    key={friend.id}
                                    personId={friend.id}
                                    className="flex items-center gap-2 rounded-md border border-border px-3 py-2"
                                >
                                    <Avatar openable person={friend} size={24} />
                                    <span className="min-w-0 flex-1">
                                        <span
                                            className={cn(settingType.body, "block truncate")}
                                            title={friend.name}
                                        >
                                            <PersonName id={friend.id} name={friend.name} />
                                        </span>
                                        <span className={cn(settingType.hint, "block truncate")}>
                                            {friend.contact}
                                        </span>
                                    </span>
                                    <Button
                                        size="xs"
                                        variant="ghost"
                                        disabled={busy}
                                        aria-label={t("friends.removeNamed", { name: friend.name })}
                                        title={t("friends.remove")}
                                        onClick={() => void askToRemove(friend)}
                                    >
                                        <UserMinus className="size-3.5" />
                                    </Button>
                                </PersonRow>
                            ))}
                        </ul>
                        <MoreWhenSeen enabled={next !== null} loading={loading} onReach={loadMore}>
                            <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => void loadMore()}
                                disabled={loading}
                            >
                                {loading ? <Loader2 className="size-4 animate-spin" /> : null}
                                {t("friends.showMore")}
                            </Button>
                        </MoreWhenSeen>
                    </>
                )}

                {error && (
                    <p role="alert" className={settingType.error}>
                        {error}
                    </p>
                )}
            </CardBody>
            {confirmElement}
        </Card>
    );
}

/**
 * The foot of a list that loads itself.
 *
 * An observer rather than a scroll handler: the question is "is the end of the
 * list on screen", which is exactly what an intersection observer answers and
 * what a scroll listener has to work out for itself on every pixel. The button
 * inside stays, and not only as a fallback for a browser without the observer -
 * it is what somebody reaching the list by keyboard presses, and it is what says
 * there is more to come.
 */
function MoreWhenSeen({
    enabled,
    loading,
    onReach,
    children
}: {
    enabled: boolean;
    loading: boolean;
    onReach: () => void | Promise<void>;
    children: ReactNode;
}) {
    const foot = useRef<HTMLDivElement>(null);
    // Held in a ref so the observer is set up once per enabling rather than
    // re-created on every render of the list behind it.
    const reach = useRef(onReach);
    reach.current = onReach;

    useEffect(() => {
        const element = foot.current;
        if (!enabled || !element || typeof IntersectionObserver === "undefined") return;
        const observer = new IntersectionObserver(
            (entries) => {
                if (entries.some((entry) => entry.isIntersecting)) void reach.current();
            },
            // A little before it is actually reached, so the next page is on its
            // way while there is still list left to read.
            { rootMargin: "240px" }
        );
        observer.observe(element);
        return () => observer.disconnect();
    }, [enabled]);

    if (!enabled) return null;
    return (
        <div ref={foot} className="flex justify-center py-1">
            {loading ? <Loader2 className="size-4 animate-spin text-muted-foreground" /> : children}
        </div>
    );
}

/**
 * One box.
 *
 * There were two, and the second was the tell: a search that only finds people
 * who allow themselves to be found, and beside it a field for the ones who do
 * not. Both of them "add somebody", and nobody arriving at this screen could
 * have said which was which.
 *
 * So it is one field and one question - name, email or username. What matches is
 * offered as it is typed; what does not can still be asked for by the exact
 * handle, which is the only thing somebody who has hidden themselves ever hands
 * out. The answer to that one is deliberately the same sentence whether or not
 * anybody was there: a different reply for a hit and a miss is a way to discover
 * which usernames exist by typing them one after another.
 */
function AddFriend({
    exclude,
    onAsk
}: {
    exclude: readonly string[];
    onAsk: (run: () => Promise<{ error?: string }>) => Promise<boolean>;
}) {
    const t = useTranslations("account");
    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState("");
    // The note goes with whichever request is sent next, and is cleared once it
    // has gone - the same words are rarely right for two people.
    const [writing, setWriting] = useState(false);
    const [note, setNote] = useState("");
    const noteLength = normalizeFriendNote(note).length;
    const noteTooLong = noteLength > FRIEND_NOTE_MAX;
    const sent = () => {
        setNote("");
        setWriting(false);
    };
    const [found, setFound] = useState<readonly { id: string; name: string }[]>([]);
    const [looking, setLooking] = useState(false);
    const [said, setSaid] = useState("");
    useResetOnOpen(open, () => {
        setQuery("");
        setNote("");
        setSaid("");
    });
    const asked = useRef(0);

    useEffect(() => {
        const term = query.trim();
        const mine = ++asked.current;
        if (term.length < SHORTEST) {
            setFound([]);
            setLooking(false);
            return;
        }
        setLooking(true);
        const timer = setTimeout(async () => {
            const result = await searchPeopleAction(term);
            if (mine !== asked.current) return;
            setFound(result.results ?? []);
            setLooking(false);
        }, SEARCH_AFTER);
        return () => clearTimeout(timer);
    }, [query]);

    const offered = found.filter((person) => !exclude.includes(person.id));

    const askByHandle = async () => {
        const handle = query.trim();
        if (!handle || noteTooLong) return;
        const result = await runAction(() => requestFriendByUsernameAction(handle, note), setSaid);
        if (result?.error) setSaid(result.error);
        if (result?.said) {
            setSaid(result.said);
            setQuery("");
            sent();
        }
    };

    return (
        <>
            <div className="flex justify-end">
                <Button size="sm" onClick={() => setOpen(true)}>
                    <UserPlus className="size-4 shrink-0" />
                    {t("friends.addFriend")}
                </Button>
            </div>
            <Dialog open={open} onOpenChange={setOpen}>
                <DialogContent className="max-w-md">
                    <DialogHeader>
                        <DialogTitle>{t("friends.addFriend")}</DialogTitle>
                        <DialogDescription>{t("friends.addDescription")}</DialogDescription>
                    </DialogHeader>
                    <div className="flex flex-col gap-2">
                        <div className="flex items-center gap-2">
                            <div className="relative min-w-0 flex-1">
                                <Search className="pointer-events-none absolute start-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                                <Input
                                    value={query}
                                    onChange={(event) => {
                                        setQuery(event.target.value);
                                        setSaid("");
                                    }}
                                    onKeyDown={(event) => {
                                        if (event.key !== "Enter") return;
                                        event.preventDefault();
                                        void askByHandle();
                                    }}
                                    placeholder={t("friends.searchPlaceholder")}
                                    aria-label={t("friends.add")}
                                    className="ps-7"
                                />
                                {looking && (
                                    <Loader2 className="absolute end-2 top-1/2 size-3.5 -translate-y-1/2 animate-spin text-muted-foreground" />
                                )}
                            </div>
                            <Button
                                size="icon"
                                variant={writing ? "secondary" : "ghost"}
                                aria-label={t("friends.addNote")}
                                title={t("friends.addNote")}
                                aria-pressed={writing}
                                onClick={() => setWriting((open) => !open)}
                            >
                                <MessageSquarePlus className="size-4 shrink-0" />
                            </Button>
                            <Button
                                variant="secondary"
                                disabled={!query.trim() || noteTooLong}
                                onClick={() => void askByHandle()}
                                title={t("friends.askTitle")}
                            >
                                {t("friends.ask")}
                            </Button>
                        </div>

                        {writing && (
                            <div className="flex flex-col gap-1">
                                <Textarea
                                    value={note}
                                    onChange={(event) => setNote(event.target.value)}
                                    rows={3}
                                    aria-label={t("friends.noteLabel")}
                                    aria-invalid={noteTooLong || undefined}
                                    placeholder={t("friends.notePlaceholder")}
                                />
                                <span
                                    className={cn(
                                        settingType.small,
                                        "self-end tabular-nums",
                                        noteTooLong ? "text-danger" : "text-muted-foreground"
                                    )}
                                    aria-live="polite"
                                >
                                    {noteTooLong
                                        ? t("friends.noteTooLong", { max: FRIEND_NOTE_MAX })
                                        : t("friends.noteCount", {
                                              count: noteLength,
                                              max: FRIEND_NOTE_MAX
                                          })}
                                </span>
                            </div>
                        )}

                        {offered.length > 0 && (
                            <ul className="flex flex-col">
                                {offered.map((person) => (
                                    <li key={person.id}>
                                        <PersonRow
                                            as="button"
                                            personId={person.id}
                                            type="button"
                                            disabled={noteTooLong}
                                            onClick={async () => {
                                                const words = note;
                                                setQuery("");
                                                setSaid("");
                                                if (
                                                    await onAsk(() =>
                                                        requestFriendAction(person.id, words)
                                                    )
                                                )
                                                    sent();
                                            }}
                                            className={cn(
                                                settingType.body,
                                                "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-start transition-colors hover:bg-muted"
                                            )}
                                        >
                                            <Avatar person={person} size={20} />
                                            <span className="min-w-0 flex-1 truncate">
                                                <PersonName id={person.id} name={person.name} />
                                            </span>
                                            <UserPlus className="size-3.5 shrink-0 text-muted-foreground" />
                                        </PersonRow>
                                    </li>
                                ))}
                            </ul>
                        )}

                        <span className={settingType.hint}>{said || t("friends.hint")}</span>
                    </div>
                </DialogContent>
            </Dialog>
        </>
    );
}
