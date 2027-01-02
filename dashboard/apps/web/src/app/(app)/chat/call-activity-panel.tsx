"use client";

/**
 * Games in a call: the button that starts one, the line that offers it to
 * everybody else, and the game itself, drawn inside the call by the app that
 * offers it (its `call-activity` slot).
 *
 * What is synced, and nothing more: who is playing (each player's own claim,
 * vouched for by the server) and each player's position, heading and vehicle,
 * passed only between the players. Every browser runs its own city; traffic,
 * people on the street and everything else in it are not shared.
 *
 * The game's code loads only once somebody plays. The server is asked once as
 * the reader takes their seat whether they may play, so the button is drawn
 * only for whoever may use it.
 */

import { useGameAway } from "./use-game-away";
import type { CallState } from "./call-state";
import {
    Expand,
    Joystick,
    LogOut,
    Maximize2,
    Minimize2,
    Rocket,
    Shrink,
    UserPlus
} from "lucide-react";
import { GameLogo } from "./call-stage-layout";
import { CallGamesPicker } from "./call-games-picker";
import { onActivityJoin, takeActivityJoin } from "./activity-join";
import * as actions from "./call-activity-actions";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type {
    CallActivityControls,
    CallActivityHost,
    MatchPick
} from "@/lib/app-extensions/types";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppSlotView } from "@/components/app-extensions/installed-client";
import { Avatar } from "@/components/avatar";
import {
    Button,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    cn
} from "@polaris/ui";
import * as callGame from "@/lib/chat/call-activity";

export interface CallActivity {
    /** The game the reader is in, else the first one running. */
    readonly session: callGame.ActivitySession | null;
    /** Every game running in the call, earliest first. */
    readonly sessions: readonly callGame.ActivitySession[];
    readonly mine: callGame.ActivityClaim | null;
    readonly playing: boolean;
    readonly answer: actions.CallGamesAnswer | null;
    /** The last request about playing never got an answer. */
    readonly failed: boolean;
    readonly busy: boolean;
    readonly gameName: (id: string) => string | null;
    readonly nameOf: (seat: string) => string;
    readonly ask: () => void;
    readonly play: (game: string) => void;
    readonly leave: () => void;
    /** What the game is handed while the reader plays. */
    readonly host: CallActivityHost | null;
    /** Whether the game has the call's big place, the faces a strip under it. */
    readonly focused: boolean;
    readonly setFocused: (focused: boolean) => void;
}

/**
 * What the game needs from the room it is played in: who is there and what
 * each of them claims, a way to say this seat's claim, and the data channel
 * positions travel on. A call provides it (`use-sfu-call`), and so does a
 * lobby's data-only room (`use-lobby-room`).
 */
export type ActivityTransport = Pick<
    CallState,
    "participantId" | "setActivity" | "sendActivity" | "listenActivity"
> & {
    readonly states: ReadonlyMap<string, { readonly activity?: string }>;
    readonly meeting: {
        readonly participants: readonly { readonly id: string; readonly name: string }[];
    } | null;
};

/** The server's side of playing: the same five questions for a call and for
 *  a lobby, each keyed by the room's id. */
export type ActivityApi = Pick<
    typeof actions,
    "callGames" | "claimCallGame" | "renewCallGame" | "leaveCallGame" | "vouchCallGames"
> &
    // A lobby has no call match to sit in, so its party games are not offered
    Partial<Pick<typeof actions, "joinCallParty">>;

/** How long a claim the server did not vouch for waits to be asked about
 *  again, and how many times: one that is really forged is not asked forever. */
const VOUCH_RETRY_MS = 3000;
/** How long a player's game may be silent before its last position is sent again. */
const POSE_REPEAT_MS = 1000;
const VOUCH_RETRIES = 5;
/** A request that got no answer says nothing about the claim, so it is not
 *  counted against it: it waits longer each time, up to this. */
const VOUCH_OUTAGE_MAX_MS = 30_000;

/** How far the server's clock is ahead of this browser's, read off a pass it
 *  has just minted. */
function skewFrom(claim: callGame.ActivityClaim): number {
    return callGame.passExpiresAt(claim.pass) - callGame.PASS_TTL_MS - Date.now();
}

/** Everything a call needs to play together, for the button, the line and the
 *  frame to share. */
/** Off for a guest, who has no account to hold `arcade.calls` with. */
export function useCallActivity(
    meetingId: string,
    call: ActivityTransport,
    enabled: boolean,
    /** Who decides: the call's actions, or a lobby's (`lobby-actions`). */
    api: ActivityApi = actions
): CallActivity {
    const self = call.participantId ?? "";
    const [mine, setMine] = useState<callGame.ActivityClaim | null>(null);
    const [vouched, setVouched] = useState<ReadonlySet<string>>(new Set());
    const [answer, setAnswer] = useState<actions.CallGamesAnswer | null>(null);
    const [failed, setFailed] = useState(false);
    const [busy, setBusy] = useState(false);
    const asking = useRef(false);
    const { setActivity } = call;
    // The moment claims are judged against, so a pass that ran out stops
    // counting without anybody having to say so. On the server's clock: a
    // pass runs out by its time, not by this browser's.
    const [skew, setSkew] = useState(0);
    const [tick, setTick] = useState(() => Date.now());
    const clock = tick + skew;
    const anyClaims = call.states.size > 0 && enabled;
    useEffect(() => {
        if (!anyClaims) return;
        const timer = window.setInterval(() => setTick(Date.now()), 30_000);
        return () => window.clearInterval(timer);
    }, [anyClaims]);

    const claims = useMemo(() => {
        const found = new Map<string, callGame.ActivityClaim>();
        if (!enabled) return found;
        for (const [seat, state] of call.states) {
            const claim = callGame.readClaim({ activity: state.activity ?? "" });
            if (claim) found.set(seat, claim);
        }
        return found;
    }, [call.states, enabled]);

    // Ask the server once per claim whether it minted it; a claim it did not
    // mint counts for nothing.
    const checked = useRef(new Map<string, boolean>());
    const claimKey = (seat: string, claim: callGame.ActivityClaim) => `${seat}|${claim.pass}`;
    // The room's state changes while an answer is on its way - a seat's own
    // attribute coming back is enough - so an answer is settled against the
    // claims as they are when it lands, never dropped with the render that
    // asked: nothing would ask again, and the two players would not see each
    // other.
    const latestClaims = useRef(claims);
    latestClaims.current = claims;
    // A claim seen a moment before the server can answer for it (the reader's
    // own seat not admitted yet, a request that failed) is asked about again.
    const tries = useRef(new Map<string, number>());
    const unanswered = useRef(0);
    const [vouchRound, setVouchRound] = useState(0);
    const askLater = useCallback((keys: readonly string[], after: number) => {
        window.setTimeout(() => {
            for (const key of keys) checked.current.delete(key);
            setVouchRound((round) => round + 1);
        }, after);
    }, []);
    const askAgain = useCallback(
        (keys: readonly string[]) => {
            const due = keys.filter((key) => {
                const used = (tries.current.get(key) ?? 0) + 1;
                tries.current.set(key, used);
                return used <= VOUCH_RETRIES;
            });
            if (due.length > 0) askLater(due, VOUCH_RETRY_MS);
        },
        [askLater]
    );
    useEffect(() => {
        const unasked = [...claims].filter(
            ([seat, claim]) => !checked.current.has(claimKey(seat, claim))
        );
        if (unasked.length === 0) {
            setVouched((was) => settleVouched(was, claims, checked.current));
            return;
        }
        for (const [seat, claim] of unasked) checked.current.set(claimKey(seat, claim), false);
        const keys = unasked.map(([seat, claim]) => claimKey(seat, claim));
        void api
            .vouchCallGames(
                meetingId,
                unasked.map(([seat, claim]) => ({ seat, claim }))
            )
            .then(({ seats, now }) => {
                unanswered.current = 0;
                for (const [seat, claim] of unasked)
                    checked.current.set(claimKey(seat, claim), seats.includes(seat));
                setSkew(now - Date.now());
                setVouched((was) => settleVouched(was, latestClaims.current, checked.current));
                askAgain(keys.filter((key) => !checked.current.get(key)));
            })
            .catch(() => {
                const wait = VOUCH_RETRY_MS * 2 ** unanswered.current;
                unanswered.current += 1;
                askLater(keys, Math.min(wait, VOUCH_OUTAGE_MAX_MS));
            });
    }, [claims, meetingId, api, askAgain, askLater, vouchRound]);

    const sessions = useMemo(() => {
        const people = [...claims].map(([seat, claim]) => ({ seat, claim }));
        const trusted = new Set(vouched);
        if (mine && self) {
            people.push({ seat: self, claim: mine });
            trusted.add(self);
        }
        return callGame.activitySessions(people, trusted, clock);
    }, [claims, vouched, mine, self, clock]);
    const session = (mine ? sessions.find((each) => each.game === mine.game) : sessions[0]) ?? null;
    const playing = Boolean(session && mine && session.players.includes(self));

    // Renew the pass while playing. The server asks everything again, so a
    // player whose permission was taken away is refused here and leaves.
    // Stepping away is said on the next renewal, and a change in it brings that
    // renewal forward, so the card reads "Idle" within a minute of leaving.
    const away = useGameAway();
    const sentAway = useRef(false);
    useEffect(() => {
        if (!mine) return;
        const due =
            away !== sentAway.current
                ? 0
                : callGame.passExpiresAt(mine.pass) - callGame.RENEW_BEFORE_MS - (Date.now() + skew);
        const timer = window.setTimeout(
            () => {
                sentAway.current = away;
                void api
                    .renewCallGame(meetingId, mine, away)
                    .then((result) => {
                        if ("claim" in result) {
                            setSkew(skewFrom(result.claim));
                            setMine(result.claim);
                            setActivity(callGame.encodeClaim(result.claim));
                        } else {
                            setMine(null);
                            setActivity("");
                            setAnswer({ ok: false, reason: result.reason });
                        }
                    })
                    // Offline for a moment: tried again on the clock's next
                    // tick, and the pass carries on until it runs out.
                    .catch(() => undefined);
            },
            Math.max(0, due)
        );
        return () => window.clearTimeout(timer);
    }, [mine, meetingId, clock, skew, setActivity, api, away]);

    // Asked afresh every time, so a permission given back or a seat admitted
    // since shows the next time anybody looks.
    const ask = useCallback(() => {
        if (!enabled || asking.current) return;
        asking.current = true;
        void api
            .callGames(meetingId)
            .then((next) => {
                setAnswer(next);
                setFailed(false);
            })
            .catch(() => setFailed(true))
            .finally(() => {
                asking.current = false;
            });
    }, [meetingId, enabled, api]);
    // As the reader takes their seat, so the button shows only to whoever may
    // use it, and when somebody starts a game, so the line can offer it.
    const running = sessions.length;
    useEffect(() => {
        if (self) ask();
    }, [self, ask]);
    useEffect(() => {
        if (running) ask();
    }, [running, ask]);

    // The card in the conversation stops counting the reader. Best effort:
    // their pass running out does the same a few minutes later.
    const held = useRef(false);
    held.current = mine !== null;
    const leave = useCallback(() => {
        if (held.current) void api.leaveCallGame(meetingId).catch(() => undefined);
        held.current = false;
        setMine(null);
        setActivity("");
    }, [meetingId, setActivity, api]);

    const play = useCallback(
        (game: string) => {
            setBusy(true);
            void api
                .claimCallGame(meetingId, game)
                .then((result) => {
                    setFailed(false);
                    if ("claim" in result) {
                        setSkew(skewFrom(result.claim));
                        setMine(result.claim);
                        setActivity(callGame.encodeClaim(result.claim));
                    } else {
                        setAnswer({ ok: false, reason: result.reason });
                    }
                })
                .catch(() => setFailed(true))
                .finally(() => setBusy(false));
        },
        [meetingId, setActivity, api]
    );

    // Leaving the call, or closing it, ends taking part.
    useEffect(
        () => () => {
            if (held.current) void api.leaveCallGame(meetingId).catch(() => undefined);
            setActivity("");
        },
        [meetingId, setActivity, api]
    );

    // A game asked for from its card, a notification or an invitation: played
    // once the server has said whether the reader may.
    const answered = answer?.ok === true;
    useEffect(() => {
        if (!enabled || !self) return;
        const take = () => {
            if (!answered) {
                ask();
                return;
            }
            const game = takeActivityJoin(meetingId);
            // Asked for while playing another: that one is left for this one
            if (game) play(game);
        };
        take();
        return onActivityJoin(take);
    }, [enabled, self, answered, meetingId, ask, play]);

    const [focused, setFocused] = useState(false);

    const nameOf = useCallback(
        (seat: string) =>
            call.meeting?.participants.find((person) => person.id === seat)?.name ?? "",
        [call.meeting]
    );
    const gameName = useCallback(
        (id: string) =>
            answer?.ok ? (answer.games.find((game) => game.id === id)?.name ?? null) : null,
        [answer]
    );

    const synced = usePoseSync({ call, self, session, playing, nameOf });
    const runningGame = session?.game ?? null;
    // A module mock or an older host may not carry it, and reading an absent export can throw.
    const joinCallParty = "joinCallParty" in api ? api.joinCallParty : undefined;
    const host = useMemo(
        () =>
            synced && runningGame && joinCallParty
                ? {
                      ...synced,
                      partySeat: async () => {
                          const seat = await joinCallParty(meetingId, runningGame);
                          return seat.ok
                              ? { code: seat.code, token: seat.token }
                              : seat.reason === "full" || seat.reason === "busy"
                                ? { refused: seat.reason }
                                : null;
                      }
                  }
                : synced,
        [synced, runningGame, joinCallParty, meetingId]
    );

    return {
        session,
        sessions,
        mine,
        playing,
        answer,
        failed,
        busy,
        gameName,
        nameOf,
        ask,
        play,
        leave,
        host,
        focused: focused && playing,
        setFocused
    };
}

/** The vouched seats, keeping the same set when nothing changed. */
function settleVouched(
    was: ReadonlySet<string>,
    claims: ReadonlyMap<string, callGame.ActivityClaim>,
    checked: ReadonlyMap<string, boolean>
): ReadonlySet<string> {
    const next = new Set(
        [...claims]
            .filter(([seat, claim]) => checked.get(`${seat}|${claim.pass}`))
            .map(([seat]) => seat)
    );
    return next.size === was.size && [...next].every((seat) => was.has(seat)) ? was : next;
}

type PlayersListener = (players: readonly callGame.FramePlayer[]) => void;
type WorldListener = Parameters<NonNullable<CallActivityHost["onWorld"]>>[0];

/** Positions between the game and the other players: what the game is handed
 *  while the reader plays. */
function usePoseSync({
    call,
    self,
    session,
    playing,
    nameOf
}: {
    call: ActivityTransport;
    self: string;
    session: callGame.ActivitySession | null;
    playing: boolean;
    nameOf: (seat: string) => string;
}): CallActivityHost | null {
    const poses = useRef(new Map<string, callGame.Pose>());
    const heardAt = useRef(new Map<string, number>());
    const lampsOf = useRef(new Map<string, callGame.Lamps>());
    const lampsHeardAt = useRef(new Map<string, number>());
    const lampsLit = useRef(false);
    const aimHeardAt = useRef(new Map<string, number>());
    const aimsRaised = useRef(new Set<string>());
    const aimSent = useRef(false);
    const listeners = useRef(new Set<PlayersListener>());
    const live = useRef({ session, self, playing, nameOf });
    live.current = { session, self, playing, nameOf };
    const timer = useRef<number | null>(null);

    const pushPlayers = useCallback(() => {
        if (timer.current !== null || listeners.current.size === 0) return;
        timer.current = window.setTimeout(() => {
            timer.current = null;
            const { session: now, self: me, playing: inGame, nameOf: name } = live.current;
            if (!now || !inGame) return;
            const players = callGame.framePlayers(now, me, poses.current, name);
            for (const listener of listeners.current) listener(players);
        }, callGame.POSE_EVERY_MS);
    }, []);
    useEffect(
        () => () => {
            if (timer.current !== null) window.clearTimeout(timer.current);
            // A timer cleared and still marked as running would hold back every update after it
            timer.current = null;
        },
        []
    );

    // The match everybody plays: the first player's pick, said again with the
    // position so whoever joins later hears it.
    const picked = useRef<{ mode: string; difficulty: string } | null>(null);
    const matchListeners = useRef(new Set<(match: MatchPick) => void>());
    const worldListeners = useRef(new Set<WorldListener>());
    const worldBuckets = useRef(new Map<string, callGame.EventBucket>());
    const onWorld = useCallback((listener: WorldListener) => {
        worldListeners.current.add(listener);
        return () => {
            worldListeners.current.delete(listener);
        };
    }, []);
    const matchNow = useCallback((): MatchPick => {
        const { session: now, self: me } = live.current;
        return { lead: now?.startedBy === me, ...picked.current };
    }, []);
    const tellMatch = useCallback(() => {
        for (const listener of matchListeners.current) listener(matchNow());
    }, [matchNow]);
    const onMatch = useCallback(
        (listener: (match: MatchPick) => void) => {
            matchListeners.current.add(listener);
            listener(matchNow());
            return () => {
                matchListeners.current.delete(listener);
            };
        },
        [matchNow]
    );
    const leads = session?.startedBy === self;
    useEffect(() => tellMatch(), [leads, tellMatch]);

    // From the other players.
    const { listenActivity, sendActivity } = call;
    const sendWorld = useCallback(
        (event: unknown) => {
            const { session: now, self: me, playing: inGame } = live.current;
            if (!now || !inGame) return;
            const message = callGame.readFrameEvent(now.game, event);
            if (!message) return;
            sendActivity(
                now.players.filter((seat) => seat !== me),
                message,
                !callGame.lossyEvent(message.event)
            );
        },
        [sendActivity]
    );
    const sendMatch = useCallback(() => {
        const { session: now, self: me, playing: inGame } = live.current;
        if (!now || !inGame || now.startedBy !== me || !picked.current) return;
        sendActivity(
            now.players.filter((seat) => seat !== me),
            { kind: "match", game: now.game, ...picked.current }
        );
    }, [sendActivity]);
    const setMatch = useCallback(
        (choice: { readonly mode: string; readonly difficulty: string }) => {
            picked.current = { mode: choice.mode, difficulty: choice.difficulty };
            sendMatch();
        },
        [sendMatch]
    );
    useEffect(
        () =>
            listenActivity((from, raw) => {
                const message = callGame.readActivityMessage(raw);
                if (!message) return;
                const { session: now, self: me } = live.current;
                if (message.kind === "match") {
                    // Only the first player's pick counts
                    if (now && from === now.startedBy && from !== me && message.game === now.game) {
                        const { mode, difficulty } = message;
                        const was = picked.current;
                        if (was?.mode !== mode || was.difficulty !== difficulty) {
                            picked.current = { mode, difficulty };
                            tellMatch();
                        }
                    }
                    return;
                }
                if (message.kind === "world") {
                    // Only from somebody playing the same game as the reader
                    if (!now || from === me || message.game !== now.game) return;
                    if (!now.players.includes(me) || !now.players.includes(from)) return;
                    if (!callGame.takeEvent(worldBuckets.current, from, Date.now())) return;
                    for (const listener of worldListeners.current)
                        listener({ from, host: from === now.startedBy, event: message.event });
                    return;
                }
                const at = Date.now();
                const heard =
                    message.kind === "pose"
                        ? heardAt
                        : message.kind === "lamps"
                          ? lampsHeardAt
                          : aimHeardAt;
                if (!callGame.acceptPose(now, me, from, message, heard.current.get(from), at))
                    return;
                heard.current.set(from, at);
                if (message.kind === "lamps") {
                    if (callGame.anyLampLit(message.lamps))
                        lampsOf.current.set(from, message.lamps);
                    else lampsOf.current.delete(from);
                }
                if (message.kind === "aim") {
                    if (message.aiming) aimsRaised.current.add(from);
                    else aimsRaised.current.delete(from);
                }
                // Lamps and a raised weapon ride on the last position heard; a
                // position takes the last heard, and never its own from the wire.
                const known = message.kind === "pose" ? message.pose : poses.current.get(from);
                if (!known) return;
                const { lamps: _carried, aim: _raised, ...position } = known;
                if (!callGame.lampsCurrent(lampsHeardAt.current.get(from), at))
                    lampsOf.current.delete(from);
                const lamps = lampsOf.current.get(from);
                if (!callGame.lampsCurrent(aimHeardAt.current.get(from), at))
                    aimsRaised.current.delete(from);
                poses.current.set(from, {
                    ...position,
                    ...(lamps && { lamps }),
                    ...(aimsRaised.current.has(from) && { aim: true as const })
                });
                pushPlayers();
            }),
        [listenActivity, pushPlayers, tellMatch]
    );

    // Forget whoever left the game.
    useEffect(() => {
        const players = new Set(session?.players ?? []);
        for (const seat of [...poses.current.keys()]) {
            if (!players.has(seat)) {
                poses.current.delete(seat);
                heardAt.current.delete(seat);
                lampsOf.current.delete(seat);
                lampsHeardAt.current.delete(seat);
                aimHeardAt.current.delete(seat);
                aimsRaised.current.delete(seat);
            }
        }
        if (playing) pushPlayers();
    }, [session, playing, pushPlayers]);

    const onPlayers = useCallback(
        (listener: PlayersListener) => {
            listeners.current.add(listener);
            pushPlayers();
            return () => {
                listeners.current.delete(listener);
            };
        },
        [pushPlayers]
    );

    // To the other players: only a position that fits, and only while playing.
    const lastPose = useRef<{ pose: callGame.Pose; at: number } | null>(null);
    const sendPose = useCallback(
        (pose: callGame.Pose) => {
            const { session: now, self: me, playing: inGame } = live.current;
            if (!now || !inGame) return;
            lastPose.current = { pose, at: Date.now() };
            const others = now.players.filter((seat) => seat !== me);
            const wire = callGame.wireMessages(
                now.game,
                pose,
                lampsLit.current,
                aimSent.current
            );
            lampsLit.current = wire.lit;
            aimSent.current = wire.aiming === true;
            for (const message of wire.messages) sendActivity(others, message);
        },
        [sendActivity]
    );
    const onState = useCallback(
        (state: unknown) => {
            const pose = callGame.readFramePose(state);
            if (pose) sendPose(pose);
        },
        [sendPose]
    );
    // A game paused or in a hidden tab reports nothing, and whoever joins then
    // would never see its player: the last position is said again.
    useEffect(() => {
        if (!playing) return;
        const timer = window.setInterval(() => {
            const last = lastPose.current;
            if (last && Date.now() - last.at >= POSE_REPEAT_MS) sendPose(last.pose);
            sendMatch();
        }, POSE_REPEAT_MS);
        return () => {
            window.clearInterval(timer);
            lastPose.current = null;
            picked.current = null;
        };
    }, [playing, session?.game, sendPose, sendMatch]);

    const name = nameOf(self).trim().slice(0, 64) || "?";
    return useMemo(
        () =>
            playing && self
                ? {
                      self: { id: self, name },
                      onPlayers,
                      onState,
                      onMatch,
                      setMatch,
                      onWorld,
                      sendWorld
                  }
                : null,
        [playing, self, name, onPlayers, onState, onMatch, setMatch, onWorld, sendWorld]
    );
}

/** The games button, beside the hand. Drawn for whoever may play here, and
 *  muted with the reason for whoever may not yet; not drawn where there is no
 *  game to offer. */
export function CallGamesButton({ activity }: { activity: CallActivity }) {
    const t = useTranslations("chat");
    const [open, setOpen] = useState(false);
    const { answer, sessions, playing } = activity;
    if (!answer || (!answer.ok && answer.reason === "missing")) return null;
    const refused = answer.ok ? null : refusal(t, answer.reason);
    return (
        <>
            <button
                type="button"
                onClick={() => {
                    activity.ask();
                    setOpen(true);
                }}
                aria-label={t("callGames.button")}
                title={refused ?? t("callGames.button")}
                aria-pressed={playing}
                className={cn(
                    "flex items-center gap-1 rounded p-1.5 transition-colors",
                    playing
                        ? "bg-primary/10 text-primary"
                        : "text-muted-foreground hover:bg-muted hover:text-foreground",
                    refused && "opacity-50"
                )}
            >
                <Rocket className="size-4 shrink-0" />
            </button>
            {open && (
                <Dialog open onOpenChange={setOpen}>
                    <DialogContent className="max-h-[85vh] max-w-2xl overflow-y-auto overscroll-contain">
                        <DialogHeader>
                            <DialogTitle>{t("callGames.title")}</DialogTitle>
                            <DialogDescription>{t("callGames.synced")}</DialogDescription>
                        </DialogHeader>
                        {answer === null ? (
                            <p className="text-sm text-muted-foreground">
                                {t("callGames.checking")}
                            </p>
                        ) : !answer.ok ? (
                            <p className="text-sm text-muted-foreground">
                                {refusal(t, answer.reason)}
                            </p>
                        ) : (
                            <CallGamesPicker
                                games={answer.games}
                                sessions={sessions}
                                playing={playing ? (activity.session?.game ?? null) : null}
                                busy={activity.busy}
                                onPick={(id) => {
                                    activity.play(id);
                                    setOpen(false);
                                }}
                            />
                        )}
                    </DialogContent>
                </Dialog>
            )}
        </>
    );
}

function refusal(
    t: ReturnType<typeof useTranslations<"chat">>,
    reason: actions.CallGamesRefusal
): string {
    if (reason === "denied") return t("callGames.denied");
    if (reason === "seat") return t("callGames.seat");
    return t("callGames.missing");
}

/** The game this reader is playing, when there is one to draw. */
function playedGame(activity: CallActivity) {
    const { session, playing, answer, host } = activity;
    if (!session || !playing || !host || !answer?.ok) return null;
    const offer = answer.games.find((entry) => entry.id === session.game);
    return offer?.slot.bundle ? { session, host, offer } : null;
}

/** Whether the reader is playing a game the call can draw - what puts it on
 *  the call's stage. */
export function drawsGame(activity: CallActivity): boolean {
    return playedGame(activity) !== null;
}

/**
 * The line that offers a running game to whoever is not in it, and the game
 * itself for whoever is.
 */
export function CallGamesPanel({
    activity,
    onInvite,
    onLeave
}: {
    activity: CallActivity;
    /** Shown as "Invite friends" while the reader plays. */
    onInvite?: () => void;
    /** Instead of the plain Leave, for a lobby whose page goes back. */
    onLeave?: () => void;
}) {
    return drawsGame(activity) ? (
        <CallGameView activity={activity} onInvite={onInvite} onLeave={onLeave} />
    ) : (
        <CallGameOffer activity={activity} />
    );
}

/** The line that offers a running game to whoever is not playing it. Nothing
 *  while there is no game, or while the reader plays it. */
export function CallGameOffer({ activity }: { activity: CallActivity }) {
    const t = useTranslations("chat");
    const { session, answer } = activity;
    if (!session || drawsGame(activity)) return null;
    const game = activity.gameName(session.game) ?? t("callGames.someGame");
    const starter = activity.nameOf(session.startedBy) || t("callGames.someone");
    return (
        <div className="flex min-w-0 shrink-0 flex-wrap items-center gap-2 rounded-md border bg-muted/40 px-3 py-2 text-sm">
            <GameLogo
                slot={
                    answer?.ok
                        ? answer.games.find((offered) => offered.id === session.game)?.cover
                        : undefined
                }
            />
            <span
                className="min-w-0 flex-[1_1_16rem] truncate"
                title={t("callGames.started", { name: starter, game })}
            >
                {t("callGames.started", { name: starter, game })}
                <span className="text-muted-foreground">
                    {" - "}
                    {t("callGames.playing", { count: session.players.length })}
                </span>
            </span>
            <ul className="flex shrink-0 -space-x-1.5 rtl:space-x-reverse" aria-label={t("activityCard.whoIsPlaying")}>
                {session.players.slice(0, 6).map((seat) => (
                    <li
                        key={seat}
                        title={activity.nameOf(seat)}
                        className="rounded-full ring-2 ring-background"
                    >
                        <Avatar
                            person={{ id: seat, name: activity.nameOf(seat) || "?" }}
                            size={20}
                            status={false}
                        />
                    </li>
                ))}
            </ul>
            {answer === null ? null : answer.ok ? (
                <Button
                    className="ms-auto"
                    size="sm"
                    disabled={activity.busy}
                    onClick={() => activity.play(session.game)}
                >
                    {t("callGames.join")}
                </Button>
            ) : (
                <span className="min-w-0 text-xs text-muted-foreground">
                    {refusal(t, answer.reason)}
                </span>
            )}
        </div>
    );
}

/**
 * The game, for whoever plays it: a bar with its name and its controls over
 * the game's frame. A call puts it on its stage and says whether it has the
 * stage to itself (`focused`); a lobby sizes it itself.
 */
export function CallGameView({
    activity,
    onInvite,
    onLeave,
    controls,
    focused = activity.focused,
    onFocus = () => activity.setFocused(!activity.focused),
    away = false,
    className
}: {
    activity: CallActivity;
    onInvite?: () => void;
    onLeave?: () => void;
    /** The call's microphone and hang-up, offered inside the game as well. */
    controls?: Omit<CallActivityControls, "leaveGame">;
    focused?: boolean;
    onFocus?: () => void;
    /** Running out of sight while something else has the stage: nothing in it
     *  can be reached, so a key pressed for the page never lands in the game. */
    away?: boolean;
    /** Its size where it is drawn; a column of its own by default. */
    className?: string;
}) {
    const t = useTranslations("chat");
    const [frame, setFrame] = useState<HTMLElement | null>(null);
    const leaveGame = onLeave ?? activity.leave;
    const micOn = controls?.micOn;
    const toggleMic = controls?.toggleMic;
    const leaveCall = controls?.leaveCall;
    // The call's controls ride along with the host, so the game can offer them
    // to a gamepad or a keyboard that the call's own bar is out of reach of.
    const base = activity.host;
    const host = useMemo(
        () =>
            base && toggleMic && leaveCall && micOn !== undefined
                ? { ...base, controls: { micOn, toggleMic, leaveCall, leaveGame } }
                : base,
        [base, micOn, toggleMic, leaveCall, leaveGame]
    );
    const played = playedGame(activity);
    if (!played || !host) return null;
    const { session, offer } = played;
    const game = activity.gameName(session.game) ?? t("callGames.someGame");

    return (
        <section
            ref={setFrame}
            aria-label={game}
            inert={away || undefined}
            className={cn(
                "flex min-w-0 flex-col overflow-hidden rounded-md border bg-background",
                className ?? cn("min-h-[16rem]", focused ? "flex-[6]" : "flex-[2]")
            )}
        >
            <div className="flex min-w-0 shrink-0 items-center gap-2 border-b px-3 py-1.5 text-sm">
                <Joystick className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate font-medium" title={game}>
                    {game}
                </span>
                <span className="min-w-0 max-w-full shrink-0 truncate text-xs text-muted-foreground" title={t("callGames.playing", { count: session.players.length })}>
                    {t("callGames.playing", { count: session.players.length })}
                </span>
                <button
                    type="button"
                    onClick={onFocus}
                    aria-pressed={focused}
                    aria-label={focused ? t("callGames.unfocus") : t("callGames.focus")}
                    title={focused ? t("callGames.unfocus") : t("callGames.focus")}
                    className="hidden shrink-0 rounded p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground sm:block"
                >
                    {focused ? <Minimize2 className="size-4" /> : <Maximize2 className="size-4" />}
                </button>
                <FullscreenButton target={frame} />
                {onInvite && (
                    <button
                        type="button"
                        onClick={onInvite}
                        aria-label={t("callGames.invite")}
                        title={t("callGames.invite")}
                        className="shrink-0 rounded p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                    >
                        <UserPlus className="size-4" />
                    </button>
                )}
                <Button size="sm" variant="ghost" onClick={leaveGame}>
                    <LogOut className="size-4" />
                    {t("callGames.leave")}
                </Button>
            </div>
            <div className="relative min-h-0 flex-1 bg-black">
                <div key={session.game} className="absolute inset-0">
                    <AppSlotView slot={offer.slot} host={host} />
                </div>
            </div>
        </section>
    );
}

/**
 * Whether the browser is showing this element full screen - or something inside
 * it, which is the game's own frame when the game asked for it from its menu.
 * Either way the call is out of sight and the button's next press is a way
 * out, never a second request on top of the first.
 */
export function showsFullscreen(target: Element | null, current: Element | null): boolean {
    return target !== null && current !== null && (current === target || target.contains(current));
}

/** Whether this element is what the browser is showing full screen, followed
 *  through every way in and out - the button, Escape, the game's own menu. */
function useFullscreen(target: HTMLElement | null): boolean {
    const [on, setOn] = useState(false);
    useEffect(() => {
        const read = () => setOn(showsFullscreen(target, document.fullscreenElement));
        read();
        document.addEventListener("fullscreenchange", read);
        return () => document.removeEventListener("fullscreenchange", read);
    }, [target]);
    return on;
}

/**
 * Full screen for the game, and back. Escape leaves it too, as the browser
 * always allows; hidden where the browser offers no full screen.
 *
 * The keyboard goes back to the game either way: left on this button, the
 * game's Space pressed it, and the game left full screen at the first jump.
 */
export function FullscreenButton({ target }: { target: HTMLElement | null }) {
    const t = useTranslations("chat");
    const on = useFullscreen(target);
    if (!target || typeof document === "undefined" || !document.fullscreenEnabled) return null;
    const label = on ? t("callGames.exitFullscreen") : t("callGames.fullscreen");
    const toGame = () => target.querySelector("iframe")?.focus();
    return (
        <button
            type="button"
            onClick={() => {
                const change = showsFullscreen(target, document.fullscreenElement)
                    ? document.exitFullscreen()
                    : target.requestFullscreen();
                void change.then(toGame, () => undefined);
            }}
            aria-pressed={on}
            aria-label={label}
            title={label}
            className="shrink-0 rounded p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
        >
            {on ? <Shrink className="size-4" /> : <Expand className="size-4" />}
        </button>
    );
}
