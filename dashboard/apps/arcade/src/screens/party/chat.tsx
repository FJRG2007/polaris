"use client";

/**
 * Talk between the seats of a match, drawn with the chat's own components: the
 * match's conversation where every seat has an account, lines between seats where
 * a guest may sit. The game adds quick reactions and bubbles over the table.
 */

import { useArcadeT } from "../i18n";
import type { Failure } from "./api";
import { avatarColor } from "../kit/palette";
import { Button, cn } from "@polaris/ui";
import { hostUi } from "@polaris/app-host/client";
import { useEffect, useState } from "react";
import type { ChatMessage } from "../../lib/party/match-store";
import { MAX_CHAT_CHARS, REACTIONS, type Action, type Reaction } from "../../lib/party/schema";
import { Flame, Frown, Heart, Laugh, MessageCircle, PartyPopper, X, Zap } from "lucide-react";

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

export type Room = { guests: boolean; channelId: string | null };

/** When each seat line arrived: the match keeps their order, not their time. */
const heardAt = new WeakMap<ChatMessage, string>();
function saidAt(line: ChatMessage): string {
    let at = heardAt.get(line);
    if (!at) heardAt.set(line, (at = new Date().toISOString()));
    return at;
}

function Panel({
    code,
    room,
    lines,
    playerId,
    say,
    onClose
}: {
    code: string;
    room: Room | null;
    lines: readonly ChatMessage[];
    playerId: string | null;
    say: Say | null;
    onClose?: () => void;
}) {
    const t = useArcadeT();
    const [error, setError] = useState<Failure | null>(null);
    const { ChatThread, SeatChat } = hostUi.chatThread;

    const send = async (action: Parameters<Say>[0]) => {
        const failed = await say!(action);
        setError(failed);
        return failed;
    };
    const words = (failed: Failure) =>
        failed === "limited" ? t("party.chatLimited") : t(`party.errors.${failed}`);

    return (
        <section
            aria-label={t("party.chat")}
            className="flex h-full min-h-0 min-w-0 flex-col gap-2 rounded-xl border border-border bg-background p-2"
        >
            <div className="flex items-center gap-2">
                <h2 className="min-w-0 flex-1 truncate font-semibold">{t("party.chat")}</h2>
                {room?.channelId && (
                    <a className="shrink-0 text-xs underline" href={`/chat/c/${room.channelId}`}>
                        {t("party.chatFull")}
                    </a>
                )}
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
            <div className="min-h-0 flex-1">
                {room?.guests && (
                    <SeatChat
                        roomId={`arcade:${code}`}
                        lines={lines.flatMap((line) =>
                            "text" in line
                                ? [
                                      {
                                          id: String(line.id),
                                          name: line.name,
                                          body: line.text,
                                          mine: line.playerId === playerId,
                                          at: saidAt(line)
                                      }
                                  ]
                                : []
                        )}
                        maxLength={MAX_CHAT_CHARS}
                        placeholder={t("party.chatMessage")}
                        empty={t("party.chatEmpty")}
                        onSend={
                            say
                                ? async (body) => {
                                      const failed = await send({ type: "chat", text: body });
                                      if (failed) return { error: words(failed) };
                                  }
                                : undefined
                        }
                    />
                )}
                {room && !room.guests && room.channelId && (
                    <ChatThread
                        channelId={room.channelId}
                        // Said in the chat, and floated over the other tables too
                        onSent={(body) => {
                            const text = body.trim().slice(0, MAX_CHAT_CHARS);
                            if (text && say) void say({ type: "chat", text });
                        }}
                    />
                )}
                {room && !room.guests && !room.channelId && (
                    <p className="text-sm text-muted-foreground">{t("party.chatWaiting")}</p>
                )}
            </div>
            {say && (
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
            )}
            <p role="alert" className="text-xs text-danger">
                {error && words(error)}
            </p>
        </section>
    );
}

/** Whether the window is wide enough for the column: the conversation is mounted once. */
function useColumn(): boolean {
    const [wide, setWide] = useState(false);
    useEffect(() => {
        const query = window.matchMedia?.("(min-width: 1280px)");
        if (!query) return;
        const update = () => setWide(query.matches);
        update();
        query.addEventListener("change", update);
        return () => query.removeEventListener("change", update);
    }, []);
    return wide;
}
export function ChatDock({
    code,
    room,
    lines,
    fresh,
    playerId,
    say,
    inline
}: {
    code: string;
    room: Room | null;
    lines: readonly ChatMessage[];
    fresh: readonly ChatMessage[];
    playerId: string | null;
    /** Null on a screen without a seat, which only reads. */
    say: Say | null;
    /** Under the game on a narrow screen, rather than behind a button. */
    inline?: boolean;
}) {
    const t = useArcadeT();
    const [open, setOpen] = useState(false);
    const column = useColumn();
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
            {column && (
                <div className="w-80 shrink-0">
                    <div className="sticky top-0 h-[min(36rem,calc(100dvh-6rem))]">
                        <Panel code={code} room={room} lines={lines} playerId={playerId} say={say} />
                    </div>
                </div>
            )}
            {inline && !column && (
                <div className="h-72 w-full shrink-0 xl:hidden">
                    <Panel code={code} room={room} lines={lines} playerId={playerId} say={say} />
                </div>
            )}
            {/* Above the table, where it never lies over a cell to fire at */}
            <div className={cn("order-first flex justify-end xl:hidden", inline && "hidden")}>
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
            {open && !column && (
                <div className="kit-rise fixed inset-x-0 bottom-0 z-20 h-[75dvh] p-2 pb-[max(.5rem,env(safe-area-inset-bottom))] shadow-2xl xl:hidden">
                    <Panel
                        code={code}
                        room={room}
                        lines={lines}
                        playerId={playerId}
                        say={say}
                        onClose={close}
                    />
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
