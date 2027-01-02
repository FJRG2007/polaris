"use client";

/**
 * A running game: the canvas, what the player needs to know over it, and the
 * menu. As a `pad` the screen draws no scene, only the controls of a seat whose
 * game is watched elsewhere (a TV).
 */

import { useArcadeT } from "../i18n";
import { clockText } from "../kit/player-header";
import { playSound } from "../kit/audio";
import { useControls } from "./controls";
import { Button, Skeleton } from "@polaris/ui";
import type { Link, Session } from "./session";
import type { Frame } from "../../lib/live/game";
import { useEffect, useRef, useState } from "react";
import { MARSH_COLORS, POOL_COLORS } from "./colors";
import { SnakeHud, SnakeOver } from "./snake-hud";
import type { SnakeFrame } from "../../lib/live/snake/view";
import { drawSnakes, newSnakeScene, takeSnakeFrame } from "./snake-draw";
import type { LiveKind } from "../../lib/live/types";
import { useGameInput } from "../party/use-game-input";
import type { MazeFrame } from "../../lib/live/maze/view";
import { drawArena, newScene, takeFrame } from "./arena-draw";
import type { Row, ArenaFrame } from "../../lib/live/arena/view";
import { drawMaze, newMazeScene, takeMazeFrame } from "./maze-draw";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Droplets, Menu, Split } from "lucide-react";

const PANEL = "pointer-events-none rounded-md bg-background/80 px-3 py-2 text-sm text-foreground";
const ARROWS = [ArrowUp, ArrowLeft, ArrowDown, ArrowRight] as const;
const ARROW_PLACES = ["col-start-2", "col-start-1", "col-start-2 row-start-3", "col-start-3"];

interface Hud {
    mass: number;
    rank: number;
    top: readonly Row[];
    left: number | null;
    winner: string | null;
    score: number;
    lives: number;
    level: number;
    phase: MazeFrame["phase"];
    runners: readonly { name: string; score: number }[];
    champion: MazeFrame["winner"];
    /** The ribbon game's own figures, or null in the others. */
    ribbons: Pick<SnakeFrame, "ribbons" | "phase" | "winner" | "me" | "wrap"> | null;
}

const SCENES = { tidepool: "live.poolScene", fireflies: "live.mazeScene", snake: "live.snakeScene" } as const;
const KEY_HINTS = { tidepool: "live.poolKeys", fireflies: "live.mazeKeys", snake: "live.snakeKeys" } as const;

const EMPTY: Hud = {
    mass: 0,
    rank: 0,
    top: [],
    left: null,
    winner: null,
    score: 0,
    lives: 0,
    level: 1,
    phase: "ready",
    runners: [],
    champion: null,
    ribbons: null
};

const isMaze = (frame: Frame): frame is MazeFrame => "runners" in frame;
const isSnake = (frame: Frame): frame is SnakeFrame => "ribbons" in frame;

/** Only what is written over the garden: the bodies are the canvas's. */
function readRibbons(hud: Hud, frame: SnakeFrame): Hud {
    const before = hud.ribbons;
    const ribbons = frame.ribbons.map((each) => ({ ...each, body: [], progress: 0 }));
    const scored = (list: typeof ribbons) => list.reduce((sum, each) => sum + each.score, 0);
    const alive = (list: typeof ribbons) => list.filter((each) => each.alive).length;
    const held = before ? (before.ribbons as typeof ribbons) : null;
    if (frame.phase === "over" && before && before.phase !== "over")
        playSound(frame.winner !== null && frame.winner === frame.me ? "win" : "lose");
    else if (held && alive(ribbons) < alive(held)) playSound("miss");
    else if (held && scored(ribbons) > scored(held)) playSound("capture");
    const { phase, winner, me, wrap } = frame;
    return { ...hud, ribbons: { ribbons, phase, winner, me, wrap } };
}

/** The next heads-up figures, and the sound their change calls for. */
function read(hud: Hud, frame: Frame): Hud {
    if (isSnake(frame)) return readRibbons(hud, frame);
    if (isMaze(frame)) {
        const me = frame.me;
        const score = !me
            ? 0
            : me.side === "runner"
              ? (frame.runners[me.index]?.[4] ?? 0)
              : (frame.toads[me.index]?.[5] ?? 0);
        if (frame.phase === "over" && hud.phase !== "over")
            playSound((frame.winner === "toads") === (me?.side === "toad") ? "win" : "lose");
        else if (frame.lives < hud.lives) playSound("lose");
        else if (frame.level > hud.level) playSound("win");
        else if (score - hud.score >= 100) playSound("capture");
        else if (score > hud.score) playSound("tick");
        return {
            ...hud,
            score,
            lives: frame.lives,
            level: frame.level,
            phase: frame.phase,
            champion: frame.winner,
            runners: frame.runners.map((each) => ({ name: each[3], score: each[4] }))
        };
    }
    const arena: ArenaFrame = frame;
    if (hud.mass > 0 && arena.mass === 0) playSound("lose");
    else if (arena.mass - hud.mass >= 10) playSound("capture");
    if (arena.winner && !hud.winner) playSound("win");
    return {
        ...hud,
        mass: arena.mass,
        rank: arena.rank ?? hud.rank,
        top: arena.top ?? hud.top,
        left: arena.left ?? null,
        winner: arena.winner ?? null
    };
}

const same = (a: Hud, b: Hud) => JSON.stringify(a) === JSON.stringify(b);

export function LivePlay({
    kind,
    session,
    pad,
    watching,
    onLeave,
    room,
    fill
}: {
    kind: LiveKind;
    session: Session;
    pad?: boolean;
    /** A screen that only shows the game (a TV): nothing steers from it. */
    watching?: boolean;
    onLeave?: () => void;
    /** Drawn in a space somebody else sized (a call), not a page of its own. */
    fill?: boolean;
    /** What the menu says about the room: its code and ways to invite. */
    room?: React.ReactNode;
}) {
    const t = useArcadeT();
    const root = useRef<HTMLDivElement>(null);
    const surface = useRef<HTMLDivElement>(null);
    const canvas = useRef<HTMLCanvasElement>(null);
    const [hud, setHud] = useState<Hud>(EMPTY);
    const [link, setLink] = useState<Link>("live");
    /** Who dropped, one line each; a string, so only a change redraws. */
    const [away, setAway] = useState("");
    const [ready, setReady] = useState(false);
    const [menu, setMenu] = useState(false);
    const steer = useControls({
        kind,
        players: watching ? 0 : session.players,
        surface,
        send: session.input,
        onMenu: () => setMenu((open) => !open),
        paused: menu || Boolean(watching)
    });
    const over =
        kind === "snake" ? hud.ribbons?.phase === "over" : kind === "fireflies" && hud.phase === "over";
    // A game on this device stands still while its menu is open
    useEffect(() => {
        session.pause?.(menu);
        return () => session.pause?.(false);
    }, [session, menu]);
    // The menu is walked with a remote or a pad like every other screen
    const idle = useRef<HTMLDivElement>(null);
    useGameInput(menu || over ? root : idle);

    useEffect(() => {
        const arena = newScene();
        const maze = newMazeScene();
        const garden = newSnakeScene();
        const stop = session.subscribe((frame) => {
            const now = performance.now();
            if (isSnake(frame)) takeSnakeFrame(garden, frame, now);
            else if (isMaze(frame)) takeMazeFrame(maze, frame, now);
            else takeFrame(arena, frame, now);
            setReady(true);
            setAway(
                (frame.away ?? [])
                    .map(({ name, leftMs }) => `${Math.ceil(leftMs / 1000)} ${name}`)
                    .join("\n")
            );
            setHud((held) => {
                const next = read(held, frame);
                return same(held, next) ? held : next;
            });
        }, setLink);
        const node = canvas.current;
        const context = node?.getContext("2d");
        let drawing = 0;
        const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
        const draw = (now: number) => {
            drawing = requestAnimationFrame(draw);
            if (!node || !context) return;
            const ratio = Math.min(2, window.devicePixelRatio || 1);
            const width = Math.round(node.clientWidth * ratio);
            const height = Math.round(node.clientHeight * ratio);
            if (node.width !== width || node.height !== height) {
                node.width = width;
                node.height = height;
            }
            if (kind === "tidepool")
                drawArena(context, arena, width, height, now, steer.current, still);
            else if (kind === "snake") drawSnakes(context, garden, width, height, now, still);
            else drawMaze(context, maze, width, height, now, steer.current.dir, still);
        };
        if (!pad) drawing = requestAnimationFrame(draw);
        return () => {
            stop();
            cancelAnimationFrame(drawing);
        };
    }, [session, kind, pad, steer]);

    const press = (input: "split" | "eject") => () =>
        session.input(0, { x: steer.current.x, y: steer.current.y, [input]: true });
    const turn = (dir: number) => () => {
        steer.current.dir = dir;
        steer.current.x = dir === 1 ? -1 : dir === 3 ? 1 : 0;
        steer.current.y = dir === 0 ? -1 : dir === 2 ? 1 : 0;
        session.input(0, kind === "tidepool" ? { x: steer.current.x, y: steer.current.y } : { dir });
    };
    const teamName = (winner: string) =>
        winner.startsWith("#") ? t(`live.teams.${winner.slice(1) as "0" | "1" | "2"}`) : winner;

    return (
        <div
            ref={root}
            className={`relative flex min-w-0 flex-1 flex-col ${fill ? "min-h-[12rem]" : "min-h-[60vh]"}`}
        >
            <div ref={surface} className="relative min-h-0 flex-1 touch-none select-none">
                {!pad && (
                    <canvas
                        ref={canvas}
                        role="img"
                        aria-label={t(SCENES[kind])}
                        className="absolute inset-0 h-full w-full rounded-md"
                    />
                )}
                {!ready && <Skeleton className="absolute inset-0 h-full w-full" />}
                <div className="pointer-events-none absolute inset-x-2 top-2 flex min-w-0 items-start justify-between gap-2">
                    <div className={`${PANEL} min-w-0`} aria-live="polite">
                        {kind === "snake" ? (
                            <SnakeHud garden={hud.ribbons} />
                        ) : kind === "tidepool" ? (
                            <>
                                <p className="tabular-nums">{t("live.mass", { mass: hud.mass })}</p>
                                {hud.rank > 0 && <p>{t("live.rank", { rank: hud.rank })}</p>}
                                {hud.left !== null && (
                                    <p className="tabular-nums">
                                        {t("live.timeLeft", {
                                            time: `${Math.floor(hud.left / 60)}:${String(hud.left % 60).padStart(2, "0")}`
                                        })}
                                    </p>
                                )}
                            </>
                        ) : (
                            <>
                                <p className="tabular-nums">{t("live.score", { score: hud.score })}</p>
                                <p>{t("live.lives", { lives: hud.lives })}</p>
                                <p>{t("live.level", { level: hud.level })}</p>
                            </>
                        )}
                    </div>
                    <div className="flex min-w-0 flex-col items-end gap-2">
                        {!watching && (
                        <Button
                            size="sm"
                            variant="outline"
                            className="pointer-events-auto"
                            aria-expanded={menu}
                            onClick={() => setMenu((open) => !open)}
                        >
                            <Menu className="h-4 w-4" aria-hidden />
                            {t("live.menu")}
                        </Button>
                        )}
                        {!pad && (
                            <ol className={`${PANEL} hidden w-44 min-w-0 empty:hidden sm:block`}>
                                {(kind === "tidepool"
                                    ? hud.top.map((row) => ({ name: row[1], score: row[2] }))
                                    : hud.runners.length > 1
                                      ? hud.runners
                                      : []
                                ).map((row, index) => (
                                    <li key={index} className="flex min-w-0 gap-2">
                                        <span
                                            aria-hidden
                                            className="mt-1.5 h-2 w-2 shrink-0 rounded-full"
                                            style={{
                                                backgroundColor:
                                                    kind === "tidepool"
                                                        ? POOL_COLORS.edge
                                                        : MARSH_COLORS.fireflies[index % 4]
                                            }}
                                        />
                                        <span className="min-w-0 flex-1 truncate" title={row.name}>
                                            {row.name}
                                        </span>
                                        <span className="tabular-nums">{row.score}</span>
                                    </li>
                                ))}
                            </ol>
                        )}
                    </div>
                </div>
                <div
                    role="status"
                    className="pointer-events-none absolute inset-x-4 top-1/3 flex flex-col items-center gap-2 text-center"
                >
                    {link !== "live" && <p className={PANEL}>{t(`live.link.${link}`)}</p>}
                    {away &&
                        away.split("\n").map((line) => {
                            const at = line.indexOf(" ");
                            const name = line.slice(at + 1);
                            const time = clockText(Number(line.slice(0, at)) * 1000);
                            return (
                                <p key={line} className={PANEL}>
                                    {t("party.away", { name, time })}
                                </p>
                            );
                        })}
                    {hud.winner !== null && (
                        <p className={PANEL}>{t("live.winner", { name: teamName(hud.winner) })}</p>
                    )}
                    {kind === "tidepool" && ready && hud.mass === 0 && !watching && !hud.winner && (
                        <p className={PANEL}>{t("live.eaten")}</p>
                    )}
                    {kind === "fireflies" && ready && hud.phase === "ready" && (
                        <p className={PANEL}>{t("live.ready")}</p>
                    )}
                    {kind === "snake" && hud.ribbons && (
                        <SnakeOver garden={hud.ribbons} onAgain={watching ? undefined : session.again} />
                    )}
                    {over && kind === "fireflies" && (
                        <>
                            <p className={PANEL}>{t(`live.over.${hud.champion ?? "toads"}`)}</p>
                            {!watching && (
                                <Button className="pointer-events-auto" data-cursor onClick={session.again}>
                                    {t("live.again")}
                                </Button>
                            )}
                        </>
                    )}
                </div>
                {menu && (
                    <div className="absolute inset-0 flex items-center justify-center bg-background/80 p-4">
                        <div className="flex max-h-full w-full max-w-sm flex-col items-stretch gap-3 overflow-y-auto rounded-md border border-border bg-card p-4">
                            <p className="text-sm text-muted-foreground">
                                {t(KEY_HINTS[kind])}
                            </p>
                            {room}
                            <Button data-cursor data-back onClick={() => setMenu(false)}>
                                {t("live.resume")}
                            </Button>
                            {onLeave && (
                                <Button variant="outline" onClick={onLeave}>
                                    {t("live.leave")}
                                </Button>
                            )}
                        </div>
                    </div>
                )}
            </div>
            {!watching && kind === "tidepool" && (
                <div className="flex shrink-0 flex-wrap justify-end gap-2 pt-2">
                    {(["eject", "split"] as const).map((input) => {
                        const Icon = input === "split" ? Split : Droplets;
                        return (
                            <Button
                                key={input}
                                variant={input === "split" ? "default" : "outline"}
                                className="h-auto min-h-12 min-w-0 flex-1 justify-start gap-3 py-2 text-start sm:max-w-72 sm:flex-none"
                                onClick={press(input)}
                            >
                                <Icon className="size-5 shrink-0" aria-hidden />
                                <span className="flex min-w-0 flex-col">
                                    <span className="flex items-center gap-2 font-semibold">
                                        {t(`live.${input}`)}
                                        <kbd className="rounded border border-current/30 px-1.5 text-[0.6875rem] font-normal opacity-80">
                                            {t(`live.${input}Key`)}
                                        </kbd>
                                    </span>
                                    <span className="truncate text-xs font-normal opacity-80">
                                        {t(`live.${input}Hint`)}
                                    </span>
                                </span>
                            </Button>
                        );
                    })}
                </div>
            )}
            {pad && (
                <div className="mx-auto grid shrink-0 grid-cols-3 gap-2 py-2">
                    {ARROWS.map((Arrow, dir) => (
                        <Button
                            key={dir}
                            variant="outline"
                            className={`h-16 w-16 ${ARROW_PLACES[dir]}`}
                            aria-label={t(`live.ways.${String(dir) as "0" | "1" | "2" | "3"}`)}
                            onClick={turn(dir)}
                        >
                            <Arrow className="h-6 w-6" aria-hidden />
                        </Button>
                    ))}
                </div>
            )}
        </div>
    );
}
