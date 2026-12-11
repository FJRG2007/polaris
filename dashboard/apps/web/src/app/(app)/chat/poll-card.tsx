"use client";

/**
 * A poll, under the question that is the message itself.
 *
 * The card draws only the answers and what has become of them: the question is
 * the message body above it, rendered by the same code that renders every other
 * message, which is why a poll needs no special case in search, in a quote or in
 * the conversation list.
 *
 * A press votes immediately and the bars move under the finger, the same way a
 * reaction does - there is no second button to confirm with, because the one
 * thing worse than a mis-click on a poll is a vote somebody thought they had
 * cast and had not. It is put back if the server refuses, and the live frame
 * replaces the guess with the count a moment later either way.
 *
 * A poll that hides its results shows no bars and no numbers while it runs, only
 * which answer this reader picked. The count of people who have voted is still
 * shown, because that says how many have taken part rather than what any of them
 * chose, and it is the thing people actually want to know while one is open.
 */

import * as actions from "./actions";
import { keepTexts } from "./opened-sealed";
import * as sealedVotes from "./sealed-votes";
import { useSealedChatActive } from "./sealed-active";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Button, cn } from "@polaris/ui";
import { useChatStream } from "./use-chat-stream";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ChatPollView } from "@/lib/chat/polls";
import { RelativeTime } from "@/components/relative-time";
import type { ChatMessageView } from "@/lib/chat/messages";
import { PollVotersDialog } from "./poll-voters-dialog";
import { BarChart3, Check, CircleSlash, EyeOff, Loader2, Users } from "lucide-react";

export function PollCard({
    message,
    poll,
    canPost,
    canEnd,
    onError
}: {
    message: ChatMessageView;
    poll: ChatPollView;
    /** Whether this reader may take part at all. A room they may read and not
     *  write in is a room they may read a poll in and not answer it. */
    canPost: boolean;
    /** Whether they may close it early: whoever asked it, and whoever moderates
     *  the room. */
    canEnd: boolean;
    onError: (message: string) => void;
}) {
    const t = useTranslations("chat");
    /**
     * What the card is drawing, which is the server's answer until somebody
     * presses something and this reader's guess for the moment after that.
     *
     * Replaced whenever the message reloads, so the guess never outlives the
     * real count: the live frame that follows a vote brings everybody's.
     */
    const [shown, setShown] = useState<ChatPollView>(poll);
    const [busy, setBusy] = useState(false);
    const [ending, setEnding] = useState(false);
    const [listing, setListing] = useState(false);
    useEffect(() => setShown(poll), [poll]);

    /**
     * A poll in a sealed conversation is voted on with sealed ballots, which
     * this browser opens and counts (`sealed-votes.ts`): the server's answer
     * counts only votes cast in the clear before. Read again whenever the
     * card is, and null until the first read lands.
     */
    const sealed = shown.sealedVotes === true;
    const [ballots, setBallots] = useState<readonly sealedVotes.OpenedBallot[] | null>(null);
    const [ballotRead, setBallotRead] = useState(0);
    // Read as a store: a card mounted before sealed chat turned on counts its votes once it does (BUG-0232).
    const active = useSealedChatActive();
    useEffect(() => {
        if (!sealed || !active) return;
        let live = true;
        sealedVotes
            .loadBallots(message.channelId, message.id, poll)
            .then((opened) => live && setBallots(opened))
            .catch((caught: unknown) => console.warn("polaris: a sealed poll's votes could not be counted here:", caught));
        return () => {
            live = false;
        };
    }, [active, sealed, message.channelId, message.id, poll, ballotRead]);
    const view = sealed && ballots ? sealedVotes.withBallots(shown, ballots) : shown;

    const closed = shown.closed;
    // Only a poll that says it is public is drawn as one: a card cached by a
    // build from before the choice carries no flag, and those are anonymous.
    const open = shown.anonymous === false;

    /**
     * Somebody else voted.
     *
     * The conversation's own catch-up cannot bring this: it asks for what was
     * said after the newest line it holds, and a vote changes a message that is
     * already on screen. So the card listens for the frame itself and re-reads
     * its own poll - a handful of rows, and only while it is running, since a
     * closed poll's numbers cannot move again.
     *
     * Never while a vote of this reader's is in flight. The answer would be from
     * before their own write landed, and it would put the bars back for a moment
     * under the finger that had just moved them.
     */
    const voting = useRef(false);
    voting.current = busy;
    useChatStream(
        useCallback(
            (frame) => {
                if (frame.kind !== "posted" || !frame.channels.includes(message.channelId)) return;
                if (voting.current || closed) return;
                void actions.pollAction(message.id).then((result) => {
                    // A sealed poll's answers come back without words: keep the ones its seal opened to.
                    if (result.poll && !voting.current) setShown(keepTexts(result.poll, poll));
                });
                setBallotRead((count) => count + 1);
            },
            [message.channelId, message.id, closed, poll]
        )
    );
    // A sealed poll is never voted on in the clear: without sealed chat on this page it is read only.
    const mayVote = canPost && !closed && !message.deleted && (!sealed || active);
    /** What the bars are a share of. People rather than presses: on a poll that
     *  takes several answers the shares add up past a hundred, which is the
     *  honest reading - "seven of the nine can make Tuesday". */
    const denominator = Math.max(view.voters, 1);
    const most = view.results ? Math.max(0, ...view.options.map((option) => option.votes)) : 0;

    /**
     * Press an answer.
     *
     * The whole selection goes each time rather than the one that changed, so
     * the request says what this person stands behind now and pressing the same
     * answer twice takes the vote back rather than casting it again.
     */
    const pick = async (optionId: string) => {
        if (!mayVote || busy) return;
        const before = shown;
        const on = view.options.find((option) => option.id === optionId)?.mine ?? false;
        const wanted = view.multiple
            ? view.options
                  .filter((option) => (option.id === optionId ? !on : option.mine))
                  .map((option) => option.id)
            : on
              ? []
              : [optionId];

        if (sealed) {
            const ballotsBefore = ballots;
            const voted = wanted.length > 0;
            // The ballot replaces this reader's earlier one, and any vote they cast in the clear before.
            const picks = wanted.map((id) => view.options.findIndex((option) => option.id === id));
            setBallots([...(ballots ?? []).filter((ballot) => !ballot.mine), ...(voted ? [{ picks, mine: true }] : [])]);
            setShown({ ...guessed(shown, []), voters: shown.voters + (voted ? 1 : 0) - (view.voted ? 1 : 0), voted });
            setBusy(true);
            const result = await sealedVotes
                .castSealedVote(message.channelId, message.id, view, wanted)
                .catch((caught: unknown) => {
                    console.warn("polaris: a sealed vote was not cast:", caught);
                    return { error: t("pollCard.voteNotCast") };
                });
            setBusy(false);
            if (result.error) {
                setShown(before);
                setBallots(ballotsBefore);
                onError(result.error);
            }
            return;
        }

        setShown(guessed(shown, wanted));
        setBusy(true);
        const result = await actions.votePollAction({ messageId: message.id, optionIds: wanted });
        setBusy(false);
        if (result.error) {
            setShown(before);
            onError(result.error);
        }
    };

    const end = async () => {
        if (ending) return;
        setEnding(true);
        const result = await actions.endPollAction(message.id);
        setEnding(false);
        if (result.error) onError(result.error);
        else setShown((current) => ({ ...current, closed: true, endedEarly: true }));
    };

    return (
        <div className="mt-1 max-w-md rounded-md border border-border bg-card p-3">
            <p className="mb-2 flex items-center gap-1.5 text-[0.6875rem] font-medium uppercase tracking-wide text-muted-foreground">
                <BarChart3 className="size-3" />
                {closed ? t("pollCard.pollClosed") : view.multiple ? t("pollCard.pickAsManyAsApply") : t("pollCard.pickOne")}
            </p>

            <ul className="flex flex-col gap-1">
                {view.options.map((option) => {
                    const share = view.results
                        ? Math.round((option.votes / denominator) * 100)
                        : 0;
                    // Only once it is over, and only when there is something to
                    // win: a leader halfway through is not a result, and marking
                    // one would be the card taking a side.
                    const won = closed && view.results && option.votes > 0 && option.votes === most;
                    return (
                        <li key={option.id}>
                            <button
                                type="button"
                                disabled={!mayVote}
                                aria-pressed={option.mine}
                                onClick={() => void pick(option.id)}
                                className={cn(
                                    "relative flex w-full items-center gap-2 overflow-hidden rounded-md border px-2 py-1.5 text-start text-sm transition-colors",
                                    option.mine ? "border-primary" : "border-border",
                                    mayVote ? "hover:bg-card-hover" : "cursor-default"
                                )}
                            >
                                {/* The bar is behind the row rather than under
                                    it: a separate track would double the height
                                    of every answer, and ten of those is a card
                                    nobody can see the end of. */}
                                {view.results && (
                                    <span
                                        aria-hidden="true"
                                        style={{ width: `${Math.min(100, share)}%` }}
                                        className={cn(
                                            "absolute inset-y-0 start-0 transition-[width] duration-300",
                                            won ? "bg-primary/25" : "bg-primary/10"
                                        )}
                                    />
                                )}
                                <span
                                    className={cn(
                                        "relative flex size-4 shrink-0 items-center justify-center border",
                                        view.multiple ? "rounded-[3px]" : "rounded-full",
                                        option.mine
                                            ? "border-primary bg-primary text-primary-foreground"
                                            : "border-border-strong"
                                    )}
                                >
                                    {option.mine && <Check className="size-3" />}
                                </span>
                                <span
                                    className={cn("relative min-w-0 flex-1 break-words", won && "font-medium")}
                                >
                                    {option.text}
                                </span>
                                {view.results && (
                                    <span className="relative shrink-0 text-xs tabular-nums text-muted-foreground">
                                        {share}% ({option.votes})
                                    </span>
                                )}
                            </button>
                        </li>
                    );
                })}
            </ul>

            <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                <span className="tabular-nums">
                    {t("pollCard.votes", { count: view.voters })}
                </span>
                <span aria-hidden="true">-</span>
                {closed ? (
                    <span>{view.endedEarly ? t("pollCard.closedEarly") : t("pollCard.closed")}</span>
                ) : view.closesAt ? (
                    <span>
                        {t.rich("pollCard.closes", {
                            time: () => <RelativeTime key="time" iso={view.closesAt!} tense="future" />
                        })}
                    </span>
                ) : (
                    <span>{t("pollCard.openUntilItIsClosed")}</span>
                )}
                {!view.results && !closed && (
                    <>
                        <span aria-hidden="true">-</span>
                        <span>{t("pollCard.resultsShowWhenItCloses")}</span>
                    </>
                )}
                <span aria-hidden="true">-</span>
                <span
                    className="inline-flex items-center gap-1"
                    title={open ? t("pollCard.publicHint") : t("pollCard.anonymousHint")}
                >
                    {open ? <Users className="size-3 shrink-0" /> : <EyeOff className="size-3 shrink-0" />}
                    {open ? t("pollCard.public") : t("pollCard.anonymous")}
                </span>
                {busy && <Loader2 className="size-3 animate-spin" aria-label={t("pollCard.savingYourVote")} />}
                {open && view.results && view.voters > 0 && (
                    <Button size="xs" variant="ghost" onClick={() => setListing(true)}>
                        {t("pollCard.seeVotes")}
                    </Button>
                )}
                {canEnd && !closed && (
                    <Button
                        size="xs"
                        variant="ghost"
                        disabled={ending}
                        onClick={() => void end()}
                        className="ms-auto"
                    >
                        <CircleSlash />
                        {ending ? t("pollCard.closing") : t("pollCard.endPoll")}
                    </Button>
                )}
            </div>
            {listing && (
                <PollVotersDialog
                    messageId={message.id}
                    poll={view}
                    sealedVoters={sealed && ballots ? sealedVotes.votersByAnswer(view, ballots) : undefined}
                    onOpenChange={setListing}
                />
            )}
        </div>
    );
}

/**
 * What the card should look like a moment after a press, before the server has
 * answered.
 *
 * Only the reader's own row moves: their marks, the tallies their vote is part
 * of, and whether they now count among the voters. Everybody else's votes are
 * left exactly as they were, because this browser does not know what they have
 * done since the page was drawn - and a guess that touched them would flicker
 * back the moment the real count arrived.
 */
function guessed(poll: ChatPollView, wanted: readonly string[]): ChatPollView {
    const picked = new Set(wanted);
    const voted = picked.size > 0;
    return {
        ...poll,
        voters: poll.voters + (voted ? 1 : 0) - (poll.voted ? 1 : 0),
        voted,
        options: poll.options.map((option) => {
            const mine = picked.has(option.id);
            if (mine === option.mine) return option;
            return {
                ...option,
                mine,
                // Never below zero. A hidden poll carries no counts at all, so
                // taking one away from an answer this reader had picked would
                // otherwise draw a negative share the instant it closed.
                votes: Math.max(0, option.votes + (mine ? 1 : -1))
            };
        })
    };
}
