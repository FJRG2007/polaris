"use client";

/**
 * A real-time game's page: play on this device, open a room, join one by its
 * code, or put it on a TV. With a game running it is the whole screen.
 */

import Link from "next/link";
import { LiveTv } from "./tv";
import { LivePlay } from "./play";
import { RoomPanel } from "./room";
import { useArcadeT } from "../i18n";
import { GameStage } from "../kit/stage";
import { useHasTv } from "../play-on-tv";
import { LiveTutorial } from "./tutorial";
import { useRouter } from "next/navigation";
import { hostUi } from "@polaris/app-host/client";
import { findGame } from "../../games/registry";
import { call, type Failure } from "../party/api";
import { MARSH_COLORS, POOL_COLORS, RIBBON_COLORS } from "./colors";
import type { LiveKind } from "../../lib/live/types";
import { LiveOptions, useLiveRules } from "./options";
import { useGameInput } from "../party/use-game-input";
import { LIVE_GAMES } from "../../games/live/definitions";
import { useCallback, useEffect, useRef, useState } from "react";
import { localSession, remoteSession, type Session } from "./session";
import { Button, CodeInput, SegmentedControl, Switch } from "@polaris/ui";
import { ArrowLeft, Bot, CircleHelp, DoorOpen, Gamepad2 } from "lucide-react";

interface Running {
    session: Session;
    code: string | null;
    token: string | null;
    pad: boolean;
    /** Opened the room, so may invite to it. */
    owner: boolean;
}

export function LiveScreen({
    gameId,
    together,
    room
}: {
    gameId: string;
    /** May play with others: rooms are offered. */
    together: boolean;
    /** The code in the address, from an invite or a reload. */
    room: string | null;
}) {
    const t = useArcadeT();
    const router = useRouter();
    const game = findGame(gameId)!;
    const kind: LiveKind = game.live!;
    const root = useRef<HTMLDivElement>(null);
    const [rules, setRules] = useLiveRules(kind);
    const [running, setRunning] = useState<Running | null>(null);
    const [people, setPeople] = useState("1");
    const [code, setCode] = useState("");
    const [pad, setPad] = useState(false);
    const [hunter, setHunter] = useState(false);
    const [help, setHelp] = useState(false);
    const [error, setError] = useState<Failure | null>(null);
    const [busy, setBusy] = useState(false);
    const hasTv = useHasTv();
    const idle = useRef<HTMLDivElement>(null);
    useGameInput(running ? idle : root);
    const versus = kind === "fireflies" && rules.mode === "versus";
    const shared = kind === "snake" || (kind === "fireflies" && rules.mode !== "classic");

    const enter = useCallback(
        async (entered: string, asPad: boolean, asHunter: boolean) => {
            setBusy(true);
            setError(null);
            const answer = await call<{ token: string; kind: LiveKind; owner: boolean }>(
                `live/${entered}/join`,
                "POST",
                { hunter: asHunter }
            );
            setBusy(false);
            if (!answer.ok) return setError(answer.error);
            const query = `?room=${entered}${asPad ? "&pad=1" : ""}`;
            // A code of the other game opens that one
            if (answer.data.kind !== kind) {
                const other = LIVE_GAMES.find((each) => each.live === answer.data.kind)!;
                return router.replace(`/games/${other.id}${query}`);
            }
            window.history.replaceState(null, "", query);
            setRunning({
                session: remoteSession(entered, answer.data.token),
                code: entered,
                token: answer.data.token,
                pad: asPad,
                owner: answer.data.owner
            });
        },
        [kind, router]
    );

    // An invite or a reload names the room, and joining gives the same seat back
    useEffect(() => {
        if (!room || !together) return;
        void enter(room, new URLSearchParams(window.location.search).get("pad") === "1", false);
    }, [room, together, enter]);

    const playHere = () => {
        const count = shared ? Number(people) : 1;
        const names = Array.from({ length: count }, (_, at) =>
            count === 1 ? t("live.you") : t("live.playerName", { number: at + 1 })
        );
        setRunning({
            session: localSession(kind, rules, names, versus),
            code: null,
            token: null,
            pad: false,
            owner: false
        });
    };

    const open = async () => {
        setBusy(true);
        setError(null);
        const answer = await call<{ code: string }>("live", "POST", { kind, rules });
        setBusy(false);
        if (!answer.ok) return setError(answer.error);
        await enter(answer.data.code, false, versus && hunter);
    };

    const [confirm, confirmNode] = hostUi.confirmDialog.useConfirm();
    const leave = async () => {
        // A room's opener leaving ends it for everybody
        const sure = await confirm({
            title: t("live.leaveTitle"),
            description: t(running?.owner ? "live.leaveOwner" : "live.leaveBody"),
            confirmLabel: t("live.leave"),
            danger: true
        });
        if (!sure) return;
        running?.session.leave();
        setRunning(null);
        window.history.replaceState(null, "", window.location.pathname);
    };

    const name = t(`games.${game.id}.name` as never);
    return (
        <GameStage
            title={name}
            accent={
                {
                    tidepool: POOL_COLORS.edge,
                    fireflies: MARSH_COLORS.flare,
                    snake: RIBBON_COLORS.wall
                }[kind]
            }
            mood="lobby"
            exit={
                running ? undefined : (
                    <Button asChild variant="ghost" size="sm">
                        <Link href="/games" data-back>
                            <ArrowLeft className="h-4 w-4" aria-hidden />
                            {t("live.back")}
                        </Link>
                    </Button>
                )
            }
        >
            {running ? (
                <LivePlay
                    kind={kind}
                    session={running.session}
                    pad={running.pad}
                    onLeave={() => void leave()}
                    room={running.code && <RoomPanel gameId={gameId} code={running.code} owner={running.owner} />}
                />
            ) : (
                <div ref={root} className="m-auto flex w-full max-w-xl min-w-0 flex-col gap-4">
                    <p className="text-sm text-muted-foreground">
                        {t(`games.${game.id}.summary` as never)}
                    </p>
                    <LiveOptions kind={kind} rules={rules} onChange={setRules} />
                    {shared && (
                        <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
                            <span>{t("live.onThisDevice")}</span>
                            <SegmentedControl
                                value={people}
                                onValueChange={setPeople}
                                options={["1", "2", "3", "4"].map((value) => ({
                                    value,
                                    label: value
                                }))}
                            />
                        </div>
                    )}
                    <div className="flex min-w-0 flex-wrap gap-2">
                        <Button data-cursor onClick={playHere}>
                            <Bot className="h-4 w-4" aria-hidden />
                            {t("live.playHere")}
                        </Button>
                        {together && (
                            <Button variant="outline" disabled={busy} onClick={() => void open()}>
                                <DoorOpen className="h-4 w-4" aria-hidden />
                                {t("live.openRoom")}
                            </Button>
                        )}
                        {together && hasTv && <LiveTv gameId={gameId} kind={kind} rules={rules} />}
                        <Button variant="ghost" onClick={() => setHelp(true)}>
                            <CircleHelp className="h-4 w-4" aria-hidden />
                            {t("live.howTo")}
                        </Button>
                    </div>
                    {together ? (
                        <div className="flex min-w-0 flex-col gap-3 border-t border-border pt-4">
                            <label htmlFor="live-code" className="text-sm font-medium">
                                {t("live.join")}
                            </label>
                            <CodeInput
                                id="live-code"
                                autoSubmit
                                autoFocus={false}
                                length={6}
                                value={code}
                                onValueChange={(next) => {
                                    setCode(next);
                                    if (next.length === 6 && !busy) void enter(next, pad, hunter);
                                }}
                            />
                            <label className="flex min-w-0 items-center gap-3 text-sm">
                                <Switch checked={pad} onChange={setPad} aria-label={t("live.asPad")} />
                                <Gamepad2 className="h-4 w-4 shrink-0" aria-hidden />
                                <span className="min-w-0">{t("live.asPad")}</span>
                            </label>
                            {kind === "fireflies" && (
                                <label className="flex min-w-0 items-center gap-3 text-sm">
                                    <Switch
                                        checked={hunter}
                                        onChange={setHunter}
                                        aria-label={t("live.asToad")}
                                    />
                                    <span className="min-w-0">{t("live.asToad")}</span>
                                </label>
                            )}
                        </div>
                    ) : (
                        <p className="text-sm text-muted-foreground">{t("live.noRooms")}</p>
                    )}
                    <p role="alert" className="text-sm text-danger empty:hidden">
                        {error && t(`live.errors.${error}` as never)}
                    </p>
                </div>
            )}
            {confirmNode}
            <LiveTutorial kind={kind} open={help} onOpenChange={setHelp} />
        </GameStage>
    );
}
