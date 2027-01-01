"use client";

/**
 * "Play on a TV": the dashboard's own TV list and remote (`castPanel`) for one
 * game, then how the phones get in. A party game's match is opened here, as the
 * reader, once a TV is picked; this screen keeps the host's place (and, unless
 * switched off, a seat to play from) while the TV gets a screen's place. Closing
 * the dialog or leaving the page takes the game off the TV.
 */

import { OwnQuestions } from "./party/own-questions";
import { z } from "zod";
import { useGuestPolicy } from "./use-guest-policy";
import Link from "next/link";
import { useArcadeT } from "./i18n";
import { Gamepad2, Tv } from "lucide-react";
import { call, type Failure } from "./party/api";
import { hostUi } from "@polaris/app-host/client";
import { RemoteMatch } from "./party/remote-match";
import type { PartyKind } from "../lib/party/schema";
import type { HouseRules } from "../lib/party/rules/options";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
    Button,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    Select,
    Switch
} from "@polaris/ui";

const devicesSchema = z.object({
    devices: z.array(z.object({ transport: z.string().nullable() }))
});
const storedSchema = z.object({
    code: z.string(),
    token: z.string(),
    screen: z.string(),
    play: z.boolean(),
    quizId: z.string(),
    guests: z.boolean(),
    /** The house rules it was opened with, as text to compare. */
    rules: z.string().default("")
});
type Stored = z.output<typeof storedSchema>;

const storeKey = (gameId: string) => `polaris.arcade.tv.${gameId}`;

function readStored(gameId: string): Stored | null {
    try {
        const raw = sessionStorage.getItem(storeKey(gameId));
        const read = storedSchema.safeParse(raw ? JSON.parse(raw) : null);
        return read.success ? read.data : null;
    } catch {
        return null;
    }
}

/** Whether the reader has a TV of their own that a game can be sent to. */
export function useHasTv(): boolean {
    const [has, setHas] = useState(false);
    useEffect(() => {
        let live = true;
        void fetch("/api/cast/devices?only=polaris", { cache: "no-store" })
            .then(async (response) => {
                const read = devicesSchema.safeParse(response.ok ? await response.json() : null);
                if (live && read.success)
                    setHas(read.data.devices.some((one) => one.transport === "polaris"));
            })
            .catch(() => undefined);
        return () => {
            live = false;
        };
    }, []);
    return has;
}

export function PlayOnTv({
    gameId,
    party,
    rules,
    compact,
    className
}: {
    gameId: string;
    party?: PartyKind;
    /** What a party match opened from here is played by. */
    rules?: HouseRules;
    /** The icon alone, named for a screen reader and on hover. */
    compact?: boolean;
    className?: string;
}) {
    const t = useArcadeT();
    const [open, setOpen] = useState(false);
    const name = t(`games.${gameId}.name` as never);
    const [confirm, confirmNode] = hostUi.confirmDialog.useConfirm();
    const [live, setLive] = useState(false);
    // Playing from here too: the match gets the room a game needs, not a settings dialog's.
    const [seated, setSeated] = useState(false);
    const change = async (next: boolean) => {
        if (!next && live) {
            const sure = await confirm({
                title: t("tv.leaveTitle"),
                description: t("tv.leaveBody"),
                confirmLabel: t("tv.leave"),
                danger: true
            });
            if (!sure) return;
        }
        if (!next) setLive(false);
        setOpen(next);
    };
    return (
        <>
            <Button
                size="sm"
                variant="ghost"
                className={className}
                aria-label={compact ? t("tv.button") : undefined}
                title={compact ? t("tv.button") : undefined}
                onClick={() => setOpen(true)}
            >
                <Tv className="h-4 w-4" aria-hidden />
                {!compact && t("tv.button")}
            </Button>
            {open && (
                <Dialog open onOpenChange={(next) => void change(next)}>
                    <DialogContent
                        className={
                            seated
                                ? "flex h-[94vh] max-h-[94vh] w-[96vw] max-w-[90rem] flex-col gap-4 overflow-y-auto overscroll-contain"
                                : "flex max-h-[85vh] max-w-lg flex-col gap-4 overflow-y-auto overscroll-contain"
                        }
                    >
                        <DialogHeader>
                            <DialogTitle className="break-words">{name}</DialogTitle>
                            <DialogDescription>{t("tv.intro")}</DialogDescription>
                        </DialogHeader>
                        <TvPanel
                            gameId={gameId}
                            party={party}
                            rules={rules}
                            name={name}
                            onLive={setLive}
                            onSeated={setSeated}
                        />
                    </DialogContent>
                </Dialog>
            )}
            {confirmNode}
        </>
    );
}

type Session = { state: { phase: string } } | null;

function TvPanel({
    gameId,
    party,
    rules,
    name,
    onLive,
    onSeated
}: {
    gameId: string;
    party?: PartyKind;
    rules?: HouseRules;
    name: string;
    onLive: (live: boolean) => void;
    onSeated: (seated: boolean) => void;
}) {
    const t = useArcadeT();
    const CastPanel = hostUi.castPanel.CastPanel;
    const [guests, setGuests] = useState(party === "quiz" || party === "trivia");
    const locale = hostUi.i18nProvider.useLocale();
    const policy = useGuestPolicy();
    // A quiz's opener runs it; in the other games they are one of the players
    const [play, setPlay] = useState(party !== "quiz" && party !== "trivia");
    // Going to the controller page is how this device plays a framed game
    const [toPad, setToPad] = useState(false);
    const [quizzes, setQuizzes] = useState<{ id: string; title: string }[] | null>(null);
    const [quizId, setQuizId] = useState("");
    const [match, setMatch] = useState<Stored | null>(() => readStored(gameId));
    const [live, setLive] = useState(false);
    const [error, setError] = useState<Failure | null>(null);
    const seated = Boolean(live && party && match);
    useEffect(() => onSeated(seated), [seated, onSeated]);
    const source = useMemo(() => ({ kind: "game" as const, gameId }), [gameId]);
    const onSession = useCallback(
        (session: Session) => {
            const on = Boolean(session && !["ended", "failed"].includes(session.state.phase));
            setLive(on);
            onLive(on);
        },
        [onLive]
    );

    useEffect(() => {
        if (party !== "quiz") return;
        let alive = true;
        void call<{ quizzes: { id: string; title: string }[] }>("quizzes").then((answer) => {
            if (!alive) return;
            if (!answer.ok) return setError(answer.error);
            setQuizzes(answer.data.quizzes);
            setQuizId(answer.data.quizzes[0]?.id ?? "");
        });
        return () => {
            alive = false;
        };
    }, [party]);

    /** The match the TV will host: the one already open with these choices, or a new one. */
    const prepare = async () => {
        if (!party) return source;
        setError(null);
        const kept = readStored(gameId);
        const chosen = JSON.stringify(rules ?? null);
        if (
            kept &&
            kept.quizId === quizId &&
            kept.guests === guests &&
            kept.play === play &&
            kept.rules === chosen
        ) {
            const held = await call(`party/${kept.code}?token=${kept.token}`);
            if (held.ok) return { ...source, match: { code: kept.code, token: kept.screen } };
        }
        const answer = await call<{ code: string; token: string; screen: string }>(
            "party",
            "POST",
            {
                kind: party,
                quizId: quizId || undefined,
                play,
                guests,
                rules,
                locale
            }
        );
        if (!answer.ok) {
            setError(answer.error);
            return null;
        }
        const opened = { ...answer.data, play, quizId, guests, rules: chosen };
        sessionStorage.setItem(storeKey(gameId), JSON.stringify(opened));
        setMatch(opened);
        return { ...source, match: { code: opened.code, token: opened.screen } };
    };

    const noQuiz = party === "quiz" && quizzes?.length === 0;
    return (
        <>
            {party && !live && policy === "host" && (
                <label className="flex items-center gap-3 text-sm">
                    <Switch checked={guests} onChange={setGuests} aria-label={t("party.guests")} />
                    {t("party.guests")}
                </label>
            )}
            {party && !live && (
                <label className="flex items-center gap-3 text-sm">
                    <Switch checked={play} onChange={setPlay} aria-label={t("tv.playHere")} />
                    {t("tv.playHere")}
                </label>
            )}
            {quizzes && quizzes.length > 0 && !live && (
                <Select
                    aria-label={t("tv.quiz")}
                    value={quizId}
                    onValueChange={setQuizId}
                    options={quizzes.map((quiz) => ({ value: quiz.id, label: quiz.title }))}
                />
            )}
            {party === "trivia" && !live && <OwnQuestions value={quizId} onChange={setQuizId} />}
            {noQuiz ? (
                <div className="flex flex-wrap items-center gap-2 text-sm">
                    <p className="min-w-0">{t("tv.noQuiz")}</p>
                    <Button asChild size="sm" variant="outline">
                        <Link href="/games/quiz">{t("tv.makeQuiz")}</Link>
                    </Button>
                </div>
            ) : party === "quiz" && !quizId ? null : (
                <div className="flex min-w-0 flex-col gap-3">
                    <CastPanel
                        source={source}
                        title={name}
                        prepare={prepare}
                        onSession={onSession}
                        endOnLeave={!toPad}
                    />
                </div>
            )}
            <p role="alert" className="text-sm text-danger empty:hidden">
                {error && t(`party.errors.${error}`)}
            </p>
            {seated && match && <RemoteMatch code={match.code} token={match.token} />}
            {live && !party && <PadInvite onPad={() => setToPad(true)} />}
        </>
    );
}

/** A framed game's way in: this device in one tap, or the code the TV shows. */
function PadInvite({ onPad }: { onPad: () => void }) {
    const t = useArcadeT();
    // Only a phone or a tablet is a controller: a computer is offered the code to scan
    const [touch, setTouch] = useState(false);
    useEffect(() => setTouch(window.matchMedia("(pointer: coarse)").matches), []);
    const QRCodeSVG = hostUi.qrCode?.QRCodeSVG;
    const appUrl = hostUi.appUrl?.useAppUrl() ?? "";
    return (
        <div className="flex min-w-0 flex-col items-center gap-3 text-center">
            <Button asChild variant={touch ? "primary" : "outline"}>
                <Link href="/games/pad" onClick={onPad}>
                    <Gamepad2 className="h-4 w-4" aria-hidden />
                    {t(touch ? "tv.pad" : "tv.playHere")}
                </Link>
            </Button>
            {QRCodeSVG && appUrl && (
                <div className="rounded-md bg-white p-3">
                    <QRCodeSVG value={`${appUrl}/games/pad`} size={160} />
                </div>
            )}
            <p className="text-sm text-muted-foreground">{t("tv.padScan")}</p>
        </div>
    );
}
