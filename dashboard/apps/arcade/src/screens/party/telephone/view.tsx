"use client";

/** Scribble Chain as one viewer sees it: their step, the reveal, the vote. */

import { Tools } from "./tools";
import { useArcadeT } from "../../i18n";
import { Countdown } from "../quiz-view";
import { DrawingCanvas } from "../draw/canvas";
import { Button, Input, cn } from "@polaris/ui";
import type { MatchProps } from "../match-view";
import { useEffect, useRef, useState } from "react";
import { Ending, useLanguage } from "../mini-common";
import { IDEAS } from "../../../lib/party/telephone/ideas";
import { Download, Heart, Lightbulb, Send } from "lucide-react";
import { BookPage, Replay, saveBook, useSentence } from "./pages";
import type { TelephoneView } from "../../../lib/party/telephone/game";
import { fits, MAX_SENTENCE } from "../../../lib/party/telephone/limits";
import { applyInk, type InkChange, type InkOp } from "../../../lib/party/draw/ink";

/** A change is saved this long after the last one. */
const SAVE_MS = 800;

interface Props extends Pick<MatchProps, "view" | "send"> {
    extra: TelephoneView;
}

/** Saves what is being made: shortly after a change, and as the time runs out,
 *  so the clock hands in what is on screen. */
function useSaved(save: () => void, changed: unknown, remainingMs: number | null) {
    const latest = useRef(save);
    latest.current = save;
    const first = useRef(changed);
    useEffect(() => {
        if (changed === first.current) return;
        const timer = setTimeout(() => latest.current(), SAVE_MS);
        return () => clearTimeout(timer);
    }, [changed]);
    useEffect(() => {
        if (remainingMs === null) return;
        const timer = setTimeout(() => latest.current(), Math.max(0, remainingMs - 100));
        return () => clearTimeout(timer);
    }, []);
}

function Sentence({ extra, send }: Pick<Props, "extra" | "send">) {
    const t = useArcadeT();
    const language = useLanguage();
    const [text, setText] = useState(extra.draft?.type === "text" ? extra.draft.text : "");
    const tell = (done: boolean) =>
        void send({ type: "tell", step: extra.step, text: text.trim(), done });
    useSaved(() => tell(false), text, extra.remainingMs);
    const label = t(extra.task === "write" ? "party.telephone.write" : "party.telephone.describe");
    return (
        <form
            className="flex w-full min-w-0 max-w-lg flex-col items-center gap-2"
            onSubmit={(event) => {
                event.preventDefault();
                if (text.trim()) tell(true);
            }}
        >
            {extra.source?.type === "drawing" && (
                <div className="w-full max-w-md">
                    <Replay ops={extra.source.ops} />
                </div>
            )}
            <label className="text-center font-medium" htmlFor="telephone-text">
                {label}
            </label>
            <Input
                id="telephone-text"
                data-field="text"
                value={text}
                maxLength={MAX_SENTENCE}
                autoComplete="off"
                className="w-full text-center text-lg"
                onChange={(event) => setText(event.target.value)}
            />
            <div className="flex max-w-full flex-wrap justify-center gap-2">
                {extra.task === "write" && (
                    <Button
                        type="button"
                        variant="outline"
                        data-action="idea"
                        onClick={() => {
                            const ideas = IDEAS[language];
                            setText(ideas[Math.floor(Math.random() * ideas.length)]!);
                        }}
                    >
                        <Lightbulb className="h-4 w-4" aria-hidden />
                        {t("party.telephone.idea")}
                    </Button>
                )}
                <Button type="submit" data-action="tell" disabled={!text.trim()}>
                    <Send className="h-4 w-4" aria-hidden />
                    {t("party.telephone.done")}
                </Button>
            </div>
        </form>
    );
}

function Sketch({ extra, send }: Pick<Props, "extra" | "send">) {
    const t = useArcadeT();
    const sentence = useSentence();
    const [ops, setOps] = useState<readonly InkOp[]>(
        extra.draft?.type === "drawing" ? extra.draft.ops : []
    );
    const held = useRef(ops);
    const [pen, setPen] = useState({ color: 1, size: 1, fill: false, eraser: false });
    const ink = (change: InkChange) => {
        const next = applyInk(held.current, change);
        if (!next || !fits(next)) return;
        held.current = next;
        setOps(next);
    };
    const hand = (done: boolean) =>
        void send({ type: "sketch", step: extra.step, ops: [...held.current], done });
    useSaved(() => hand(false), ops, extra.remainingMs);
    return (
        <div className="flex w-full min-w-0 flex-col items-center gap-2">
            <p className="max-w-full break-words text-center text-xl font-bold">
                {sentence(extra.source)}
            </p>
            <div className="w-full min-w-0" style={{ maxWidth: "max(16rem, calc((100dvh - 20rem) * 4 / 3))" }}>
                <DrawingCanvas
                    ops={ops}
                    pen={{ color: pen.eraser ? 0 : pen.color, size: pen.size, fill: pen.fill }}
                    onInk={ink}
                />
            </div>
            <Tools pen={pen} setPen={setPen} ink={ink} empty={!ops.length} />
            <Button data-action="sketch" onClick={() => hand(true)}>
                <Send className="h-4 w-4" aria-hidden />
                {t("party.telephone.done")}
            </Button>
        </div>
    );
}

function Step({ view, extra, send }: Props) {
    const t = useArcadeT();
    const mine = extra.task !== null && !extra.submitted;
    return (
        <div className="flex w-full min-w-0 flex-col items-center gap-3">
            {extra.remainingMs !== null && (
                <Countdown
                    key={extra.step}
                    remainingMs={extra.remainingMs}
                    seconds={extra.seconds}
                />
            )}
            <p className="text-sm text-muted-foreground">
                {t("party.telephone.step", { number: extra.step + 1, total: extra.steps })}
            </p>
            {mine ? (
                extra.task === "draw" ? (
                    <Sketch key={extra.step} extra={extra} send={send} />
                ) : (
                    <Sentence key={extra.step} extra={extra} send={send} />
                )
            ) : (
                <div aria-live="polite" className="flex max-w-full flex-col items-center gap-2">
                    {view.you.playerId !== null && (
                        <p className="kit-pop text-xl font-semibold">{t("party.telephone.sent")}</p>
                    )}
                    <p className="kit-bob max-w-full break-words text-center">
                        {t("party.telephone.waiting", { names: extra.waiting.join(", ") })}
                    </p>
                </div>
            )}
        </div>
    );
}

function Reveal({ view, extra, send }: Props) {
    const t = useArcadeT();
    const book = extra.book!;
    const end = useRef<HTMLDivElement>(null);
    useEffect(() => {
        end.current?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
    }, [book.index, book.pages.length]);
    const name = (id: string) => view.players.find((each) => each.id === id)?.name ?? "";
    return (
        <div className="flex w-full min-w-0 flex-col items-center gap-3">
            <h2 className="max-w-full truncate text-2xl font-bold">
                {t("party.telephone.book", { name: book.owner })}
            </h2>
            {book.pages.map((page, index) => (
                <div
                    key={`${book.index}-${index}`}
                    className="flex w-full min-w-0 flex-col items-center gap-1"
                >
                    <BookPage page={page} by={name(page.by)} />
                    <Button
                        size="sm"
                        variant={book.likes[index]!.mine ? "primary" : "outline"}
                        aria-pressed={book.likes[index]!.mine}
                        aria-label={t("party.telephone.like")}
                        data-like={index}
                        disabled={view.you.playerId === null || page.by === view.you.playerId}
                        onClick={() =>
                            void send({ type: "like", book: book.index, page: index })
                        }
                    >
                        <Heart className="h-4 w-4" aria-hidden />
                        <span className="tabular-nums">{book.likes[index]!.count}</span>
                    </Button>
                </div>
            ))}
            <div ref={end} />
            {view.you.host && (
                <Button
                    size="lg"
                    data-action="advance"
                    data-cursor
                    onClick={() => void send({ type: "advance", at: extra.seq })}
                >
                    {t("party.next")}
                </Button>
            )}
        </div>
    );
}

function Vote({ view, extra, send }: Props) {
    const t = useArcadeT();
    return (
        <div className="flex w-full min-w-0 flex-col items-center gap-3">
            {extra.remainingMs !== null && (
                <Countdown remainingMs={extra.remainingMs} seconds={extra.seconds} />
            )}
            <h2 className="text-center text-2xl font-bold">{t("party.telephone.favorite")}</h2>
            <ul className="flex max-w-full flex-wrap justify-center gap-2">
                {extra.owners.map((owner, index) => (
                    <li key={index} className="min-w-0 max-w-full">
                        <Button
                            size="lg"
                            data-choice={index}
                            variant={extra.favorite === index ? "primary" : "outline"}
                            aria-pressed={extra.favorite === index}
                            disabled={view.you.playerId === null || extra.own === index}
                            onClick={() => void send({ type: "favorite", book: index })}
                        >
                            <span className="truncate">
                                {t("party.telephone.book", { name: owner })}
                            </span>
                        </Button>
                    </li>
                ))}
            </ul>
            {view.you.host && (
                <Button variant="ghost" onClick={() => void send({ type: "advance", at: extra.seq })}>
                    {t("party.telephone.closeVote")}
                </Button>
            )}
        </div>
    );
}

function Over({ view, extra, send }: Props) {
    const t = useArcadeT();
    const sentence = useSentence();
    const book = extra.book!;
    const name = (id: string) => view.players.find((each) => each.id === id)?.name ?? "";
    const title = t("party.telephone.book", { name: book.owner });
    return (
        <div className="flex w-full min-w-0 flex-col items-center gap-4">
            <Ending
                view={view}
                send={send}
                winnerIds={extra.winnerIds ?? []}
                line={t("party.telephone.final")}
            />
            <div
                role="group"
                aria-label={t("party.telephone.books")}
                className="flex max-w-full flex-wrap justify-center gap-2"
            >
                {extra.owners.map((owner, index) => (
                    <Button
                        key={index}
                        size="sm"
                        variant={index === book.index ? "primary" : "outline"}
                        aria-pressed={index === book.index}
                        className={cn("max-w-[12rem]")}
                        onClick={() => void send({ type: "open", book: index })}
                    >
                        <span className="truncate" title={owner}>{owner}</span>
                    </Button>
                ))}
            </div>
            <Button variant="outline" onClick={() => saveBook(title, book.pages, sentence)}>
                <Download className="h-4 w-4" aria-hidden />
                {t("party.telephone.save")}
            </Button>
            {book.pages.map((page, index) => (
                <BookPage key={`${book.index}-${index}`} page={page} by={name(page.by)} />
            ))}
        </div>
    );
}

export function TelephoneBoard(props: Props) {
    const { stage } = props.extra;
    if (stage === "step") return <Step {...props} />;
    if (stage === "reveal") return <Reveal {...props} />;
    return stage === "vote" ? <Vote {...props} /> : <Over {...props} />;
}
