/**
 * Where a screen's frames come from and its input goes: a game running in this
 * page, or a room on the server. The screens cannot tell which.
 */

import { call } from "../party/api";
import { retryDelay } from "../party/match-stream";
import type { HouseRules } from "../../lib/party/rules/options";
import type { Away } from "../../lib/live/rooms";
import { PING_MS } from "../../lib/party/presence";
import { createGame, type Frame, type Seat } from "../../lib/live/game";
import { TICK_MS, type LiveInput, type LiveKind } from "../../lib/live/types";

export type Link = "live" | "reconnecting" | "closed";

export interface Session {
    /** How many people this screen steers. */
    readonly players: number;
    subscribe(
        frame: (frame: Frame & { away?: readonly Away[] }) => void,
        link: (link: Link) => void
    ): () => void;
    /** What the player at this screen (`player`, from 0) wants now. */
    input(player: number, input: LiveInput): void;
    again(): void;
    /** Holds the game still while its menu is open, where it runs on this
     *  device; a room on the server goes on for everyone else in it. */
    pause?(paused: boolean): void;
    /** Leaves for good: the seat is given up. */
    leave(): void;
}

/** A game on this device, for `names.length` people and whoever the rules add. */
export function localSession(
    kind: LiveKind,
    rules: HouseRules,
    names: readonly string[],
    hunter = false
): Session {
    const game = createGame(kind, rules, Math.floor(Math.random() * 2 ** 31));
    // In versus on one device the second person takes a toad, the next a firefly
    const seats: (Seat | null)[] = names.map((name, index) =>
        game.join(name, hunter && index % 2 === 1)
    );
    let paused = false;
    return {
        players: seats.filter(Boolean).length,
        subscribe(frame, link) {
            link("live");
            const view = game.viewer(seats[0] ?? null);
            frame(view());
            const timer = setInterval(() => {
                if (document.hidden || paused) return;
                game.step();
                frame(view());
            }, TICK_MS);
            return () => clearInterval(timer);
        },
        input(player, input) {
            const seat = seats[player];
            if (seat) game.input(seat, input);
        },
        again: () => game.again(),
        pause: (held) => void (paused = held),
        leave: () => undefined
    };
}

/** Inputs closer together than this are folded into the latest. */
const SEND_EVERY_MS = 60;

/** Enough tries to outlast the time a dropped seat is held. */
const MOST_TRIES = 20;

/** A seat (or a watching screen's place) in a room on the server. */
export function remoteSession(code: string, token: string): Session {
    let seq = Date.now();
    let held: LiveInput | null = null;
    let sentAt = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let pingedAt = 0;
    const post = (input: LiveInput & { again?: boolean; ping?: boolean }) =>
        void call(`live/${code}/input`, "POST", { token, seq: seq++, ...input });
    const flush = () => {
        timer = null;
        if (!held) return;
        sentAt = Date.now();
        post(held);
        held = null;
    };
    return {
        players: 1,
        subscribe(frame, link) {
            let source: EventSource | null = null;
            let retry: ReturnType<typeof setTimeout> | null = null;
            let tries = 0;
            let stopped = false;
            const listen = () => {
                const opened = new EventSource(`/api/arcade/live/${code}/stream?token=${token}`);
                source = opened;
                opened.onmessage = (message) => {
                    const data = JSON.parse(message.data) as Frame | { closed: true };
                    if ("closed" in data) {
                        stopped = true;
                        opened.close();
                        return link("closed");
                    }
                    if (tries || data.full) link("live");
                    tries = 0;
                    // Answered off the frames, which a background tab does not slow down
                    if (Date.now() - pingedAt >= PING_MS) {
                        pingedAt = Date.now();
                        post({ ping: true });
                    }
                    frame(data);
                };
                opened.onerror = () => {
                    if (stopped) return;
                    opened.close();
                    // A seat that is gone answers every try the same way
                    if (tries >= MOST_TRIES) return link("closed");
                    link("reconnecting");
                    retry = setTimeout(listen, retryDelay(tries++));
                };
            };
            listen();
            return () => {
                stopped = true;
                if (retry) clearTimeout(retry);
                source?.close();
            };
        },
        input(_, input) {
            // A press is never dropped by the one that follows it
            held = {
                ...input,
                split: input.split || held?.split || undefined,
                eject: input.eject || held?.eject || undefined
            };
            const wait = sentAt + SEND_EVERY_MS - Date.now();
            if (wait <= 0 && !timer) flush();
            else timer ??= setTimeout(flush, Math.max(0, wait));
        },
        again: () => post({ again: true }),
        leave: () => void call(`live/${code}/input`, "DELETE", { token })
    };
}
