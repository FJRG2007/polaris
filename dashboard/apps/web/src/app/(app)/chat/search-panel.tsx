"use client";

/**
 * Looking for something somebody said, beside the conversation.
 *
 * A panel rather than a dialog, for the same reason threads are one: a search is
 * something you read *against* the room you are in, and a modal over it hides
 * the thing you are comparing to.
 *
 * It opens narrowed to the conversation you are in, because that is where nearly
 * every search starts - "where did they post that link" is almost always about
 * the room already on screen. One switch widens it to everywhere.
 *
 * The search runs when it is asked to rather than on every keystroke: a term of
 * one letter matches most of the archive, and running that against every
 * conversation somebody can reach is a query nobody wanted.
 */

import * as core from "@polaris/core";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useChat } from "./chat-context";
import { PersonName } from "@/components/person-name";
import { PersonPressable } from "@/components/person-press";
import { DirectoryPicker, type PickedPerson } from "@/components/directory-picker";
import { searchPeopleAction } from "./actions";
import { searchChat, stillMatches } from "./sealed-search";
import { unlockProofFor } from "./lock-session";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useOpenedWithin } from "./opened-sealed";
import { useChatStream } from "./use-chat-stream";
import type { ChatSearchHit } from "@/lib/chat/search";
import { MessageTime } from "@/components/message-time";
import { referenced } from "./message-references";
import { RichText } from "@/components/rich-text/rich-text";
import { Hash, Loader2, Search, Users, X } from "lucide-react";
import { SidePane } from "./side-pane";
import { Button, Input, SegmentedControl, cn, DateInput } from "@polaris/ui";

/** Wide enough for a line of a message and its filters, narrow enough to leave
 *  the conversation it is searching beside it. */
const SEARCH_PANE = { min: 280, max: 520, fallback: 320 };

export function SearchPanel({
    channelId,
    channelName,
    initialTerm = "",
    initialHas = "any",
    onClose,
    onOpen
}: {
    /** The conversation the panel opened over, which is what it narrows to
     *  first. */
    channelId: string;
    channelName: string;
    /** What was typed into the header's box before the panel opened, searched
     *  for straight away so Enter there is the search, not a second step. */
    initialTerm?: string;
    /** What the messages must carry, set before the panel opens - the info
     *  page's photos, files and links - and searched for straight away. */
    initialHas?: core.ChatSearchAttachment;
    onClose: () => void;
    /** Go to a hit. The panel stays open: somebody working through results
     *  wants the next one to still be there. */
    onOpen: (hit: ChatSearchHit) => void;
}) {
    const t = useTranslations("chat");
    const { viewerId } = useChat();
    const [term, setTerm] = useState(initialTerm);
    const [here, setHere] = useState(true);
    const [author, setAuthor] = useState<PickedPerson | null>(null);
    const [has, setHas] = useState<core.ChatSearchAttachment>(initialHas);
    const [after, setAfter] = useState("");
    const [before, setBefore] = useState("");
    const [hits, setHits] = useState<readonly ChatSearchHit[] | null>(null);
    const [busy, setBusy] = useState(false);
    // A sealed hit shows what it opens to here; one found by its words that no longer holds them is left out.
    const openedHits = useOpenedWithin(hits);
    const shownHits = useMemo(
        () => openedHits?.filter((hit) => stillMatches(hit, term)) ?? null,
        [openedHits, term]
    );

    const query = useMemo(
        () => ({
            term,
            channelId: here ? channelId : null,
            authorId: author?.id ?? null,
            has,
            after: after || null,
            before: before || null
        }),
        [after, author, before, channelId, has, here, term]
    );

    // Nothing is narrowed and nothing is asked for. Searching then would fetch
    // the newest fifty messages of everything, which is the rail's job.
    const empty = core.chatSearchIsEmpty(core.chatSearchSchema.parse(query));

    const run = async () => {
        if (empty) return;
        setBusy(true);
        const found = await searchChat(query, unlockProofFor(channelId)).finally(() =>
            setBusy(false)
        );
        setHits(found);
    };

    // A result somebody edited or deleted after the search ran. Asked again
    // rather than patched, so a deleted message leaves the list and an edited
    // one is matched against its new words - the server already knows whether
    // it still answers the question.
    const asked = useRef(query);
    asked.current = query;
    useChatStream(
        useCallback(
            (frame) => {
                if (frame.kind !== "posted" || !frame.changed || !hits?.length) return;
                const stale = hits.some((hit) => {
                    const named = frame.changed?.[hit.channelId];
                    return (
                        named !== undefined &&
                        (named.length === 0 || named.includes(hit.message.id))
                    );
                });
                if (!stale) return;
                const query = asked.current;
                void searchChat(query, unlockProofFor(channelId)).then((found) => {
                    if (asked.current === query) setHits(found);
                });
            },
            [hits]
        )
    );

    // A filter changed while results are on screen: they are now answering a
    // question nobody asked. Cleared rather than silently stale.
    useEffect(() => {
        setHits(null);
    }, [query]);

    // Once, on opening with a term from the header. After the clear above, so
    // the first answer is not wiped by it.
    useEffect(() => {
        if (initialTerm.trim() || initialHas !== "any") void run();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    return (
        <SidePane
            pane="search"
            bounds={SEARCH_PANE}
            // The whole screen on a phone, where the conversation steps aside.
            beside="md"
            label={t("search.searchWidth")}
            className="min-w-0 border-s border-border"
        >
            <div className="flex h-header shrink-0 items-center gap-2 border-b border-border px-3">
                <Search className="size-4 shrink-0 text-muted-foreground" />
                <span className="text-sm font-semibold">{t("search.search")}</span>
                <button
                    type="button"
                    aria-label={t("search.closeSearch")}
                    onClick={onClose}
                    className="ms-auto rounded p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                >
                    <X className="size-4" />
                </button>
            </div>

            <div className="flex flex-col gap-2 border-b border-border p-3">
                <form
                    onSubmit={(event) => {
                        event.preventDefault();
                        void run();
                    }}
                >
                    <Input
                        value={term}
                        autoFocus
                        placeholder={t("search.whatWasSaid")}
                        aria-label={t("search.whatWasSaid")}
                        onChange={(event) => setTerm(event.target.value)}
                    />
                </form>

                <SegmentedControl
                    size="sm"
                    aria-label={t("search.whereToLook")}
                    value={here ? "here" : "everywhere"}
                    onValueChange={(value) => setHere(value === "here")}
                    options={[
                        { value: "here", label: t("search.thisConversation"), title: channelName },
                        { value: "everywhere", label: t("search.everywhere") }
                    ]}
                />

                {/* One person at most: "from either of these two" is a
                    question nobody asks a chat search. */}
                <DirectoryPicker
                    mode="multiple"
                    label={t("search.fromSomebodyInParticular")}
                    max={1}
                    picked={author ? [author] : []}
                    onChange={(picked) => setAuthor(picked.at(-1) ?? null)}
                    search={searchPeopleAction}
                />

                <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                    {t("search.carrying")}
                    <SegmentedControl
                        size="sm"
                        aria-label={t("search.whatTheMessageCarries")}
                        value={has}
                        onValueChange={setHas}
                        options={core.CHAT_SEARCH_ATTACHMENTS.map((value) => ({
                            value,
                            label: t(`search.attachments.${value}`)
                        }))}
                    />
                </label>

                <div className="flex items-center gap-2">
                    <label className="flex min-w-0 flex-1 flex-col gap-1 text-xs text-muted-foreground">
                        {t("search.after")}
                        <DateInput
                            mode="date"
                            value={after}
                            aria-label={t("search.onOrAfter")}
                            onChange={(event) => setAfter(event.target.value)}
                        />
                    </label>
                    <label className="flex min-w-0 flex-1 flex-col gap-1 text-xs text-muted-foreground">
                        {t("search.before")}
                        <DateInput
                            mode="date"
                            value={before}
                            aria-label={t("search.onOrBefore")}
                            onChange={(event) => setBefore(event.target.value)}
                        />
                    </label>
                </div>

                <Button size="sm" disabled={empty || busy} onClick={() => void run()}>
                    {busy && <Loader2 className="size-4 animate-spin" />}
                    {t("search.search")}
                </Button>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
                {shownHits === null ? (
                    <p className="px-3 py-6 text-center text-xs text-muted-foreground">
                        {empty
                            ? t("search.typeSomethingOrPickWho")
                            : t("search.pressSearchWhenTheFilters")}
                    </p>
                ) : shownHits.length === 0 ? (
                    <p className="px-3 py-6 text-center text-xs text-muted-foreground">
                        {t("search.nothingMatchesThat")}
                    </p>
                ) : (
                    <ol className="flex flex-col">
                        {shownHits.map((hit) => (
                            // The whole row opens the hit, and the author's name
                            // in it opens their card: a button cannot hold a
                            // button, so the row's is laid over it and the name
                            // is lifted above that.
                            <li
                                key={hit.message.id}
                                onClick={() => onOpen(hit)}
                                className="relative cursor-pointer border-b border-border transition-colors hover:bg-card-hover"
                            >
                                <button
                                    type="button"
                                    aria-label={t("messageList.goToTheOriginalMessage")}
                                    aria-describedby={`search-hit-${hit.message.id}`}
                                    className="absolute inset-0 rounded-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
                                />
                                <div
                                    id={`search-hit-${hit.message.id}`}
                                    className="relative flex w-full flex-col gap-0.5 px-3 py-2 text-start"
                                >
                                    <span className="flex items-center gap-1.5 text-[0.6875rem] text-muted-foreground">
                                        {hit.inSpace ? (
                                            <Hash className="size-3 shrink-0" />
                                        ) : (
                                            <Users className="size-3 shrink-0" />
                                        )}
                                        <span className="min-w-0 truncate" title={hit.channelName}>
                                            {hit.channelName}
                                        </span>
                                        <MessageTime
                                            iso={hit.message.createdAt}
                                            className="shrink-0 whitespace-nowrap"
                                        />
                                    </span>
                                    <PersonPressable
                                        person={{
                                            id: hit.message.authorId,
                                            name:
                                                hit.message.authorName ??
                                                t("messageList.somebodyWhoHasLeft2")
                                        }}
                                        channelId={hit.channelId}
                                        className="self-start"
                                    >
                                        <span
                                            className={cn(
                                                "text-xs font-medium",
                                                hit.message.authorId === viewerId && "text-primary"
                                            )}
                                        >
                                            <PersonName
                                                id={hit.message.authorId}
                                                name={
                                                    hit.message.authorName ??
                                                    t("messageList.somebodyWhoHasLeft2")
                                                }
                                            />
                                        </span>
                                    </PersonPressable>
                                    {/* Clamped rather than truncated: a hit is
                                        usually a paragraph, and one line of it
                                        is rarely the line that matched. */}
                                    <span className="line-clamp-3 text-xs text-muted-foreground">
                                        <RichText
                                            value={hit.message.body}
                                            references={referenced(hit.message)}
                                            flaggedLinks={hit.message.flaggedLinks}
                                        />
                                    </span>
                                </div>
                            </li>
                        ))}
                    </ol>
                )}
            </div>
        </SidePane>
    );
}
