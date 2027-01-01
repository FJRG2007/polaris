"use client";

/** Pool on screen: aim on the table, set power and spin, and watch the shot. */

import { Button, Slider } from "@polaris/ui";
import { useArcadeT } from "../../i18n";
import { BoardStatus } from "../status";
import { playSound } from "../../kit/audio";
import { BoardBox } from "../../kit/board-box";
import { SEAT_COLORS } from "../../kit/palette";
import type { MatchProps } from "../match-view";
import * as table from "../../../lib/party/pool/table";
import { useCallback, useEffect, useRef, useState } from "react";
import type { HouseRules } from "../../../lib/party/rules/options";
import { drawTable, RAIL, VIEW_HEIGHT, VIEW_WIDTH, type Scene } from "./draw";
import { targets, type PoolState, type Seat } from "../../../lib/party/pool/rules";
import { FRAME, simulate, STEPS_PER_SECOND } from "../../../lib/party/pool/physics";

const COARSE = 3000;
const FINE = 200;
const FRAMES_PER_SECOND = STEPS_PER_SECOND / FRAME;
const SOUNDS = { ball: "clack", rail: "cushion", pocket: "pocket" } as const;

/** A press on the table: setting the cue ball down, turning the aim, or drawing
 *  the cue back. `toward` is the pointer's last bearing, for fine aim. */
type Drag =
    | { readonly kind: "place" }
    | { readonly kind: "aim"; toward: number }
    | { readonly kind: "stick"; readonly from: number; readonly before: number; power: number }
    | { readonly kind: "pull"; toward: number; readonly before: number; power: number };

/** Fine aim turns the cue this many times slower. */
const SLOWED = 10;
/** Pulled back less than this from the cue ball, letting go does not strike. */
const SLACK = table.RADIUS * 3;
/** Table units of pull for each percent of power. */
const PER_PERCENT = 5;

const turned = (angle: number) => ((angle % table.TURN) + table.TURN) % table.TURN;

/** Whether the screen stands upright, where the table is turned to fill it. */
function usePortrait(): boolean {
    const [portrait, setPortrait] = useState(false);
    useEffect(() => {
        const query = window.matchMedia?.("(orientation: portrait)");
        if (!query) return;
        const read = () => setPortrait(query.matches);
        read();
        query.addEventListener?.("change", read);
        return () => query.removeEventListener?.("change", read);
    }, []);
    return portrait;
}

/** Where a fresh turn's aim points: at the nearest ball that may be hit. */
function firstAim(pool: PoolState, seat: Seat, rules: HouseRules): number {
    const cue = pool.balls.find((ball) => ball.n === 0);
    if (!cue) return 0;
    const wanted = targets(pool, seat, rules);
    const near = pool.balls
        .filter((ball) => wanted.includes(ball.n))
        .sort((a, b) => table.distance(cue, a) - table.distance(cue, b))[0];
    return near ? table.angleTo(cue, near) : 0;
}

/** Where a press or a drag is, from -1 to 1 across a round control. */
function within(event: React.PointerEvent): table.Point {
    const box = event.currentTarget.getBoundingClientRect();
    return {
        x: ((event.clientX - box.left) / (box.width || 1)) * 2 - 1,
        y: ((event.clientY - box.top) / (box.height || 1)) * 2 - 1
    };
}

/** Where on the cue ball the cue strikes: a dot dragged over its face. */
function SpinPicker({
    side,
    follow,
    disabled,
    onChange
}: {
    side: number;
    follow: number;
    disabled: boolean;
    onChange: (side: number, follow: number) => void;
}) {
    const t = useArcadeT();
    const button = useRef<HTMLButtonElement>(null);
    const set = useCallback(
        (x: number, y: number) => {
            const away = Math.max(1, Math.sqrt(x * x + y * y) / 100);
            onChange(Math.trunc(x / away), Math.trunc(y / away));
        },
        [onChange]
    );
    useEffect(() => {
        const element = button.current;
        if (!element) return;
        const steer = (event: Event) => {
            const action = (event as CustomEvent<string>).detail;
            if (action === "left") set(side - 25, follow);
            else if (action === "right") set(side + 25, follow);
            else if (action === "up") set(side, follow + 25);
            else if (action === "down") set(side, follow - 25);
            else return;
            event.preventDefault();
        };
        element.addEventListener("arcade:steer", steer);
        return () => element.removeEventListener("arcade:steer", steer);
    }, [side, follow, set]);
    const drag = (event: React.PointerEvent) => {
        const at = within(event);
        set(at.x * 100, -at.y * 100);
    };
    const label = side || follow ? t("party.pool.center") : t("party.pool.spin");
    return (
        <button
            ref={button}
            type="button"
            data-steer
            data-quiet
            disabled={disabled}
            aria-label={t("party.pool.spin")}
            title={label}
            className="relative h-16 w-16 shrink-0 touch-none rounded-full bg-[#f1f5f9] shadow-inner ring-1 ring-border disabled:opacity-50"
            onPointerDown={(event) => {
                event.currentTarget.setPointerCapture?.(event.pointerId);
                drag(event);
            }}
            onPointerMove={(event) => {
                if (event.buttons) drag(event);
            }}
            // A confirm from a key or a remote centers it; a pointer has set it already
            onClick={(event) => {
                if (event.detail === 0) set(0, 0);
            }}
        >
            <span
                aria-hidden
                className="absolute h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[#dc2626]"
                style={{ left: `${50 + side * 0.4}%`, top: `${50 - follow * 0.4}%` }}
            />
        </button>
    );
}

export function PoolView(props: MatchProps) {
    const { view, send, shared } = props;
    const pool = view.pool!;
    const t = useArcadeT();
    const portrait = usePortrait();
    const canvas = useRef<HTMLCanvasElement>(null);
    const surface = useRef<HTMLButtonElement>(null);
    // With two against two the seats alternate sides
    const side = (view.turn % 2) as Seat;
    const practice = view.rules.practice === true;

    // A shot not yet watched rolls first; one already on the table does not replay
    const watched = useRef(pool.last?.seq ?? 0);
    const [rollingSeq, setRolling] = useState<number | null>(null);
    const seq = pool.last?.seq ?? 0;
    const rolling = rollingSeq !== null || seq > watched.current;
    const mayPlay =
        !rolling && view.phase === "playing" && (shared === true || view.you.seat === view.turn);

    const [angle, setAngle] = useState(() => firstAim(pool, side, view.rules));
    const [power, setPower] = useState(50);
    const [spin, setSpin] = useState({ side: 0, follow: 0 });
    const [placed, setPlaced] = useState<table.Point | null>(null);
    const [charging, setCharging] = useState(false);
    const [sent, setSent] = useState(false);
    const drag = useRef<Drag | null>(null);
    const [fine, setFine] = useState(false);
    const shift = useRef(false);
    useEffect(() => {
        const read = (event: KeyboardEvent) => (shift.current = event.shiftKey);
        window.addEventListener("keydown", read, true);
        window.addEventListener("keyup", read, true);
        return () => {
            window.removeEventListener("keydown", read, true);
            window.removeEventListener("keyup", read, true);
        };
    }, []);

    // Each shot played leaves the next one to be set up afresh
    const fresh = useRef(pool.shots);
    useEffect(() => {
        if (fresh.current === pool.shots) return;
        fresh.current = pool.shots;
        setAngle(firstAim(pool, side, view.rules));
        setSpin({ side: 0, follow: 0 });
        setPlaced(null);
        setCharging(false);
        setSent(false);
    }, [pool, side, view.rules]);

    const balls =
        placed && pool.hand
            ? pool.balls.map((ball) => (ball.n === 0 ? { n: 0, ...placed } : ball))
            : pool.balls;
    const cue = balls.find((ball) => ball.n === 0);

    const scene = useRef<Scene>({ balls, aim: null });
    const paint = useCallback(() => {
        if (canvas.current) drawTable(canvas.current, scene.current, portrait);
    }, [portrait]);
    useEffect(() => {
        if (rolling) return;
        scene.current = {
            balls,
            aim: mayPlay
                ? { angle, power, guide: String(view.rules.guide), hand: pool.hand }
                : null
        };
        paint();
    });
    useEffect(() => {
        if (!canvas.current || typeof ResizeObserver === "undefined") return;
        const observer = new ResizeObserver(() => paint());
        observer.observe(canvas.current);
        return () => observer.disconnect();
    }, [paint]);

    const last = useRef(pool.last);
    last.current = pool.last;
    const resting = useRef(pool.balls);
    resting.current = pool.balls;
    useEffect(() => {
        const made = last.current;
        // A rematch starts counting again
        if (!made || seq <= watched.current) {
            watched.current = seq;
            setRolling(null);
            return;
        }
        watched.current = seq;
        setRolling(seq);
        const outcome = simulate(made.from, made.shot, { frames: true });
        playSound("place");
        let heard = 0;
        let start: number | null = null;
        let frame = 0;
        const roll = (now: number) => {
            start ??= now;
            const at = Math.floor(((now - start) / 1000) * FRAMES_PER_SECOND);
            let loudest: (typeof outcome.sounds)[number] | null = null;
            while (heard < outcome.sounds.length && outcome.sounds[heard]!.step <= at * FRAME) {
                const sound = outcome.sounds[heard++]!;
                if (!loudest || sound.speed > loudest.speed) loudest = sound;
            }
            if (loudest) playSound(SOUNDS[loudest.kind]);
            const done = at >= outcome.frames.length - 1;
            scene.current = { balls: done ? resting.current : outcome.frames[at]!, aim: null };
            if (canvas.current) drawTable(canvas.current, scene.current, portrait);
            if (done) setRolling(null);
            else frame = requestAnimationFrame(roll);
        };
        frame = requestAnimationFrame(roll);
        return () => {
            cancelAnimationFrame(frame);
            setRolling(null);
        };
    }, [seq, portrait]);

    const shoot = useCallback(
        async (strength: number) => {
            if (!mayPlay || sent) return;
            setCharging(false);
            setSent(true);
            const at = pool.hand && placed ? placed : {};
            const taken = await send({ type: "pool", angle, power: strength, ...spin, ...at });
            // Refused, so the same shot may be tried again
            if (taken === false) setSent(false);
        },
        [mayPlay, sent, pool.hand, placed, send, angle, spin]
    );

    useEffect(() => {
        if (!charging) return;
        let step = 2;
        const timer = setInterval(() => {
            setPower((held) => {
                if (held + step > 100 || held + step < 1) step = -step;
                return Math.max(1, Math.min(100, held + step));
            });
        }, 24);
        return () => clearInterval(timer);
    }, [charging]);

    /** OK starts the meter, and OK again strikes at what it shows. */
    const confirm = useCallback(() => {
        if (!mayPlay) return;
        if (charging) void shoot(power);
        else {
            setPower(1);
            setCharging(true);
        }
    }, [mayPlay, charging, shoot, power]);

    useEffect(() => {
        const element = surface.current;
        if (!element) return;
        const steer = (event: Event) => {
            const action = (event as CustomEvent<string>).detail;
            event.preventDefault();
            if (action === "confirm") confirm();
            else if (action === "left" || action === "right") {
                const step = fine || shift.current ? COARSE / SLOWED : COARSE;
                setAngle((held) => turned(held + (action === "left" ? -step : step)));
            } else if (action === "up" || action === "down") {
                const step = fine || shift.current ? FINE / 4 : FINE;
                setAngle((held) => turned(held + (action === "up" ? -step : step)));
            }
            else if (charging) setCharging(false);
            // Back steps off the cue first, onto the buttons beside it
            else element.parentElement?.closest("section")?.querySelector("input")?.focus();
        };
        element.addEventListener("arcade:steer", steer);
        return () => element.removeEventListener("arcade:steer", steer);
    }, [confirm, charging, fine]);

    /** The table point under the pointer. */
    const pointed = (event: React.PointerEvent): table.Point => {
        const box = canvas.current!.getBoundingClientRect();
        const x = (event.clientX - box.left) / (box.width || 1);
        const y = (event.clientY - box.top) / (box.height || 1);
        return portrait
            ? { x: y * VIEW_WIDTH - RAIL, y: (1 - x) * VIEW_HEIGHT - RAIL }
            : { x: x * VIEW_WIDTH - RAIL, y: y * VIEW_HEIGHT - RAIL };
    };
    /** Turns the cue toward `to`: at once, or a fraction of the pointer's own turn. */
    const steerTo = (held: { toward: number }, to: number, slowed: boolean) => {
        const swept = turned(to - held.toward + table.TURN / 2) - table.TURN / 2;
        held.toward = to;
        if (slowed) setAngle((was) => turned(was + Math.round(swept / SLOWED)));
        else setAngle(to);
    };
    const move = (point: table.Point, shifted: boolean) => {
        const held = drag.current;
        if (!held || !cue) return;
        if (held.kind === "place") {
            const limit = pool.opening ? table.HEAD.x : table.WIDTH - table.RADIUS;
            const at = {
                x: Math.round(Math.max(table.RADIUS, Math.min(limit, point.x))),
                y: Math.round(
                    Math.max(table.RADIUS, Math.min(table.HEIGHT - table.RADIUS, point.y))
                )
            };
            if (table.isFree(pool.balls, at)) setPlaced(at);
        } else if (held.kind === "aim")
            steerTo(held, table.angleTo(cue, point), fine || shifted);
        else if (held.kind === "stick") {
            const dir = table.heading(angle);
            const along = (point.x - cue.x) * dir.x + (point.y - cue.y) * dir.y;
            held.power = Math.round(Math.max(1, Math.min(100, (held.from - along) / 4)));
            setPower(held.power);
        } else {
            const pulled = table.distance(point, cue) - SLACK;
            if (pulled <= 0) held.power = 0;
            else {
                // The shot goes from the pointer through the cue ball
                steerTo(held, table.angleTo(point, cue), fine || shifted);
                held.power = Math.max(1, Math.min(100, Math.round(pulled / PER_PERCENT)));
            }
            setPower(Math.max(1, held.power));
        }
    };
    const press = (event: React.PointerEvent) => {
        if (!mayPlay || !cue) return;
        event.currentTarget.setPointerCapture?.(event.pointerId);
        setCharging(false);
        const point = pointed(event);
        const dir = table.heading(angle);
        const dx = point.x - cue.x;
        const dy = point.y - cue.y;
        const along = dx * dir.x + dy * dir.y;
        const across = Math.abs(dx * dir.y - dy * dir.x);
        const near = table.distance(point, cue);
        if (pool.hand && near < table.RADIUS * 2) drag.current = { kind: "place" };
        // Pulled back from the cue ball, and letting go strikes
        else if (near < table.RADIUS * 4)
            drag.current = { kind: "pull", toward: angle, before: power, power: 0 };
        // The same from anywhere on the stick, which keeps the aim
        else if (along < 0 && across < table.RADIUS * 2) {
            drag.current = { kind: "stick", from: along, before: power, power: 0 };
            setPower(1);
        } else {
            const toward = table.angleTo(cue, point);
            drag.current = { kind: "aim", toward };
            if (!fine && !event.shiftKey) setAngle(toward);
        }
    };
    const release = () => {
        const held = drag.current;
        drag.current = null;
        if (held?.kind !== "pull" && held?.kind !== "stick") return;
        if (held.power > 5) void shoot(held.power);
        else setPower(held.before);
    };

    const group = (seat: number) => {
        const owned = pool.groups[seat % 2];
        const name = owned ? t(`party.pool.${owned}`) : "";
        if (view.players.length < 3) return name;
        const team = t("party.pool.team", { team: (seat % 2) + 1 });
        return name ? `${team} - ${name}` : team;
    };
    const nine = view.rules.game === "nine";
    const winner = rolling ? null : view.winner;
    const teams = view.players.length > 2;
    // A teammate's win is the reader's own
    const own = shared ? null : view.you.seat;
    const mine = own !== null && typeof winner === "number" && own % 2 === winner ? winner : own;
    const told = pool.foul
        ? t(`party.pool.fouls.${pool.foul}`)
        : pool.opening
          ? t("party.pool.break")
          : nine
            ? t("party.pool.lowest", { ball: targets(pool, side, view.rules)[0] ?? 9 })
            : pool.groups[0] || practice
              ? ""
              : t("party.pool.open");
    const ratio = portrait ? VIEW_HEIGHT / VIEW_WIDTH : VIEW_WIDTH / VIEW_HEIGHT;

    return (
        <section className="flex w-full min-w-0 flex-1 flex-col items-center gap-2">
            <BoardStatus
                // The result waits for the last ball to stop
                {...props}
                view={rolling ? { ...view, phase: "playing", winner: null } : view}
                seats={{
                    turn: view.turn,
                    winner,
                    mine,
                    seated: view.you.seat !== null,
                    colors: SEAT_COLORS.pool,
                    note: nine && !teams ? undefined : group,
                    around: practice,
                    line: rolling
                        ? ""
                        : practice
                          ? t("party.pool.practiceTitle")
                          : teams && typeof winner === "number"
                            ? t("party.pool.teamWins", { team: winner + 1 })
                            : undefined
                }}
            />
            {!rolling && view.phase === "playing" && (
                <p className="max-w-full break-words text-sm text-muted-foreground" role="status">
                    {[told, mayPlay && pool.hand ? t("party.pool.hand") : ""]
                        .filter(Boolean)
                        .join(" · ")}
                </p>
            )}
            <BoardBox ratio={ratio}>
                <button
                    ref={surface}
                    type="button"
                    data-steer
                    data-quiet
                    data-cursor={mayPlay ? true : undefined}
                    data-rolling={rolling ? true : undefined}
                    aria-label={t("party.pool.table")}
                    title={t("party.pool.keys")}
                    className="block h-full w-full touch-none overflow-hidden rounded-xl shadow-2xl"
                    onPointerDown={press}
                    onPointerMove={(event) => move(pointed(event), event.shiftKey)}
                    onPointerUp={release}
                    onPointerCancel={() => (drag.current = null)}
                    onClick={(event) => {
                        if (event.detail === 0) confirm();
                    }}
                >
                    <canvas ref={canvas} aria-hidden className="block h-full w-full" />
                </button>
            </BoardBox>
            {view.phase === "playing" && (
                <div className="flex w-full min-w-0 max-w-2xl flex-wrap items-center justify-center gap-3">
                    <SpinPicker
                        side={spin.side}
                        follow={spin.follow}
                        disabled={!mayPlay}
                        onChange={(side, follow) => setSpin({ side, follow })}
                    />
                    <label className="flex min-w-0 flex-[1_1_12rem] items-center gap-2 text-sm">
                        <span className="shrink-0">{t("party.pool.power")}</span>
                        <Slider
                            min={1}
                            max={100}
                            value={power}
                            disabled={!mayPlay}
                            className="flex-1"
                            format={(value) => `${value}%`}
                            onValueChange={(value) => {
                                setCharging(false);
                                setPower(value);
                            }}
                        />
                    </label>
                    <Button
                        size="sm"
                        variant={fine ? "primary" : "outline"}
                        aria-pressed={fine}
                        onClick={() => setFine(!fine)}
                    >
                        {t("party.pool.fine")}
                    </Button>
                    <Button
                        size="lg"
                        data-action="shoot"
                        disabled={!mayPlay || sent}
                        onClick={() => void shoot(power)}
                    >
                        {t("party.pool.shoot")}
                    </Button>
                </div>
            )}
        </section>
    );
}
