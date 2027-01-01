"use client";

/** A party game's page: how to play it, and the game once chosen. */

import Link from "next/link";
import { useArcadeT } from "../i18n";
import { call, type Failure } from "./api";
import { useGameAudio } from "../kit/audio";
import { KitStyles } from "../kit/styles";
import { ACCENTS } from "../kit/palette";
import { PartyCover } from "../party-covers";
import { RemoteMatch } from "./remote-match";
import { LevelMap, LevelNav } from "./memory/levels";
import { ProgressPanel } from "../progress/progress-panel";
import { GameStage, pressSound } from "../kit/stage";
import { SoundControls } from "../kit/sound-controls";
import { QuizLibrary } from "./quiz-library";
import type { ReadyQuiz } from "../../lib/party/trivia/ready-options";
import { OwnQuestions } from "./own-questions";
import { LocalPlayers } from "./local-players";
import { isAsking } from "../../lib/party/engine";
import { playersNeeded } from "../../lib/party/trivia/options";
import { Tutorial } from "../kit/party/tutorial";
import { useTutorialOffer } from "../kit/party/use-tutorial-offer";
import { hasTutorial } from "../../lib/party/tutorials";
import type { Level } from "../../lib/party/ai";
import { useGameInput } from "./use-game-input";
import { isBoardKind } from "../../lib/party/boards/rules";
import { PARTY_GAMES } from "../../games/party/definitions";
import { isRaceKind, raceSeats } from "../../lib/party/race/rules";
import { hostUi } from "@polaris/app-host/client";
import { PlayOnTv, useHasTv } from "../play-on-tv";
import { useGuestPolicy } from "../use-guest-policy";
import { LocalMatch, type LocalOptions } from "./local-match";
import { useHouseRules } from "./use-rules";
import { isCardKind, isPuzzleKind, isTableKind } from "../../lib/party/engine";
import type { HouseRules } from "../../lib/party/rules/options";
import { RulesSetup } from "../kit/party/rules-setup";
import { LanguagePick, type Language } from "../kit/party/language-pick";
import { ChessSetup, useChessRules } from "./chess/chess-setup";
import { ColorPick, useColorWish } from "../kit/party/color-pick";
import type { PartyKind, Quiz } from "../../lib/party/schema";
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, Bot, GraduationCap, MonitorSmartphone, Tv, User, Users } from "lucide-react";
import { Button, Card, CardBody, SegmentedControl, Switch } from "@polaris/ui";

export type Mode = "solo" | "screen" | "online" | "local" | "computer";

const ICONS = { solo: User, screen: Tv, online: MonitorSmartphone, local: Users, computer: Bot };
/** The rules a puzzle starts with in each mode: alone is one seat, and one
 *  device has nowhere to hide a race's second board. */
function seatedRules(kind: PartyKind, mode: Mode, rules: HouseRules): HouseRules {
    if (mode === "solo") return { ...rules, players: 1 };
    const players = Math.max(2, Number(rules.players));
    const together = kind === "memory" || kind === "reaction" ? "turns" : "coop";
    // One device has one board to show and one finger on it at a time
    const hidden = mode === "local" && (rules.mode === "race" || rules.mode === "together");
    return { ...rules, players, mode: hidden ? together : rules.mode! };
}
const seatKey = (code: string) => `polaris.arcade.host.${code}`;
const soloKey = (code: string) => `polaris.arcade.solo.${code}`;
/** What inside a mode's card is a control of its own rather than the card. */
const CONTROLS = "button, a, input, [role=radiogroup], [role=tablist]";

export function PartyHub({
    kind,
    together,
    match
}: {
    kind: PartyKind;
    together: boolean;
    /** The code of the match this tab opened, after a reload. */
    match: string | null;
}) {
    const t = useArcadeT();
    const root = useRef<HTMLDivElement>(null);
    useGameInput(root);
    const policy = useGuestPolicy();
    const [confirm, confirmNode] = hostUi.confirmDialog.useConfirm();
    const [remote, setRemote] = useState<{ code: string; token: string } | null>(null);
    const [local, setLocal] = useState<LocalOptions | null>(null);
    /** The server match is the reader against the computer alone. */
    const [solo, setSolo] = useState(false);
    const [localOver, setLocalOver] = useState(false);
    /** The map of Twin cards levels is open, and the match is one of its levels. */
    const [mapping, setMapping] = useState(false);
    const [onPath, setOnPath] = useState(false);
    const [guests, setGuests] = useState(isAsking(kind));
    /** A quiz of theirs added to the trivia wheel. */
    const [ownQuiz, setOwnQuiz] = useState("");
    /** Naming who plays the wheel on this device. */
    const [naming, setNaming] = useState(false);
    const locale = hostUi.i18nProvider.useLocale();
    const [level, setLevel] = useState<Level>("hard");
    const [error, setError] = useState<Failure | null>(null);
    const [busy, setBusy] = useState(false);
    /** The quiz editor or the player names are open: leaving goes through their
     *  own Cancel, which asks before unsaved work is lost. */
    const [inside, setInside] = useState(false);
    const game = PARTY_GAMES.find((each) => each.party === kind)!.id;
    const hasTv = useHasTv();
    const house = useHouseRules(kind);
    const [learning, setLearning] = useState(false);
    const [offered, dismissOffer] = useTutorialOffer(kind);
    const learn = () => {
        dismissOffer();
        setLearning(true);
    };
    const [chessRules, setChessRules] = useChessRules();
    const rules = kind === "chess" ? chessRules : house.rules;
    const [color, setColor] = useColorWish(kind);
    // The menu has its own tune; a match brings its own with its stage
    useGameAudio(remote || local || learning ? null : "lobby");

    const address = useCallback(
        (code: string | null) =>
            window.history.replaceState(
                null,
                "",
                code ? `?match=${code}` : window.location.pathname
            ),
        []
    );

    useEffect(() => {
        const token = match ? sessionStorage.getItem(seatKey(match)) : null;
        if (!match || !token) return;
        setSolo(sessionStorage.getItem(soloKey(match)) !== null);
        setRemote({ code: match, token });
    }, [match]);

    const open = async (
        play: boolean,
        quizId?: string,
        names?: string[],
        against?: () => void,
        ready?: ReadyQuiz,
        /** One person alone, held by the server so that it counts. */
        solely = false
    ) => {
        if (busy) return;
        dismissOffer();
        setBusy(true);
        setError(null);
        const answer = await call<{ code: string; token: string }>("party", "POST", {
            kind,
            quizId,
            ready,
            play,
            guests,
            // Against the computer a puzzle seats at least two
            rules:
                against && isPuzzleKind(kind)
                    ? seatedRules(kind, solely ? "solo" : "computer", rules)
                    : rules,
            locale,
            names,
            color: color ?? undefined,
            computer: against && { level, name: t("party.computer") }
        });
        setBusy(false);
        // The computer also plays on this device, where nothing is recorded
        if (!answer.ok) return against ? against() : setError(answer.error);
        if (against) sessionStorage.setItem(soloKey(answer.data.code), "1");
        setSolo(Boolean(against));
        sessionStorage.setItem(seatKey(answer.data.code), answer.data.token);
        address(answer.data.code);
        setRemote(answer.data);
        setNaming(false);
    };

    /** Drops the server match this tab holds, if it holds one. */
    const closeRemote = () => {
        if (!remote) return;
        void call(`party/${remote.code}`, "DELETE", { token: remote.token });
        sessionStorage.removeItem(seatKey(remote.code));
        address(null);
        setRemote(null);
        setLocalOver(false);
    };

    /** A level is always held by the server, which opens it only once earned. */
    const playLevel = async (level: number) => {
        if (busy) return;
        dismissOffer();
        setBusy(true);
        setError(null);
        const answer = await call<{ code: string; token: string }>("party", "POST", {
            kind,
            level,
            play: true,
            guests: false
        });
        setBusy(false);
        if (!answer.ok) return setError(answer.error);
        closeRemote();
        sessionStorage.setItem(soloKey(answer.data.code), "1");
        sessionStorage.setItem(seatKey(answer.data.code), answer.data.token);
        address(answer.data.code);
        setSolo(true);
        setOnPath(true);
        setRemote(answer.data);
    };

    const toMap = () => {
        closeRemote();
        setOnPath(false);
        setMapping(true);
    };

    /** Against the computer the server holds the match, so it counts. */
    const play = (mode: "local" | "computer") => {
        if (mode === "local") return startLocal(mode);
        void open(true, undefined, undefined, () => startLocal(mode));
    };

    const startLocal = (mode: "solo" | "local" | "computer", quiz?: Quiz, names?: string[]) => {
        dismissOffer();
        const computer = mode === "computer";
        const played = isPuzzleKind(kind) ? seatedRules(kind, mode, rules) : rules;
        const seats = isRaceKind(kind)
            ? raceSeats(house.rules)
            : isCardKind(kind) || isTableKind(kind)
              ? Number(house.rules.players)
              : isPuzzleKind(kind)
                ? Number(played.players)
                : 2;
        const numbers = Array.from({ length: seats }, (_, index) => index + 1);
        setLocal({
            kind,
            quiz,
            level: computer ? level : undefined,
            color: color ?? undefined,
            locale,
            rules: played,
            names:
                names ??
                (computer
                    ? [
                          t("party.you"),
                          ...numbers
                              .slice(1)
                              .map((each) =>
                                  seats > 2
                                      ? `${t("party.computer")} ${each - 1}`
                                      : t("party.computer")
                              )
                      ]
                    : numbers.map((number) => t("party.playerNumber", { number })))
        });
    };

    const leave = async () => {
        if (local && !localOver) {
            const sure = await confirm({
                title: t("party.leaveTitle"),
                description: t("party.quitBody"),
                confirmLabel: t("party.leave"),
                danger: true
            });
            if (!sure) return;
        }
        // A level already over has nothing to lose
        if (remote && onPath && localOver) return toMap();
        if (remote) {
            const sure = await confirm({
                title: t(solo ? "party.leaveTitle" : "party.endTitle"),
                description: t(solo ? "party.quitBody" : "party.endBody"),
                confirmLabel: t(solo ? "party.leave" : "party.end"),
                danger: true
            });
            if (!sure) return;
            void call(`party/${remote.code}`, "DELETE", { token: remote.token });
            sessionStorage.removeItem(seatKey(remote.code));
            address(null);
        }
        setRemote(null);
        setLocal(null);
        setLocalOver(false);
        if (onPath) setMapping(true);
        setOnPath(false);
    };

    const choose = (mode: Mode) => {
        if (mode === "local" && kind === "trivia") setNaming(true);
        else if (mode === "screen" || mode === "online")
            void open(mode === "online", ownQuiz || undefined);
        // These keep streaks and bests, so the server holds them alone too
        else if (mode === "solo" && (kind === "word" || kind === "reaction"))
            void open(
                true,
                undefined,
                undefined,
                () => startLocal("solo"),
                undefined,
                true
            );
        else if (mode === "solo") startLocal(mode);
        else play(mode);
    };

    const playing = remote !== null || local !== null;
    const modes: Mode[] = isAsking(kind)
        ? ["screen", "online", "local"]
        : // Drawing and guessing take a screen each
          kind === "draw"
          ? ["screen", "online"]
          : isPuzzleKind(kind)
          ? ["solo", "screen", "online", "local", "computer"]
          : ["screen", "online", "local", "computer"];

    return (
        <div
            ref={root}
            onClickCapture={playing || learning ? undefined : pressSound}
            className="kit-root mx-auto flex w-full max-w-5xl flex-col gap-4 px-4 py-6"
        >
            <KitStyles />
            {confirmNode}
            {learning ? (
                <GameStage
                    title={t(`games.${game}.name` as never)}
                    accent={ACCENTS[kind]}
                    mood={isAsking(kind) ? "quiz" : kind === "sea" ? "sea" : "board"}
                >
                    <Tutorial
                        kind={kind}
                        onClose={() => setLearning(false)}
                        onPlay={
                            isAsking(kind)
                                ? undefined
                                : () => {
                                      setLearning(false);
                                      play("computer");
                                  }
                        }
                    />
                </GameStage>
            ) : playing ? (
                <GameStage
                    title={t(`games.${game}.name` as never)}
                    accent={ACCENTS[kind]}
                    mood={isAsking(kind) ? "quiz" : kind === "sea" ? "sea" : "board"}
                    exit={
                        <Button variant="ghost" size="sm" data-back onClick={() => void leave()}>
                            <ArrowLeft className="h-4 w-4" aria-hidden />
                            {remote && !solo ? t("party.end") : t("party.back")}
                        </Button>
                    }
                >
                    <p role="alert" className="text-center text-sm text-danger">
                        {error && t(`party.errors.${error}`)}
                    </p>
                    {remote && (
                        <LevelNav.Provider
                            value={{ play: (level) => void playLevel(level), map: toMap }}
                        >
                            <RemoteMatch
                                key={remote.code}
                                code={remote.code}
                                token={remote.token}
                                solo={solo}
                                onOver={setLocalOver}
                            />
                        </LevelNav.Provider>
                    )}
                    {local && <LocalMatch {...local} onOver={setLocalOver} />}
                </GameStage>
            ) : (
                <>
                    <div className="flex min-w-0 flex-wrap items-center gap-3">
                        {!inside && (
                            <Button asChild variant="ghost">
                                <Link href="/games" data-back>
                                    <ArrowLeft className="h-4 w-4" aria-hidden />
                                    {t("party.allGames")}
                                </Link>
                            </Button>
                        )}
                        <h1 className="min-w-0 flex-[1_1_12rem] truncate text-2xl font-bold">
                            {t(`games.${game}.name` as never)}
                        </h1>
                        <SoundControls />
                        {!inside && hasTutorial(kind) && (
                            <Button variant="outline" onClick={learn}>
                                <GraduationCap className="h-4 w-4" aria-hidden />
                                {t("party.tutorial.title")}
                            </Button>
                        )}
                        {!inside && (
                            <Button asChild variant="outline">
                                <Link href="/play">{t("party.joinWithCode")}</Link>
                            </Button>
                        )}
                    </div>
                    {!inside && offered && hasTutorial(kind) && (
                        <div
                            role="region"
                            aria-label={t("party.tutorial.title")}
                            className="kit-pop mx-auto flex w-full min-w-0 max-w-md flex-col items-center gap-2 rounded-xl border border-primary bg-background p-4 text-center"
                        >
                            <p className="font-medium">{t("party.tutorial.offer")}</p>
                            <div className="flex max-w-full flex-wrap justify-center gap-2">
                                <Button onClick={learn}>{t("party.tutorial.start")}</Button>
                                <Button variant="ghost" onClick={dismissOffer}>
                                    {t("party.tutorial.skip")}
                                </Button>
                            </div>
                        </div>
                    )}
                    {!inside && (
                        <div className="kit-pop mx-auto w-full max-w-md overflow-hidden rounded-2xl shadow-lg">
                            <PartyCover party={kind} />
                        </div>
                    )}
                    {!inside &&
                        (isBoardKind(kind) ||
                            isRaceKind(kind) ||
                            isPuzzleKind(kind) ||
                            isTableKind(kind) ||
                            kind === "chess" ||
                            kind === "draw" ||
                            isCardKind(kind) ||
                            kind === "pool") && (
                        <p className="mx-auto max-w-xl text-center text-sm text-muted-foreground">
                            {t(`party.rules.${kind}`)}
                        </p>
                    )}
                    <p role="alert" className="text-sm text-danger">
                        {error && t(`party.errors.${error}`)}
                    </p>
                </>
            )}
            {!playing && !learning && mapping && (
                <LevelMap
                    busy={busy}
                    onPlay={(level) => void playLevel(level)}
                    onBack={() => setMapping(false)}
                />
            )}
            {!playing && !learning && !mapping && (
                <>
                    {together ? (
                        policy === "host" && (
                        <label className="flex items-center gap-3 text-sm">
                            <Switch
                                checked={guests}
                                onChange={setGuests}
                                aria-label={t("party.guests")}
                            />
                            {t("party.guests")}
                        </label>
                        )
                    ) : (
                        <p className="text-sm text-muted-foreground">{t("party.togetherDenied")}</p>
                    )}
                    {kind === "chess" ? (
                        <ChessSetup rules={chessRules} onChange={setChessRules} />
                    ) : (
                        !inside && (
                            <>
                                {kind === "word" && (
                                    <LanguagePick
                                        words
                                        value={house.rules.language as Language}
                                        onChange={(next) => house.set("language", next)}
                                    />
                                )}
                                <RulesSetup kind={kind} state={house} />
                            </>
                        )
                    )}
                    {!inside && (
                        <ColorPick
                            kind={kind}
                            value={color}
                            onChange={setColor}
                            hint={t("party.colors.hint")}
                        />
                    )}
                    {kind === "quiz" ? (
                        <QuizLibrary
                            together={together}
                            busy={busy}
                            onOpen={(play, source) =>
                                void open(
                                    play,
                                    "quizId" in source ? source.quizId : undefined,
                                    undefined,
                                    undefined,
                                    "ready" in source ? source.ready : undefined
                                )
                            }
                            onLocal={(quiz, names) => startLocal("local", quiz, names)}
                            onInside={setInside}
                        />
                    ) : naming ? (
                        <LocalPlayers
                            needed={playersNeeded(rules)}
                            onCancel={() => setNaming(false)}
                            onStart={(names) => void open(false, ownQuiz || undefined, names)}
                        />
                    ) : (
                        <>
                        {kind === "trivia" && (
                            <OwnQuestions value={ownQuiz} onChange={setOwnQuiz} />
                        )}
                        <ul className="grid gap-4 sm:grid-cols-2">
                            {modes.map((mode) => {
                                const Icon = ICONS[mode];
                                const shared = mode === "screen" || mode === "online";
                                return (
                                    <li
                                        key={mode}
                                        className="kit-rise kit-lift min-w-0 rounded-lg"
                                        style={{ animationDelay: `${modes.indexOf(mode) * 70}ms` }}
                                    >
                                        <Card
                                            className="h-full cursor-pointer"
                                            onClick={(event) => {
                                                // A click on the card, not on one of its controls
                                                const target = event.target as HTMLElement;
                                                if (target.closest(CONTROLS)) return;
                                                if (shared && (!together || busy)) return;
                                                choose(mode);
                                            }}
                                        >
                                            <CardBody className="flex h-full min-w-0 flex-col items-start gap-3">
                                                <span
                                                    className="flex h-12 w-12 items-center justify-center rounded-xl text-white"
                                                    style={{ background: ACCENTS[kind] }}
                                                >
                                                    <Icon className="h-7 w-7" aria-hidden />
                                                </span>
                                                <p className="font-medium">
                                                    {t(`party.modes.${mode}.title`)}
                                                </p>
                                                <p className="flex-1 text-sm text-muted-foreground">
                                                    {t(`party.modes.${mode}.body`)}
                                                </p>
                                                {mode === "computer" && kind !== "chess" && kind !== "pool" && (
                                                    <SegmentedControl
                                                        value={level}
                                                        onValueChange={(value) =>
                                                            setLevel(value as Level)
                                                        }
                                                        options={[
                                                            {
                                                                value: "easy",
                                                                label: t("party.easy")
                                                            },
                                                            {
                                                                value: "hard",
                                                                label: t("party.hard")
                                                            }
                                                        ]}
                                                    />
                                                )}
                                                <div className="flex max-w-full flex-wrap gap-2">
                                                    <Button
                                                        size="lg"
                                                        disabled={shared && (!together || busy)}
                                                        onClick={() => choose(mode)}
                                                    >
                                                        {t("play")}
                                                    </Button>
                                                    {mode === "solo" && kind === "memory" && (
                                                        <Button
                                                            size="lg"
                                                            variant="outline"
                                                            onClick={() => setMapping(true)}
                                                        >
                                                            {t("party.memory.levels.title")}
                                                        </Button>
                                                    )}
                                                </div>
                                            </CardBody>
                                        </Card>
                                    </li>
                                );
                            })}
                        </ul>
                        </>
                    )}
                    {together && hasTv && (
                        <PlayOnTv
                            gameId={game}
                            party={kind}
                            rules={rules}
                            className="self-center text-muted-foreground"
                        />
                    )}
                    {!inside && <ProgressPanel kind={kind} />}
                </>
            )}
        </div>
    );
}
