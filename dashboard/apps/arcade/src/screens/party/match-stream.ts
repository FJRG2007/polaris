/**
 * A seat's stream, kept open for as long as the seat exists. The browser gives
 * up for good on any answer that is not a stream, a passing 502 included, so it
 * is opened again on a backoff until the server itself says the seat is gone.
 */

import { call } from "./api";
import type { MatchView } from "../../lib/party/engine";
import type { ChatMessage, PartyEvent } from "../../lib/party/match-store";
import type { InkChange, InkOp } from "../../lib/party/draw/ink";

/** How long to wait before the next try: doubling, up to eight seconds. */
export function retryDelay(tries: number): number {
    return Math.min(1_000 * 2 ** tries, 8_000);
}

export function followMatch(
    { code, token }: { code: string; token: string },
    on: {
        view: (view: MatchView) => void;
        /** A line or reaction just sent. */
        chat?: (message: ChatMessage) => void;
        /** The lines sent before this stream opened. */
        history?: (messages: readonly ChatMessage[]) => void;
        room?: (room: { guests: boolean; channelId: string | null }) => void;
        canvas?: (turn: number, ops: readonly InkOp[]) => void;
        ink?: (turn: number, change: InkChange) => void;
        lost: () => void;
        closed: () => void;
    }
): () => void {
    let source: EventSource | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let tries = 0;
    let stopped = false;

    const stop = () => {
        stopped = true;
        if (retry) clearTimeout(retry);
        source?.close();
    };
    const end = () => {
        if (stopped) return;
        stop();
        on.closed();
    };
    const check = async () => {
        const held = await call(`party/${code}?token=${token}`);
        if (stopped) return;
        if (!held.ok && (held.error === "missing" || held.error === "invalid")) return end();
        retry = setTimeout(listen, retryDelay(tries++));
    };
    function listen() {
        const opened = new EventSource(`/api/arcade/party/${code}/stream?token=${token}`);
        source = opened;
        // Answered from the event, which a background tab does not slow down
        opened.addEventListener?.("ping", () => void call(`party/${code}?token=${token}`));
        opened.onmessage = (message) => {
            const event = JSON.parse(message.data) as PartyEvent;
            if (event.type === "closed") return end();
            tries = 0;
            if (event.type === "room") return on.room?.(event);
            if (event.type === "chat") return on.chat?.(event.message);
            if (event.type === "history") return on.history?.(event.messages);
            if (event.type === "canvas") return on.canvas?.(event.turn, event.ops);
            if (event.type === "ink") return on.ink?.(event.turn, event.change);
            on.view(event.view);
        };
        opened.onerror = () => {
            if (stopped) return;
            on.lost();
            // A dropped stream is opened again by the browser; a refused one is not
            if (opened.readyState === EventSource.CLOSED) void check();
        };
    }
    listen();
    return stop;
}
