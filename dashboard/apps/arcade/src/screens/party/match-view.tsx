"use client";

/**
 * A match as one viewer sees it, drawn the same however it is played: every
 * mode hands this the view and a way to send an action.
 */

import { useArcadeT } from "../i18n";
import { useState } from "react";
import { SeaView } from "./sea-view";
import { Button, SegmentedControl } from "@polaris/ui";
import { GridView } from "./grid-view";
import { Tutorial } from "../kit/party/tutorial";
import { hasTutorial } from "../../lib/party/tutorials";
import { Avatar } from "../kit/player-header";
import { Tones } from "../kit/tones";
import { ColorPick, colorSwatches } from "../kit/party/color-pick";
import { QuizView } from "./quiz-view";
import { Ranking } from "../kit/ranking";
import { TurnClock } from "../kit/turn-clock";
import { TurnNotice } from "../kit/turn-notice";
import { AwayNotice } from "../kit/away-notice";
import { HistoryPanel } from "../kit/history-panel";
import { canResign } from "../../lib/party/resign";
import { ResignButton } from "../kit/resign-button";
import { LobbyRules } from "../kit/party/lobby-rules";
import { LanguagePick } from "../kit/party/language-pick";
import { RulesSummary } from "../kit/party/rules-summary";
import { changedRules } from "../../lib/party/house-rules";
import { playersNeeded } from "../../lib/party/trivia/options";
import { isAsking } from "../../lib/party/engine";
import { BoardView } from "./board-view";
import { ChessView } from "./chess/chess-view";
import { ChessSetup } from "./chess/chess-setup";
import { isBoardKind } from "../../lib/party/boards/rules";
import { isRaceKind } from "../../lib/party/race/rules";
import { RaceView } from "./race-view";
import { ShedView } from "./shed-view";
import { BriscaView } from "./brisca/view";
import { ChinchonView } from "./chinchon/view";
import { isCardKind } from "../../lib/party/engine";
import { MemoryView } from "./memory/view";
import { MinesView } from "./mines/view";
import { WordView } from "./word/view";
import { ReactionView } from "./reaction/view";
import { DrawBoard } from "./draw/view";
import { OwnWords } from "./draw/own-words";
import { BingoView } from "./bingo/view";
import { DominoesView } from "./dominoes/view";
import { PoolView } from "./pool/view";
import { fewestToStart, isPuzzleKind, isTableKind } from "../../lib/party/engine";
import { Bot, GraduationCap, UserMinus, Users } from "lucide-react";
import type { Level } from "../../lib/party/ai";
import { hostUi } from "@polaris/app-host/client";
import { CLOCK_MINUTES, type Action } from "../../lib/party/schema";
import type { MatchView } from "../../lib/party/engine";

export interface MatchProps {
    readonly view: MatchView;
    /** Where the answer comes from a server, whether it took the action. */
    readonly send: (action: Action) => void | Promise<boolean>;
    /** Two people on one device: the board names players instead of saying "you". */
    readonly shared?: boolean;
    /** On a TV, which has no account: nothing that needs one is offered. */
    readonly onTv?: boolean;
    /** A tutorial step: it leads, so nothing here offers another game. */
    readonly coach?: boolean;
}

/** Where to join, for a match other devices can enter. */
function Invite({ code }: { code: string }) {
    const t = useArcadeT();
    const QRCodeSVG = hostUi.qrCode?.QRCodeSVG;
    // The phone scanning this may not resolve the name this screen was opened by
    const appUrl = hostUi.appUrl?.useAppUrl() ?? "";
    const link = `${appUrl}/play/${code}`;
    return (
        <div className="flex min-w-0 flex-col items-center gap-3 text-center">
            <p className="kit-pop text-6xl font-black tracking-widest sm:text-7xl">{code}</p>
            {QRCodeSVG && (
                <div className="rounded-md bg-white p-3">
                    <QRCodeSVG value={link} size={200} />
                </div>
            )}
            <p className="max-w-full break-all text-sm text-muted-foreground">
                {t("party.scan", { url: link })}
            </p>
        </div>
    );
}

/** The host's choice of language, before a game and between two. */
function MatchLanguage({ view, send }: MatchProps) {
    if (view.language === null || !view.you.host) return null;
    return (
        <LanguagePick
            value={view.language}
            words={view.kind === "word"}
            onChange={(language) => void send({ type: "language", language })}
        />
    );
}

/** Who is in the match, each with the way out the host may show them. */
function Roster({ view, send }: MatchProps) {
    const t = useArcadeT();
    const { host, playerId } = view.you;
    return (
        <ul className="flex max-w-full flex-wrap justify-center gap-2">
            {view.players.map((player) => (
                <li
                    key={player.id}
                    className="kit-pop flex min-w-0 max-w-full items-center gap-2 rounded-full border border-border bg-muted py-1 pl-1 pr-3"
                >
                    <Avatar
                        name={player.name}
                        account={player.account}
                        color={
                            typeof player.color === "number"
                                ? colorSwatches(view.kind)[player.color]
                                : undefined
                        }
                        className="h-8 w-8 text-sm"
                    />
                    <span className="truncate" title={player.name}>
                        {player.name}
                    </span>
                    {host && player.id !== playerId && (
                        <Button
                            variant="ghost"
                            size="sm"
                            aria-label={t("party.remove", { name: player.name })}
                            title={t("party.remove", { name: player.name })}
                            onClick={() => void send({ type: "kick", playerId: player.id })}
                        >
                            <UserMinus className="h-4 w-4" aria-hidden />
                        </Button>
                    )}
                </li>
            ))}
        </ul>
    );
}

/** The host's list of players while a game is on, to free an abandoned seat. */
function Seats({ view, send }: MatchProps) {
    const t = useArcadeT();
    const [open, setOpen] = useState(false);
    return (
        <div className="flex min-w-0 shrink-0 flex-col items-center gap-3">
            <Button
                variant="ghost"
                size="sm"
                aria-expanded={open}
                onClick={() => setOpen((shown) => !shown)}
            >
                <Users className="h-4 w-4" aria-hidden />
                {t("party.players", { count: view.playerCount })}
            </Button>
            {open && <Roster view={view} send={send} />}
        </div>
    );
}

/** The time each player gets in a board game, which the host picks. */
function ClockChoice({ view, send }: MatchProps) {
    const t = useArcadeT();
    const minutes = view.clock ? view.clock.totalMs / 60_000 : 0;
    const label = (value: number) =>
        value ? t("party.minutes", { count: value }) : t("party.clockOff");
    if (!view.you.host)
        return minutes ? (
            <p className="text-sm text-muted-foreground">
                {t("party.clockTitle")}: {label(minutes)}
            </p>
        ) : null;
    return (
        <div className="flex min-w-0 flex-col items-center gap-1">
            <p className="text-sm text-muted-foreground">{t("party.clockTitle")}</p>
            <div
                role="group"
                aria-label={t("party.clockTitle")}
                className="flex max-w-full flex-wrap justify-center gap-1"
            >
                {CLOCK_MINUTES.map((value) => (
                    <Button
                        key={value}
                        size="sm"
                        variant={value === minutes ? "primary" : "outline"}
                        aria-pressed={value === minutes}
                        onClick={() => void send({ type: "clock", minutes: value })}
                    >
                        {label(value)}
                    </Button>
                ))}
            </div>
        </div>
    );
}

/** The first numbered name nobody seated holds: a kick leaves gaps. */
function freeName(base: string, view: MatchProps["view"]): string {
    const taken = new Set(view.players.map((player) => player.name));
    let number = 1;
    while (taken.has(`${base} ${number}`)) number++;
    return `${base} ${number}`;
}

/** The host fills the second seat of a board game with the computer. */
function AddComputer({
    send,
    name,
    levels
}: Pick<MatchProps, "send"> & { name: string; levels: boolean }) {
    const t = useArcadeT();
    const [level, setLevel] = useState<Level>("easy");
    const [busy, setBusy] = useState(false);
    return (
        <div className="flex min-w-0 flex-wrap items-center justify-center gap-2">
            {levels && <SegmentedControl
                value={level}
                onValueChange={(value) => setLevel(value as Level)}
                options={[
                    { value: "easy", label: t("party.easy") },
                    { value: "hard", label: t("party.hard") }
                ]}
            />}
            <Button
                variant="outline"
                disabled={busy}
                onClick={() => {
                    setBusy(true);
                    void Promise.resolve(
                        send({ type: "computer", level, name })
                    ).finally(() => setBusy(false));
                }}
            >
                <Bot className="h-4 w-4" aria-hidden />
                {t("party.addComputer")}
            </Button>
        </div>
    );
}

function Lobby({ view, send, code, onTv }: MatchProps & { code?: string }) {
    const t = useArcadeT();
    const PartyInviteButton = hostUi.partyInvite?.PartyInviteButton;
    const { host, playerId } = view.you;
    const mine = view.players.find((player) => player.id === playerId);
    return (
        <div className="m-auto flex min-w-0 flex-col items-center gap-6">
            {code && host && <Invite code={code} />}
            <MatchLanguage view={view} send={send} />
            {code && host && !onTv && PartyInviteButton && <PartyInviteButton code={code} />}
            <p className="kit-bob text-lg text-muted-foreground" aria-live="polite">
                {!host && isAsking(view.kind) ? t("party.waitingHost") : t("party.waitingPlayers")}
            </p>
            {view.kind !== "chess" && <RulesSummary kind={view.kind} rules={view.rules} />}
            {host && view.kind !== "chess" && !isAsking(view.kind) && (
                <LobbyRules kind={view.kind} rules={view.rules} send={send} />
            )}
            <p className="font-medium">{t("party.players", { count: view.playerCount })}</p>
            <Roster view={view} send={send} />
            {mine && (
                <ColorPick
                    kind={view.kind}
                    value={mine.color ?? null}
                    taken={view.players.flatMap((player) =>
                        player.id !== mine.id && player.color !== undefined ? [player.color] : []
                    )}
                    onChange={(color) => void send({ type: "color", color })}
                />
            )}
            {view.kind === "chess" ? (
                <ChessSetup
                    rules={view.rules}
                    onChange={
                        host
                            ? (rules) => void send({ type: "rules", rules: rules as Record<string, string> })
                            : undefined
                    }
                />
            ) : (
                !isAsking(view.kind) &&
                !isCardKind(view.kind) &&
                view.kind !== "draw" &&
                !isTableKind(view.kind) &&
                view.kind !== "pool" &&
                !isRaceKind(view.kind) &&
                !isPuzzleKind(view.kind) && <ClockChoice view={view} send={send} />
            )}
            {view.draw && <OwnWords view={view} send={send} />}
            {host &&
                !isAsking(view.kind) &&
                view.kind !== "draw" &&
                view.playerCount < view.seats &&
                (isRaceKind(view.kind) ||
                    isCardKind(view.kind) ||
                    isPuzzleKind(view.kind) ||
                    isTableKind(view.kind) ||
                    view.seats > 2 ||
                    !view.players.some((player) => player.computer)) && (
                    <AddComputer
                        send={send}
                        // Chess sets its own strength with the rest of the match
                        levels={view.kind !== "chess" && view.kind !== "pool"}
                        name={
                            isRaceKind(view.kind) ||
                            isCardKind(view.kind) ||
                            isPuzzleKind(view.kind) ||
                            isTableKind(view.kind) ||
                            view.seats > 2
                                ? freeName(t("party.computer"), view)
                                : t("party.computer")
                        }
                    />
                )}
            {view.kind === "trivia" && view.playerCount < playersNeeded(view.rules) && (
                <p className="text-sm text-muted-foreground">
                    {t("party.trivia.needPlayers", { count: playersNeeded(view.rules) })}
                </p>
            )}
            {view.draw && !view.draw.ready && (
                <p className="text-sm text-muted-foreground">
                    {t("party.drawing.needWords", { count: Number(view.rules.choices) })}
                </p>
            )}
            {host && (isAsking(view.kind) || fewestToStart(view.kind) > 0 || view.draw) && (
                <Button
                    size="lg"
                    disabled={
                        view.draw?.ready === false ||
                        view.playerCount <
                        (view.kind === "trivia"
                            ? playersNeeded(view.rules)
                            : fewestToStart(view.kind) || 1)
                    }
                    onClick={() => send({ type: "start" })}
                >
                    {t("party.start")}
                </Button>
            )}
        </div>
    );
}

/** A match with its tutorial one press away, the game kept as it was meanwhile. */
export function MatchBoard(props: MatchProps & { code?: string }) {
    const t = useArcadeT();
    const [learning, setLearning] = useState(false);
    if (props.coach || props.onTv || !hasTutorial(props.view.kind)) return <Play {...props} />;
    return (
        <>
            {/* First, so its drawings' ids win over those of the hidden game */}
            {learning && <Tutorial kind={props.view.kind} onClose={() => setLearning(false)} />}
            <div className={learning ? "hidden" : "contents"}>
                <Play {...props} />
                <Button
                    variant="ghost"
                    size="sm"
                    className="shrink-0 self-center"
                    onClick={() => setLearning(true)}
                >
                    <GraduationCap className="h-4 w-4" aria-hidden />
                    {t("party.tutorial.title")}
                </Button>
            </div>
        </>
    );
}

function Play({ view, send, shared, code, onTv, coach }: MatchProps & { code?: string }) {
    if (view.phase === "lobby") return <Lobby view={view} send={send} code={code} onTv={onTv} />;
    const Game = isBoardKind(view.kind)
        ? BoardView
        : view.kind === "draw"
          ? DrawBoard
        : isRaceKind(view.kind)
          ? RaceView
          : view.kind === "shed"
          ? ShedView
          : view.kind === "brisca"
          ? BriscaView
          : view.kind === "chinchon"
          ? ChinchonView
          : view.kind === "memory"
          ? MemoryView
          : view.kind === "mines"
          ? MinesView
          : view.kind === "word"
          ? WordView
          : view.kind === "reaction"
          ? ReactionView
          : view.kind === "bingo"
          ? BingoView
          : view.kind === "dominoes"
          ? DominoesView
          : view.kind === "pool"
          ? PoolView
          : isAsking(view.kind)
          ? QuizView
          : view.kind === "chess"
            ? ChessView
            : view.kind === "sea"
            ? SeaView
            : GridView;
    return (
        <>
            {!shared && !coach && <TurnNotice view={view} />}
            {!coach && view.phase !== "over" && <AwayNotice view={view} />}
            {view.turnLeftMs !== null && view.phase === "playing" && <TurnClock view={view} />}
            {view.phase === "over" && !coach && <MatchLanguage view={view} send={send} />}
            {view.ranking && view.ranking.length > 0 && <Ranking view={view} />}
            <Tones.Provider value={view.colors}>
                <Game view={view} send={send} shared={shared} coach={coach} />
            </Tones.Provider>
            {!coach && view.kind !== "chess" && !view.memory?.level && changedRules(view.kind, view.rules).length > 0 && (
                <RulesSummary kind={view.kind} rules={view.rules} />
            )}
            {!coach && view.history.length > 0 && <HistoryPanel view={view} />}
            {!coach &&
                canResign(view) &&
                view.players.some(
                    (player) => player.id === view.you.playerId && !player.computer
                ) && (
                    <div className="flex shrink-0 justify-center">
                        <ResignButton onResign={() => void send({ type: "resign" })} />
                    </div>
                )}
            {code && view.you.host && !view.turns && <Seats view={view} send={send} />}
        </>
    );
}
