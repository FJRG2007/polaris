"use client";

/**
 * Talk between the seats of a match: short lines and quick reactions. A side
 * panel on a wide screen, a drawer on a narrow one, and bubbles that float up
 * over the table. A line is only ever drawn as text.
 */

import { useArcadeT } from "../i18n";
import type { Failure } from "./api";
import { avatarColor } from "../kit/palette";
import { Button, cn, Input } from "@polaris/ui";
import { useEffect, useRef, useState } from "react";
import type { ChatMessage } from "../../lib/party/match-store";
import { MAX_CHAT_CHARS, REACTIONS, type Action, type Reaction } from "../../lib/party/schema";
import { Flame, Frown, Heart, Laugh, MessageCircle, PartyPopper, Send, X, Zap } from "lucide-react";

const FACES: Record<Reaction, { icon: typeof Heart; color: string }> = {
    laugh: { icon: Laugh, color: "#facc15" },
    wow: { icon: Zap, color: "#38bdf8" },
    clap: { icon: PartyPopper, color: "#a78bfa" },
    sad: { icon: Frown, color: "#94a3b8" },
    fire: { icon: Flame, color: "#fb923c" },
    heart: { icon: Heart, color: "#f472b6" }
};

function Face({ reaction, className }: { reaction: Reaction; className: string }) {
    const { icon: Icon, color } = FACES[reaction];
    return (
        <span
            className={cn("flex shrink-0 items-center justify-center rounded-full", className)}
            style={{ background: color, color: "#0f172a" }}
        >
            <Icon className="h-3/5 w-3/5" aria-hidden />
        </span>
    );
}

export type Say = (action: Extract<Action, { type: "chat" | "react" }>) => Promise<Failure | null>;

function Panel({
    lines,
    playerId,
    say,
    onClose
}: {
    lines: readonly ChatMessage[];
    playerId: string | null;
    say: Say | null;
    onClose?: () => void;
}) {
    const t = useArcadeT();
    const [draft, setDraft] = useState("");
    const [error, setError] = useState<Failure | null>(null);
    const [busy, setBusy] = useState(false);
    const list = useRef<HTMLUListElement>(null);
    useEffect(() => {
        const element = list.current;
        if (element) element.scrollTop = element.scrollHeight;
    }, [lines]);

    const send = async (action: Parameters<Say>[0]) => {
        const failed = await say!(action);
        setError(failed);
        return failed === null;
    };

    return (
        <section
            aria-label={t("party.chat")}
            className="flex h-full min-h-0 min-w-0 flex-col gap-2 rounded-xl border border-border bg-background p-2"
        >
            <div className="flex items-center gap-2">
                <h2 className="min-w-0 flex-1 truncate font-semibold">{t("party.chat")}</h2>
                {onClose && (
                    <Button
                        variant="ghost"
                        size="sm"
                        data-back
                        aria-label={t("party.chatClose")}
                        title={t("party.chatClose")}
                        onClick={onClose}
                    >
                        <X className="h-4 w-4" aria-hidden />
                    </Button>
                )}
            </div>
            <ul ref={list} aria-live="polite" className="min-h-0 flex-1 overflow-y-auto text-sm">
                {lines.length === 0 && (
                    <li className="text-muted-foreground">{t("party.chatEmpty")}</li>
                )}
                {lines.map(
                    (line) =>
                        "text" in line && (
                            <li
                                key={line.id}
                                className="break-words py-0.5 [overflow-wrap:anywhere]"
                            >
                                <span
                                    className={cn(
                                        "font-semibold",
                                        line.playerId === playerId && "underline"
                                    )}
                                >
                                    {line.name}:
                                </span>{" "}
                                {line.text}
                            </li>
                        )
                )}
            </ul>
            {say && (
                <>
                    <div className="flex flex-wrap justify-center gap-1">
                        {REACTIONS.map((reaction) => (
                            <button
                                key={reaction}
                                type="button"
                                aria-label={t(`party.reactions.${reaction}`)}
                                title={t(`party.reactions.${reaction}`)}
                                onClick={() => void send({ type: "react", reaction })}
                                className="rounded-full p-0.5"
                            >
                                <Face reaction={reaction} className="h-8 w-8" />
                            </button>
                        ))}
                    </div>
                    <form
                        className="flex min-w-0 gap-1"
                        onSubmit={(event) => {
                            event.preventDefault();
                            const text = draft.trim();
                            if (!text || busy) return;
                            setBusy(true);
                            setDraft("");
                            void send({ type: "chat", text }).then((sent) => {
                                setBusy(false);
                                // A refused line comes back to be sent again
                                if (!sent) setDraft((typed) => typed || text);
                            });
                        }}
                    >
                        <Input
                            value={draft}
                            onChange={(event) => setDraft(event.target.value)}
                            maxLength={MAX_CHAT_CHARS}
                            aria-label={t("party.chatMessage")}
                            placeholder={t("party.chatMessage")}
                            autoComplete="off"
                            className="min-w-0 flex-1"
                        />
                        <Button
                            type="submit"
                            disabled={!draft.trim() || busy}
                            aria-label={t("party.chatSend")}
                            title={t("party.chatSend")}
                        >
                            <Send className="h-4 w-4" aria-hidden />
                        </Button>
                    </form>
                    <p role="alert" className="text-xs text-danger">
                        {error &&
                            (error === "limited"
                                ? t("party.chatLimited")
                                : t(`party.errors.${error}`))}
                    </p>
                </>
            )}
        </section>
    );
}

export function ChatDock({
    lines,
    fresh,
    playerId,
    say
}: {
    lines: readonly ChatMessage[];
    fresh: readonly ChatMessage[];
    playerId: string | null;
    /** Null on a screen without a seat, which only reads. */
    say: Say | null;
}) {
    const t = useArcadeT();
    const [open, setOpen] = useState(false);
    /** The newest line already looked at, for the count on the button. */
    const [seen, setSeen] = useState(0);
    const newest = fresh.filter((each) => "text" in each && each.playerId !== playerId);
    const unread = open ? 0 : newest.filter((each) => each.id > seen).length;
    const close = () => {
        setSeen(lines.at(-1)?.id ?? 0);
        setOpen(false);
    };
    return (
        <>
            <div className="hidden w-72 shrink-0 xl:block">
                <div className="sticky top-0 h-[min(32rem,calc(100dvh-6rem))]">
                    <Panel lines={lines} playerId={playerId} say={say} />
                </div>
            </div>
            {/* Above the table, where it never lies over a cell to fire at */}
            <div className="order-first flex justify-end xl:hidden">
                <Button
                    variant="outline"
                    size="sm"
                    aria-expanded={open}
                    aria-label={
                        unread ? t("party.chatUnread", { count: unread }) : t("party.chatOpen")
                    }
                    onClick={() => (open ? close() : setOpen(true))}
                >
                    <MessageCircle className="h-4 w-4" aria-hidden />
                    {t("party.chat")}
                    {unread > 0 && (
                        <span className="rounded-full bg-primary px-1.5 text-xs font-bold text-primary-foreground">
                            {unread}
                        </span>
                    )}
                </Button>
            </div>
            {open && (
                <div className="kit-rise fixed inset-x-0 bottom-0 z-20 h-[60dvh] p-2 pb-[max(.5rem,env(safe-area-inset-bottom))] shadow-2xl xl:hidden">
                    <Panel lines={lines} playerId={playerId} say={say} onClose={close} />
                </div>
            )}
        </>
    );
}

/** What was just said, floating up and gone. A TV shows the lines too, having no
 *  panel to read them in. */
export function Bubbles({
    messages,
    texts
}: {
    messages: readonly ChatMessage[];
    texts?: boolean;
}) {
    return (
        <div aria-hidden className="pointer-events-none fixed inset-x-0 bottom-0 top-16 z-30 overflow-hidden">
            {messages.map(
                (message) =>
                    (texts || "reaction" in message) && (
                        <div
                            key={message.id}
                            data-bubble
                            className="kit-float absolute bottom-6 flex max-w-[40vw] items-center gap-2 rounded-full border border-border bg-background px-3 py-1.5 shadow-lg motion-reduce:hidden"
                            style={{ left: `${6 + ((message.id * 17) % 50)}%` }}
                        >
                            {"reaction" in message ? (
                                <Face reaction={message.reaction} className="h-10 w-10" />
                            ) : null}
                            <span className="min-w-0 truncate text-lg">
                                <span
                                    className="font-semibold"
                                    style={{ color: avatarColor(message.name) }}
                                >
                                    {message.name}
                                </span>
                                {"text" in message && `: ${message.text}`}
                            </span>
                        </div>
                    )
            )}
        </div>
    );
}
