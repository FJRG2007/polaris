"use client";

/** A match held by the server: its view arrives over a stream, actions go back. */

import { call } from "./api";
import { useArcadeT } from "../i18n";
import type { Failure } from "./api";
import { Button, Skeleton } from "@polaris/ui";
import { MatchBoard } from "./match-view";
import { followMatch } from "./match-stream";
import { applyInk, type InkOp } from "../../lib/party/draw/ink";
import { Bubbles, ChatDock, type Room } from "./chat";
import type { ChatMessage } from "../../lib/party/match-store";
import { useMatchSounds } from "../kit/match-sounds";
import { useEffect, useState } from "react";
import { useUnlockToasts } from "../progress/use-unlock-toasts";
import type { Action } from "../../lib/party/schema";
import { isAsking, type MatchView } from "../../lib/party/engine";

const CHAT_SHOWN = 30;
const BUBBLES_SHOWN = 8;

type Link = "live" | "reconnecting" | "closed";

export function RemoteMatch({
    code,
    token,
    onClosed,
    onTv,
    stacked,
    solo,
    onOver
}: {
    code: string;
    token: string;
    /** The seat is gone: the match ended, or this player was removed. */
    onClosed?: () => void;
    onTv?: boolean;
    /** Inside something narrow: the chat stays under the board at any width. */
    stacked?: boolean;
    /** Against the computer alone: there is nobody to talk to. */
    solo?: boolean;
    /** Told whether the match has ended, so leaving it can skip the question. */
    onOver?: (over: boolean) => void;
}) {
    const t = useArcadeT();
    const [view, setView] = useState<MatchView | null>(null);
    const [link, setLink] = useState<Link>("live");
    const [error, setError] = useState<Failure | null>(null);
    const [room, setRoom] = useState<Room | null>(null);
    const [lines, setLines] = useState<readonly ChatMessage[]>([]);
    /** Sent just now, for the bubbles over a TV. */
    const [fresh, setFresh] = useState<readonly ChatMessage[]>([]);
    /** A drawing game's canvas, which arrives apart from the view. */
    const [canvas, setCanvas] = useState<{ turn: number; ops: readonly InkOp[] }>({
        turn: 0,
        ops: []
    });

    useEffect(() => {
        return followMatch(
            { code, token },
            {
                view: (next) => {
                    setLink("live");
                    setView(next);
                },
                history: (messages) => setLines(messages),
                canvas: (turn, ops) => setCanvas({ turn, ops }),
                ink: (turn, change) =>
                    setCanvas((held) => {
                        const ops = held.turn === turn ? held.ops : [];
                        return { turn, ops: applyInk(ops, change) ?? ops };
                    }),
                room: ({ guests, channelId }) => setRoom({ guests, channelId }),
                chat: (message) => {
                    if ("text" in message)
                        setLines((seen) => [...seen, message].slice(-CHAT_SHOWN));
                    setFresh((seen) => [...seen, message].slice(-BUBBLES_SHOWN));
                },
                lost: () => setLink("reconnecting"),
                closed: () => {
                    setLink("closed");
                    onClosed?.();
                }
            }
        );
    }, [code, token, onClosed]);

    useMatchSounds(view);
    useUnlockToasts(view?.phase === "over");
    const over = view?.phase === "over";
    useEffect(() => onOver?.(over), [over, onOver]);

    const say = async (action: Extract<Action, { type: "chat" | "react" }>) => {
        const answer = await call(`party/${code}/act`, "POST", { token, action });
        return answer.ok ? null : answer.error;
    };

    const send = async (action: Action) => {
        setError(null);
        const answer = await call(`party/${code}/act`, "POST", { token, action });
        // A refused `next` only means the match had already moved on
        const stale = action.type === "next" || action.type === "ink";
        if (!answer.ok && !(stale && answer.error === "refused"))
            setError(answer.error);
        return answer.ok;
    };

    if (link === "closed")
        return (
            <div className="flex flex-col items-center gap-4 py-12 text-center">
                <p>{t("party.closed")}</p>
                {onClosed && (
                    // A full load: the page it is on is the one it leads to
                    <Button asChild variant="outline">
                        <a href="/play">{t("party.joinWithCode")}</a>
                    </Button>
                )}
            </div>
        );
    if (!view) return <Skeleton aria-busy="true" className="mx-auto h-64 w-full max-w-md" />;
    const { draw } = view;
    const shown = draw
        ? {
              ...view,
              draw: { ...draw, ops: canvas.turn === draw.turn ? canvas.ops : [] }
          }
        : view;
    return (
        <div className="flex w-full min-w-0 flex-1 flex-col gap-2">
            <div role="status" className="text-center text-sm text-muted-foreground">
                {link === "reconnecting" && t("party.reconnecting")}
                {error && t(`party.errors.${error}`)}
            </div>
            <div
                className={`flex w-full min-w-0 flex-1 flex-col gap-3 ${stacked ? "" : "xl:flex-row"}`}
            >
                <div className="flex min-w-0 flex-1 flex-col gap-2">
                    <MatchBoard view={shown} send={send} code={code} onTv={onTv} />
                </div>
                {!onTv && !solo && !isAsking(view.kind) && (
                    <ChatDock
                        code={code}
                        room={room}
                        lines={lines}
                        fresh={fresh}
                        playerId={view.you.playerId}
                        say={view.you.playerId ? say : null}
                        // A drawing game is played by typing: the chat stays open
                        inline={view.kind === "draw"}
                    />
                )}
            </div>
            <Bubbles messages={fresh} texts={onTv} />
        </div>
    );
}
