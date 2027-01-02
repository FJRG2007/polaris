"use client";

/** A party game's page, laid out as a launcher: the game, how to play it and
 *  the game once chosen. */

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
import { DailyPanel } from "../daily/daily-panel";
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
import { changedRules, gameOptions } from "../../lib/party/house-rules";
import { LanguagePick, type Language } from "../kit/party/language-pick";
import { ChessSetup, useChessRules } from "./chess/chess-setup";
import { ColorPick, useColorWish } from "../kit/party/color-pick";
import type { PartyKind, Quiz } from "../../lib/party/schema";
import { useCallback, useEffect, useRef, useState } from "react";
import {
    ArrowLeft,
    Bot,
    ChevronDown,
    GraduationCap,
    MonitorSmartphone,
    Play,
    Tv,
    User,
    Users
} from "lucide-react";
import { Button, cn, SegmentedControl, Switch } from "@polaris/ui";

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
    /** The way to play picked on the page; null until one is. */
    const [picked, setPicked] = useState<Mode | null>(null);
    const [rulesOpen, setRulesOpen] = useState(false);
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
    /** Counts the daily boards finished here, so the progress reads again. */
    const [scored, setScored] = useState(0);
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
        if (!match) return;
        const token = sessionStorage.getItem(seatKey(match));
        if (token) {
            setSolo(sessionStorage.getItem(soloKey(match)) !== null);
            setRemote({ code: match, token });
            return;
        }
        // Another tab or device: the account's own seat, if it still has one
        let live = true;
        void call<{ token?: string }>(`party/${match}/join`, "GET").then((answer) => {
            if (live && answer.ok && answer.data.token)
                setRemote({ code: match, token: answer.data.token });
        });
        return () => {
            live = false;
        };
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
        const practice = kind === "pool" && mode === "solo";
        const played = isPuzzleKind(kind)
            ? seatedRules(kind, mode, rules)
            : practice
              ? { ...rules, practice: true, teams: false, turnTimer: "off" }
              : rules;
        const seats = kind === "pool"
            ? played.teams
                ? 4
                : 2
            : isRaceKind(kind)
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
                (practice ? [t("party.you"), t("party.pool.practiceTitle")] : undefined) ??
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
        // It keeps streaks and bests, so the server holds it alone too
        else if (mode === "solo" && kind === "reaction")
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
          : isPuzzleKind(kind) || kind === "pool"
          ? ["solo", "screen", "online", "local", "computer"]
          : ["screen", "online", "local", "computer"];

    // The one that starts at once on this device, where the game has one
    const first =
        (["solo", "computer", "local", "online"] as const).find((each) => modes.includes(each)) ??
        modes[0]!;
    const mode = picked && modes.includes(picked) ? picked : first;
    const shared = mode === "screen" || mode === "online";
    const blocked = shared && (!together || busy);
    const words = (each: Mode) =>
        kind === "pool" && each === "solo"
            ? { title: t("party.pool.practiceTitle"), body: t("party.pool.practiceBody") }
            : { title: t(`party.modes.${each}.title`), body: t(`party.modes.${each}.body`) };
    // A library of quizzes and the names being typed bring their own Play
    const tiles = kind !== "quiz" && !naming;
    const options = gameOptions(kind);
    const aside = !inside;
    /** Chosen beside the way to play rather than under the house rules. */
    const beside = ["players", "teams", ...(kind === "pool" ? ["skill"] : [])];
    const changed = changedRules(kind, rules).length;
    const playButton = (className: string) => (
        <Button size="lg" data-cursor disabled={blocked} className={className} onClick={() => choose(mode)}>
            <Play className="h-5 w-5 fill-current" aria-hidden />
            {t("play")}
        </Button>
    );

    return (
        <div
            ref={root}
            onClickCapture={playing || learning ? undefined : pressSound}
            className="kit-root mx-auto flex w-full max-w-6xl flex-col gap-4 px-4 py-6"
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
                    <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                        {!inside && (
                            <Button asChild variant="ghost">
                                <Link href="/games" data-back>
                                    <ArrowLeft className="h-4 w-4 rtl:rotate-180" aria-hidden />
                                    {t("party.allGames")}
                                </Link>
                            </Button>
                        )}
                        <div className="ms-auto flex min-w-0 flex-wrap items-center gap-2">
                            <SoundControls />
                            {!inside && (
                                <Button asChild variant="outline">
                                    <Link href="/play">{t("party.joinWithCode")}</Link>
                                </Button>
                            )}
                        </div>
                    </div>
                    {kind === "word" && !inside && (
                        <DailyPanel gameId={game} onFinished={() => setScored((n) => n + 1)} />
                    )}
                    {!inside && (
                        <header
                            className="kit-rise grid min-w-0 items-center gap-5 overflow-hidden rounded-3xl border border-border bg-card p-4 shadow-xl sm:p-6 md:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]"
                            style={{
                                backgroundImage: `linear-gradient(135deg, ${ACCENTS[kind]}40, transparent 70%)`
                            }}
                        >
                            <div className="kit-pop min-w-0 overflow-hidden rounded-2xl shadow-2xl md:order-last">
                                <PartyCover party={kind} />
                            </div>
                            <div className="flex min-w-0 flex-col items-start gap-3">
                                <h1 className="max-w-full break-words text-4xl font-black tracking-tight sm:text-5xl">
                                    {t(`games.${game}.name` as never)}
                                </h1>
                                <p className="max-w-prose break-words text-base text-muted-foreground">
                                    {t(`games.${game}.summary` as never)}
                                </p>
                                <div className="flex max-w-full flex-wrap items-center gap-3">
                                    {tiles && playButton("min-w-40 px-8 text-lg")}
                                    {hasTutorial(kind) && (
                                        <Button size="lg" variant="outline" onClick={learn}>
                                            <GraduationCap className="h-5 w-5" aria-hidden />
                                            {t("party.howToPlay")}
                                        </Button>
                                    )}
                                </div>
                                {tiles && (
                                    <p className="text-sm font-medium" aria-live="polite">
                                        {words(mode).title}
                                    </p>
                                )}
                                {offered && hasTutorial(kind) && (
                                    <div
                                        role="region"
                                        aria-label={t("party.tutorial.title")}
                                        className="kit-slide flex max-w-full flex-wrap items-center gap-2 text-sm"
                                    >
                                        <p className="font-medium">{t("party.tutorial.offer")}</p>
                                        <Button size="sm" variant="ghost" onClick={learn}>
                                            {t("party.tutorial.start")}
                                        </Button>
                                        <Button size="sm" variant="ghost" onClick={dismissOffer}>
                                            {t("party.tutorial.skip")}
                                        </Button>
                                    </div>
                                )}
                            </div>
                        </header>
                    )}
                    <p role="alert" className="text-sm text-danger empty:hidden">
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
                <div
                    className={cn(
                        "grid min-w-0 items-start gap-4",
                        aside && "lg:grid-cols-[minmax(0,1fr)_22rem]"
                    )}
                >
                    <div className="flex min-w-0 flex-col gap-4">
                        {!together && (
                            <p className="text-sm text-muted-foreground">
                                {t("party.togetherDenied")}
                            </p>
                        )}
                        {tiles && (
                            <ul
                                aria-label={t("party.chooseMode")}
                                className="grid min-w-0 grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))] gap-3"
                            >
                                {modes.map((each, index) => {
                                    const Icon = ICONS[each];
                                    const on = each === mode;
                                    return (
                                        <li
                                            key={each}
                                            className="kit-rise min-w-0"
                                            style={{ animationDelay: `${index * 60}ms` }}
                                        >
                                            <button
                                                type="button"
                                                aria-pressed={on}
                                                data-mode={each}
                                                onClick={() => setPicked(each)}
                                                className={cn(
                                                    "kit-lift flex h-full w-full min-w-0 flex-col items-center gap-2 rounded-2xl border-2 bg-card p-4 text-center",
                                                    on ? "border-primary shadow-lg" : "border-border"
                                                )}
                                            >
                                                <span
                                                    className="flex h-16 w-16 items-center justify-center rounded-2xl text-white shadow-md"
                                                    style={{ background: ACCENTS[kind] }}
                                                >
                                                    <Icon className="h-9 w-9" aria-hidden />
                                                </span>
                                                <span className="max-w-full break-words font-bold">
                                                    {words(each).title}
                                                </span>
                                                <span className="max-w-full break-words text-xs text-muted-foreground">
                                                    {words(each).body}
                                                </span>
                                            </button>
                                        </li>
                                    );
                                })}
                            </ul>
                        )}
                        {!inside && (
                            <div
                                key={mode}
                                data-mode-options
                                className="kit-slide flex min-w-0 flex-col items-center gap-3 empty:hidden"
                            >
                                {tiles && mode === "computer" && kind !== "chess" && kind !== "pool" && (
                                    <SegmentedControl
                                        value={level}
                                        onValueChange={(value) => setLevel(value as Level)}
                                        options={[
                                            { value: "easy", label: t("party.easy") },
                                            { value: "hard", label: t("party.hard") }
                                        ]}
                                    />
                                )}
                                {mode === "computer" && kind === "chess" && (
                                    <ChessSetup
                                        rules={chessRules}
                                        onChange={setChessRules}
                                        options={["strength"]}
                                    />
                                )}
                                {kind === "pool" && mode !== "solo" && (
                                    <SegmentedControl
                                        value={house.rules.teams ? "doubles" : "single"}
                                        onValueChange={(value) =>
                                            house.set("teams", value === "doubles")
                                        }
                                        options={[
                                            { value: "single", label: t("party.pool.single") },
                                            { value: "doubles", label: t("party.pool.doubles") }
                                        ]}
                                    />
                                )}
                                {mode !== "solo" && "players" in options && (
                                    <RulesSetup kind={kind} state={house} only={["players"]} />
                                )}
                                {kind === "pool" && mode === "computer" && (
                                    <RulesSetup kind={kind} state={house} only={["skill"]} />
                                )}
                                {mode !== "screen" && (
                                    <ColorPick
                                        kind={kind}
                                        value={color}
                                        onChange={setColor}
                                        hint={t("party.colors.hint")}
                                    />
                                )}
                                {shared && together && policy === "host" && (
                                    <label className="flex items-center gap-3 text-sm">
                                        <Switch
                                            checked={guests}
                                            onChange={setGuests}
                                            aria-label={t("party.guests")}
                                        />
                                        {t("party.guests")}
                                    </label>
                                )}
                                {tiles && mode === "solo" && kind === "memory" && (
                                    <Button variant="outline" onClick={() => setMapping(true)}>
                                        {t("party.memory.levels.title")}
                                    </Button>
                                )}
                            </div>
                        )}
                        {kind === "quiz" && together && policy === "host" && (
                            <label className="flex items-center gap-3 text-sm">
                                <Switch
                                    checked={guests}
                                    onChange={setGuests}
                                    aria-label={t("party.guests")}
                                />
                                {t("party.guests")}
                            </label>
                        )}
                        {kind === "word" && !inside && (
                            <LanguagePick
                                words
                                value={house.rules.language as Language}
                                onChange={(next) => house.set("language", next)}
                            />
                        )}
                        {kind === "trivia" && !naming && (
                            <OwnQuestions value={ownQuiz} onChange={setOwnQuiz} />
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
                        ) : null}
                        {!inside &&
                            (isBoardKind(kind) ||
                                isRaceKind(kind) ||
                                isPuzzleKind(kind) ||
                                isTableKind(kind) ||
                                isCardKind(kind) ||
                                kind === "chess" ||
                                kind === "draw" ||
                                kind === "pool") && (
                                <p className="break-words text-sm text-muted-foreground">
                                    {t(`party.rules.${kind}`)}
                                </p>
                            )}
                        {!inside && (
                            <section className="min-w-0 rounded-2xl border border-border bg-card">
                                <button
                                    type="button"
                                    aria-expanded={rulesOpen}
                                    onClick={() => setRulesOpen(!rulesOpen)}
                                    className="flex w-full min-w-0 flex-wrap items-center gap-2 rounded-2xl p-4 text-start"
                                >
                                    <span className="font-semibold">{t("party.house.title")}</span>
                                    {changed > 0 && (
                                        <span className="rounded-full bg-primary px-2 text-xs text-primary-foreground">
                                            {t("party.house.changed", { count: changed })}
                                        </span>
                                    )}
                                    <ChevronDown
                                        className={cn(
                                            "ms-auto h-5 w-5 shrink-0 transition-transform",
                                            rulesOpen && "rotate-180"
                                        )}
                                        aria-hidden
                                    />
                                </button>
                                {rulesOpen && (
                                    <div className="kit-slide flex min-w-0 flex-col gap-3 px-4 pb-4">
                                        {kind === "chess" ? (
                                            <ChessSetup
                                                rules={chessRules}
                                                onChange={setChessRules}
                                                options={["clock", "variant"]}
                                            />
                                        ) : (
                                            <RulesSetup kind={kind} state={house} hide={beside} />
                                        )}
                                    </div>
                                )}
                            </section>
                        )}
                        {together && hasTv && (
                            <PlayOnTv
                                gameId={game}
                                party={kind}
                                rules={rules}
                                className="self-center text-muted-foreground"
                            />
                        )}
                        {tiles && !inside && (
                            <div className="sticky bottom-2 z-10 flex md:hidden">
                                {playButton("w-full text-lg shadow-2xl")}
                            </div>
                        )}
                    </div>
                    {aside && (
                        <aside className="min-w-0">
                            <ProgressPanel key={scored} kind={kind} />
                        </aside>
                    )}
                </div>
            )}
        </div>
    );
}
