"use client";

/**
 * Sending a message on to somewhere else.
 *
 * The list is the conversations this person is already in, because that is what
 * forwarding is: moving something you can read into somewhere you can write. It
 * is not a way to reach a room you are not in.
 *
 * Three things about how it is arranged, all of them the same lesson - a flat
 * list of everything is only usable while you have almost nothing.
 *
 * **People come with their faces on.** A row that says a name and nothing else
 * is read letter by letter; a row with a face is recognized. The dot on the face
 * is whether they are there, which is most of what decides whether forwarding
 * something to them is worth doing right now.
 *
 * **Servers are a step, not a section.** Somebody in four servers of thirty
 * channels each was shown a hundred and twenty rows, and the four people they
 * actually talk to were somewhere underneath. So a server is one row, and its
 * channels appear when it is opened. Typing still searches everything at once -
 * the step is for browsing, and nobody browses to something they can name.
 *
 * **Several at a time.** "Look at this" is rarely addressed to one person, and
 * sending the same message four times through four openings of the same dialog
 * is the kind of thing people stop bothering with.
 */

import * as core from "@polaris/core";
import type { ChatSentTranslation } from "@polaris/core";
import { searchItems, type SearchField } from "@polaris/core/search-text";
import { useLocale, useTranslations } from "@/components/i18n/i18n-provider";
import { useChat } from "./chat-context";
import { forwardAction, sealedTargetsAction } from "./actions";
import { forwardSealed, sealedCarryBlock } from "./forward-sealed";
import { notUploadedSaid } from "./send-with-files";
import { sealedChatActive, sealsSendsIn } from "@/lib/chat/e2ee/sealed-chat";
import { unlockProofFor } from "./lock-session";
import { fitsLength, sentRecord } from "./outgoing-translation";
import { runAction } from "@/lib/run-action";
import { plainText } from "@/components/rich-text/excerpt";
import { useEffect, useMemo, useRef, useState } from "react";
import type { TranslationOutcome } from "@/lib/text-translation/queue";
import { useTextTranslator } from "@/components/text-translation/provider";
import { languageLabel } from "@/components/text-translation/language-select";
import { translateMarkdown } from "@/components/rich-text/translate-markdown";
import { Avatar, AvatarStack } from "@/components/avatar";
import { SpaceFace } from "./space-face";
import type { ChatMessageView } from "@/lib/chat/messages";
import { listedTargets, type Target } from "./forward-targets";
import { PersonName, PersonRow } from "@/components/person-name";
import {
    ChevronLeft,
    ChevronRight,
    Forward,
    Hash,
    Languages,
    Loader2,
    LockKeyhole,
    Volume2
} from "lucide-react";
import {
    Button,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    Input,
    cn
} from "@polaris/ui";

const TARGET_FIELDS: readonly SearchField<Target>[] = [
    { text: (target) => target.name },
    { text: (target) => target.place }
];

/**
 * The note translated for the destinations that send in another language,
 * one answer per language rather than per destination - four rooms that all
 * go out in German ask once. Only ever on screen for the note and the choice
 * it was asked for: changing either drops it.
 */
type NoteReview = {
    readonly note: string;
    readonly outcomes: ReadonlyMap<string, TranslationOutcome>;
    /** The languages whose translation runs past a destination's limit. */
    readonly tooLong: ReadonlySet<string>;
};

/** What one destination is sent: its translation and the record of it, or
 *  the note as written and no record. */
function noteFor(
    note: string,
    to: string | null,
    review: NoteReview | null
): { note: string; translation?: ChatSentTranslation } {
    const outcome = review && to ? review.outcomes.get(to) : undefined;
    if (!review || !to || outcome?.kind !== "translated" || review.tooLong.has(to)) return { note };
    const translation = sentRecord(
        {
            source: review.note,
            to,
            phase: "ready",
            text: outcome.text,
            detected: outcome.detected
        },
        review.note
    );
    return translation ? { note: outcome.text, translation } : { note };
}

export function ForwardDialog({
    message,
    onOpenChange,
    onSent
}: {
    /** The message being forwarded. Null closes the dialog - one prop rather
     *  than a boolean beside it, so the two cannot disagree. */
    message: ChatMessageView | null;
    onOpenChange: (open: boolean) => void;
    onSent: () => void;
}) {
    const t = useTranslations("chat");
    const locale = useLocale();
    const translator = useTextTranslator();
    const { channels, spaces, rulesFor } = useChat();
    const [chosen, setChosen] = useState<readonly string[]>([]);
    /** The server being looked inside, or null at the top level. */
    const [inside, setInside] = useState<string | null>(null);
    const [note, setNote] = useState("");
    const [query, setQuery] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [translating, setTranslating] = useState(false);
    const [review, setReview] = useState<NoteReview | null>(null);
    /** Which translation is the current one; an answer for a note or a choice
     *  since changed is dropped rather than shown. */
    const asked = useRef(0);
    /** The destinations that take only sealed writes, by the server's answer;
     *  null until it comes. */
    const [sealedTargets, setSealedTargets] = useState<ReadonlySet<string> | null>(null);

    /** Anything changed under a translation makes it a translation of
     *  something else. */
    const dropReview = () => {
        asked.current += 1;
        setReview(null);
        setTranslating(false);
    };

    /**
     * Nothing carried from the last time this was open.
     *
     * The dialog is not unmounted when it closes - `message` is what opens it,
     * and the component stays there holding whatever was typed into it. So the
     * reply meant for one person was still in the box, focused, when the next
     * one opened, one press from being sent to somebody it was not about; and a
     * forward canceled with three conversations chosen offered to send the next
     * message to those same three.
     *
     * Keyed on the message rather than only on closing, so a dialog reopened
     * straight onto a different message starts clean as well.
     */
    useEffect(() => {
        setChosen([]);
        setNote("");
        setQuery("");
        setInside(null);
        setError("");
        asked.current += 1;
        setReview(null);
        setTranslating(false);
    }, [message?.id]);

    // A forum takes posts, not loose messages: nothing is forwarded into one.
    const open = useMemo(
        () =>
            channels.filter(
                (channel) =>
                    !channel.archived && !channel.matchRoom && !core.isForumKind(channel.kind)
            ),
        [channels]
    );

    /**
     * Which destinations are sealed, asked once per opening: a sealed one is
     * forwarded as a new sealed message from this page (`forward-sealed.ts`),
     * and one this page cannot seal into is shown disabled with the reason,
     * never offered and then refused.
     */
    const opened = message !== null;
    useEffect(() => {
        if (!opened) return;
        let live = true;
        setSealedTargets(null);
        sealedTargetsAction(open.slice(0, 500).map((channel) => channel.id))
            .then((answer) => live && setSealedTargets(new Set(answer.sealed ?? [])))
            .catch(() => live && setSealedTargets(new Set()));
        return () => {
            live = false;
        };
    }, [opened, open]);

    /** Why a destination cannot take this message, or null when it can. */
    const blockOf = (id: string): string | null => {
        if (!message || !sealedTargets?.has(id)) return null;
        if (!sealedChatActive()) return t("forward.sealedNotHere");
        const carry = sealedCarryBlock(message);
        if (carry === "poll") return t("forward.sealedNoPoll");
        if (carry === "location") return t("forward.sealedNoLocation");
        if (carry === "unopened") return t("forward.sealedNotOpened");
        return null;
    };

    /** Everywhere this message can go, as one flat list. What the search reads,
     *  and what the browse is carved back out of. */
    const targets = useMemo<readonly Target[]>(() => {
        const places = new Map(spaces.map((space) => [space.id, space.name]));
        return open.map((channel) => ({
            id: channel.id,
            name: channel.name,
            kind: channel.kind as Target["kind"],
            spaceId: channel.spaceId,
            people: channel.spaceId ? [] : channel.others,
            place: channel.spaceId ? (places.get(channel.spaceId) ?? null) : null
        }));
    }, [open, spaces]);

    /**
     * Ranked rather than filtered.
     *
     * Somebody forwarding a message is typing a room name from memory, into a
     * box, in a hurry - so a missing accent, two words the other way round or a
     * transposed letter in the name still find it, and the best match is first
     * rather than wherever the array put it.
     *
     * It reads the flat list on purpose. Typing is how somebody reaches a
     * channel buried three servers down without opening three servers.
     */
    const searching = query.trim().length > 0;
    const found = useMemo(
        () => (searching ? searchItems(targets, query, TARGET_FIELDS) : []),
        [targets, query, searching]
    );

    /** What is on screen right now, which is one of three things. */
    const listed = listedTargets(targets, { found: searching ? found : null, inside });

    const openServers = !searching && !inside && spaces.length > 0;

    const pick = (id: string) => {
        if (blockOf(id)) return;
        dropReview();
        setChosen((current) =>
            current.includes(id) ? current.filter((one) => one !== id) : [...current, id]
        );
    };

    /** Where it is actually going: never a destination found blocked after it was picked. */
    const going = chosen.filter((id) => blockOf(id) === null);

    /** The language a destination sends this person's words out in, or null
     *  where they go as written. Read tolerantly: a list cached before the
     *  setting existed has no `translation` on its rows. */
    const languageOf = (id: string): string | null =>
        open.find((channel) => channel.id === id)?.translation?.outgoing ?? null;

    /**
     * Forward pressed. The note follows each destination's outgoing language
     * the way the composer does: translated once per language, shown, and only
     * then sent - nothing goes out translated without having been on screen.
     * A destination already in that language, or one whose translation failed,
     * gets the note as written and no record.
     */
    const send = async () => {
        if (!message || going.length === 0) return;
        const text = note.trim();
        const wanted =
            translator && text
                ? [...new Set(going.map(languageOf))].filter((to): to is string => to !== null)
                : [];
        if (!translator || wanted.length === 0) return deliver(null);
        const ticket = ++asked.current;
        setTranslating(true);
        setError("");
        const answers = await Promise.all(
            wanted.map(async (to) => {
                // Going into a sealed conversation (or one not yet known not to
                // be): translated on this device only, never on the server.
                const deviceOnly = going.some(
                    (id) => languageOf(id) === to && (sealedTargets === null || sealedTargets.has(id))
                );
                const outcome: TranslationOutcome = await translateMarkdown(text, (words) =>
                    translator.translate(words, to, { deviceOnly })
                ).catch(() => ({ kind: "failed", message: null }));
                return [to, outcome] as const;
            })
        );
        if (ticket !== asked.current) return;
        setTranslating(false);
        const outcomes = new Map(answers);
        const tooLong = new Set(
            answers
                .filter(
                    ([to, outcome]) =>
                        outcome.kind === "translated" &&
                        going.some((id) => {
                            const channel = open.find((one) => one.id === id);
                            return (
                                channel !== undefined &&
                                languageOf(id) === to &&
                                !fitsLength(outcome.text, rulesFor(channel).maxMessageLength)
                            );
                        })
                )
                .map(([to]) => to)
        );
        // Every one already in its language: there is nothing to choose.
        if ([...outcomes.values()].every((outcome) => outcome.kind === "same"))
            return deliver(null);
        setReview({ note: text, outcomes, tooLong });
    };

    /** Sends to every destination: each its translation when `translations`
     *  holds one for its language, the note as written otherwise. */
    const nameOf = (id: string): string =>
        targets.find((target) => target.id === id)?.name ?? t("forward.aConversation");

    const deliver = async (translations: NoteReview | null) => {
        if (!message || going.length === 0) return;
        setBusy(true);
        setError("");
        // One at a time rather than one request carrying a list: each is asked
        // and answered on its own, so a channel that refuses takes only itself
        // down and the person is told which one it was.
        const refused: string[] = [];
        /** Forwarded, but the note after it did not go: not tried again, or the copy would go twice. */
        const noteLost: string[] = [];
        const proof = unlockProofFor(message.channelId);
        for (const id of going) {
            const words = noteFor(note, languageOf(id), translations);
            // A page that seals sends there seals the forward too, never a plain write
            // the server would refuse. Not knowing counts as sealing, as a send does.
            const seals = sealedTargets?.has(id) || (await sealsSendsIn(id).catch(() => true));
            if (seals) {
                const result = await forwardSealed({
                    message,
                    channelId: id,
                    proof,
                    note: words.note,
                    ...(words.translation ? { translation: words.translation } : {}),
                    notSent: t("forward.notSentTo", { name: nameOf(id) }),
                    notUploaded: (sent, name) =>
                        notUploadedSaid(sent, {
                            noAnswer: t("channelView.fileNoAnswer", { name }),
                            dropped: t("channelView.fileDropped", { name }),
                            notSent: t("channelView.fileNotSent", { name })
                        })
                }).catch(() => ({ error: t("forward.notSentTo", { name: nameOf(id) }) }));
                if (result.error) refused.push(id);
                else if ("noteLost" in result && result.noteLost) noteLost.push(id);
                continue;
            }
            const result = await runAction(
                () => forwardAction({ messageId: message.id, channelId: id, ...words }, proof),
                () => undefined
            );
            if (!result || result.error) refused.push(id);
        }
        setBusy(false);
        dropReview();
        const named = refused.map(nameOf);
        if (noteLost.length > 0 && refused.length === 0) {
            // The forward is there; only the words about it are not. Nothing is left to send again.
            setError(t("forward.noteNotSentTo", { names: noteLost.map(nameOf).join(", ") }));
            setChosen([]);
            onSent();
            return;
        }
        if (refused.length === going.length) {
            setError(
                refused.length === 1
                    ? t("forward.notSentTo", { name: named[0] })
                    : t("forward.notSentToAny")
            );
            return;
        }
        if (refused.length > 0) {
            // Partly through is the case worth being exact about: saying "sent"
            // would leave somebody believing a person heard from them who did
            // not, and saying "failed" would send it twice to everybody else.
            // So the ones that went are dropped from the choice and only the
            // ones that did not are left selected, ready to try again.
            const lost = noteLost.length > 0 ? ` ${t("forward.noteNotSentTo", { names: noteLost.map(nameOf).join(", ") })}` : "";
            setError(`${t("forward.sentExceptTo", { names: named.join(", ") })}${lost}`);
            setChosen(refused);
            return;
        }
        onOpenChange(false);
        onSent();
    };

    const place = spaces.find((space) => space.id === inside);

    /** Whether any chosen destination is sealed: it arrives as a copy there, not quoted. */
    const anySealed = going.some((id) => sealedTargets?.has(id));

    return (
        <Dialog open={message !== null} onOpenChange={onOpenChange}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>{t("forward.forwardThisMessage")}</DialogTitle>
                    <DialogDescription>{t("forward.itArrivesQuotedSoWho")}</DialogDescription>
                </DialogHeader>

                <div className="flex flex-col gap-3">
                    <Input
                        value={query}
                        placeholder={t("forward.findAPersonAGroup")}
                        aria-label={t("forward.findAPersonAGroup")}
                        onChange={(event) => setQuery(event.target.value)}
                    />

                    {inside && !searching && (
                        <button
                            type="button"
                            onClick={() => setInside(null)}
                            className="flex items-center gap-1.5 self-start text-xs text-muted-foreground transition-colors hover:text-foreground"
                        >
                            <ChevronLeft className="size-3.5 shrink-0" />
                            {place?.name ?? t("forward.back")}
                        </button>
                    )}

                    <ul className="max-h-64 overflow-y-auto overscroll-contain rounded-md border border-border">
                        {openServers &&
                            spaces
                                .filter((space) => !space.archived)
                                .map((space) => (
                                    <li key={space.id}>
                                        <button
                                            type="button"
                                            onClick={() => setInside(space.id)}
                                            className="flex w-full items-center gap-2 px-3 py-2 text-start text-sm transition-colors hover:bg-muted"
                                        >
                                            <SpaceFace space={space} />
                                            <span
                                                className="min-w-0 flex-1 truncate"
                                                title={space.name}
                                            >
                                                {space.name}
                                            </span>
                                            {/* How many of the chosen are in
                                            there, so a server closed over a
                                            choice does not hide it. */}
                                            {targets.some(
                                                (target) =>
                                                    target.spaceId === space.id &&
                                                    chosen.includes(target.id)
                                            ) && (
                                                <span className="min-w-0 max-w-full shrink-0 truncate rounded bg-primary/15 px-1.5 text-[0.6875rem] text-primary" title={t("forward.chosen")}>
                                                    {t("forward.chosen")}
                                                </span>
                                            )}
                                            <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
                                        </button>
                                    </li>
                                ))}

                        {listed.length === 0 && !openServers ? (
                            <li className="px-3 py-6 text-center text-xs text-muted-foreground">
                                {searching
                                    ? t("forward.nothingMatchesThat")
                                    : t("forward.nothingToForwardToYet")}
                            </li>
                        ) : (
                            listed.map((target) => {
                                // A conversation with exactly one other person in
                                // it is that person, so the row carries their
                                // name. A group or a channel is nobody's.
                                const personId =
                                    target.people.length === 1
                                        ? (target.people[0]?.id ?? null)
                                        : null;
                                // Shown, and said why, rather than left out: somebody
                                // looking for that conversation finds it and the reason.
                                const blocked = blockOf(target.id);
                                return (
                                    <li key={target.id}>
                                        <PersonRow
                                            as="button"
                                            personId={personId}
                                            type="button"
                                            onClick={() => pick(target.id)}
                                            disabled={blocked !== null}
                                            aria-pressed={blocked === null && chosen.includes(target.id)}
                                            className={cn(
                                                "flex w-full items-center gap-2 rounded-md px-3 py-2 text-start text-sm transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:bg-transparent",
                                                blocked === null && chosen.includes(target.id) && "bg-card-hover"
                                            )}
                                        >
                                            <Face target={target} />
                                            <span className="flex min-w-0 flex-1 flex-col">
                                                <span className="truncate" title={target.name}>
                                                    <PersonName id={personId} name={target.name} />
                                                </span>
                                                {/* Only while searching: inside a
                                                server every row is in it, and
                                                repeating its name on all thirty
                                                is noise. */}
                                                {searching && target.place && (
                                                    <span className="truncate text-xs text-muted-foreground">
                                                        {target.place}
                                                    </span>
                                                )}
                                                {blocked && (
                                                    <span className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
                                                        <LockKeyhole className="size-3 shrink-0" aria-hidden />
                                                        <span className="min-w-0 truncate" title={blocked}>
                                                            {blocked}
                                                        </span>
                                                    </span>
                                                )}
                                            </span>
                                            {blocked === null && chosen.includes(target.id) && (
                                                <span className="min-w-0 max-w-full shrink-0 truncate text-[0.6875rem] text-primary" title={t("forward.chosen")}>
                                                    {t("forward.chosen")}
                                                </span>
                                            )}
                                        </PersonRow>
                                    </li>
                                );
                            })
                        )}
                    </ul>

                    <Input
                        value={note}
                        placeholder={t("forward.saySomethingAboutItOptional")}
                        aria-label={t("forward.saySomethingAboutIt")}
                        onChange={(event) => {
                            dropReview();
                            setNote(event.target.value);
                        }}
                    />

                    {anySealed && (
                        <p className="flex min-w-0 items-start gap-1.5 text-xs text-muted-foreground">
                            <LockKeyhole className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                            <span className="min-w-0">{t("forward.sealedArrivesAsCopy")}</span>
                        </p>
                    )}

                    {translating && (
                        <p
                            aria-live="polite"
                            className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground"
                        >
                            <Languages className="size-3.5 shrink-0" aria-hidden />
                            <span className="min-w-0 truncate">{t("forward.translatingNote")}</span>
                        </p>
                    )}

                    {review && (
                        <NoteReviewPanel
                            review={review}
                            busy={busy}
                            namesFor={(to) =>
                                going
                                    .filter((id) => languageOf(id) === to)
                                    .map((id) => targets.find((target) => target.id === id)?.name)
                                    .filter((name): name is string => Boolean(name))
                                    .join(", ")
                            }
                            locale={locale}
                            onKeepEditing={dropReview}
                            onSendAsWritten={() => void deliver(null)}
                            onSendTranslation={() => void deliver(review)}
                        />
                    )}

                    {error && (
                        <p role="alert" className="text-sm text-danger">
                            {error}
                        </p>
                    )}
                </div>

                <DialogFooter>
                    <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
                        {t("forward.cancel")}
                    </Button>
                    <Button
                        size="sm"
                        disabled={busy || translating || review !== null || going.length === 0}
                        onClick={() => void send()}
                    >
                        {busy || translating ? (
                            <Loader2 className="size-4 animate-spin" />
                        ) : (
                            <Forward className="size-4" />
                        )}
                        {going.length > 1
                            ? t("forward.forwardTo", { count: going.length })
                            : t("forward.forward")}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

/**
 * The note in each language it is about to go out in, before anything leaves.
 * A language whose translation failed says so and that it goes as written; a
 * language it was already in is not shown, since nothing changes there.
 */
function NoteReviewPanel({
    review,
    busy,
    namesFor,
    locale,
    onKeepEditing,
    onSendAsWritten,
    onSendTranslation
}: {
    review: NoteReview;
    busy: boolean;
    namesFor: (to: string) => string;
    locale: string;
    onKeepEditing: () => void;
    onSendAsWritten: () => void;
    onSendTranslation: () => void;
}) {
    const t = useTranslations("chat");
    const shown = [...review.outcomes].filter(([, outcome]) => outcome.kind !== "same");
    const anyTranslated = shown.some(
        ([to, outcome]) => outcome.kind === "translated" && !review.tooLong.has(to)
    );
    return (
        <div
            role="region"
            aria-label={t("forward.noteReview")}
            aria-live="polite"
            className="flex flex-col gap-2 rounded-md border border-border bg-card px-3 py-2"
        >
            {shown.map(([to, outcome]) => {
                const language = languageLabel(to, locale);
                const names = namesFor(to);
                const translated = outcome.kind === "translated" && !review.tooLong.has(to);
                return (
                    <div key={to} className="flex min-w-0 flex-col gap-1">
                        <p className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-muted-foreground">
                            <Languages className="size-3.5 shrink-0" aria-hidden />
                            <span className="min-w-0 truncate" title={names}>
                                {translated
                                    ? t("translation.previewTitle", { language })
                                    : outcome.kind === "translated"
                                      ? t("forward.noteTooLongFor", { names })
                                      : t("forward.noteFailedFor", { names })}
                            </span>
                        </p>
                        {translated && outcome.kind === "translated" && (
                            <>
                                <p
                                    className="truncate text-[0.6875rem] text-foreground-subtle"
                                    title={names}
                                >
                                    {t("forward.noteGoesTo", { names })}
                                </p>
                                <p
                                    data-testid="forward-note-translation"
                                    className="max-h-32 overflow-y-auto overscroll-contain whitespace-pre-wrap break-words text-sm"
                                >
                                    {plainText(outcome.text)}
                                </p>
                            </>
                        )}
                    </div>
                );
            })}
            <div className="flex flex-wrap items-center justify-end gap-2">
                <Button variant="ghost" size="xs" onClick={onKeepEditing}>
                    {t("translation.keepEditing")}
                </Button>
                <Button
                    variant={anyTranslated ? "outline" : "primary"}
                    size="xs"
                    disabled={busy}
                    onClick={onSendAsWritten}
                >
                    {t("translation.sendAsWritten")}
                </Button>
                {anyTranslated && (
                    <Button size="xs" disabled={busy} onClick={onSendTranslation} autoFocus>
                        {t("translation.sendTranslation")}
                    </Button>
                )}
            </div>
        </div>
    );
}

/** What a row is: somebody's face, several faces, or the mark of a room. */
function Face({ target }: { target: Target }) {
    if (target.people.length > 1) return <AvatarStack people={target.people} size={22} />;
    const person = target.people[0];
    // The dot on the face is drawn by the avatar itself, from the same live
    // presence every other face on screen reads.
    if (person) return <Avatar person={person} size={22} />;
    return target.kind === "voice" ? (
        <Volume2 className="size-3.5 shrink-0 text-muted-foreground" />
    ) : (
        <Hash className="size-3.5 shrink-0 text-muted-foreground" />
    );
}
