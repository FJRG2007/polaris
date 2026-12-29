"use client";

/**
 * "Play on a TV": the dashboard's own TV list and remote (`castPanel`) for one
 * game, then how the phones get in. A party game's match is opened here, as the
 * reader, once a TV is picked; this screen keeps the host's seat too, so the
 * code, the QR and Start are on the phone as well as on the TV.
 */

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

const devicesSchema = z.object({ devices: z.array(z.object({ transport: z.string().nullable() })) });
const storedSchema = z.object({
    code: z.string(),
    token: z.string(),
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
    className
}: {
    gameId: string;
    party?: PartyKind;
    /** What a party match opened from here is played by. */
    rules?: HouseRules;
    className?: string;
}) {
    const t = useArcadeT();
    const [open, setOpen] = useState(false);
    const name = t(`games.${gameId}.name` as never);
    return (
        <>
            <Button size="sm" variant="outline" className={className} onClick={() => setOpen(true)}>
                <Tv className="h-4 w-4" aria-hidden />
                {t("tv.button")}
            </Button>
            {open && (
                <Dialog open onOpenChange={setOpen}>
                    <DialogContent className="flex max-h-[85vh] max-w-md flex-col gap-4 overflow-y-auto overscroll-contain">
                        <DialogHeader>
                            <DialogTitle className="break-words">{name}</DialogTitle>
                            <DialogDescription>{t("tv.intro")}</DialogDescription>
                        </DialogHeader>
                        <TvPanel gameId={gameId} party={party} rules={rules} name={name} />
                    </DialogContent>
                </Dialog>
            )}
        </>
    );
}

type Session = { state: { phase: string } } | null;

function TvPanel({
    gameId,
    party,
    rules,
    name
}: {
    gameId: string;
    party?: PartyKind;
    rules?: HouseRules;
    name: string;
}) {
    const t = useArcadeT();
    const CastPanel = hostUi.castPanel.CastPanel;
    const [guests, setGuests] = useState(party === "quiz");
    const policy = useGuestPolicy();
    const [quizzes, setQuizzes] = useState<{ id: string; title: string }[] | null>(null);
    const [quizId, setQuizId] = useState("");
    const [match, setMatch] = useState<Stored | null>(() => readStored(gameId));
    const [live, setLive] = useState(false);
    const [error, setError] = useState<Failure | null>(null);
    const source = useMemo(() => ({ kind: "game" as const, gameId }), [gameId]);
    const onSession = useCallback(
        (session: Session) =>
            setLive(Boolean(session && !["ended", "failed"].includes(session.state.phase))),
        []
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
        if (kept && kept.quizId === quizId && kept.guests === guests && kept.rules === chosen) {
            const held = await call(`party/${kept.code}?token=${kept.token}`);
            if (held.ok) return { ...source, match: { code: kept.code, token: kept.token } };
        }
        const answer = await call<{ code: string; token: string }>("party", "POST", {
            kind: party,
            quizId: quizId || undefined,
            play: false,
            guests,
            rules
        });
        if (!answer.ok) {
            setError(answer.error);
            return null;
        }
        const opened = { ...answer.data, quizId, guests, rules: chosen };
        sessionStorage.setItem(storeKey(gameId), JSON.stringify(opened));
        setMatch(opened);
        return { ...source, match: answer.data };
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
            {quizzes && quizzes.length > 0 && !live && (
                <Select
                    aria-label={t("tv.quiz")}
                    value={quizId}
                    onValueChange={setQuizId}
                    options={quizzes.map((quiz) => ({ value: quiz.id, label: quiz.title }))}
                />
            )}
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
                    />
                </div>
            )}
            <p role="alert" className="text-sm text-danger empty:hidden">
                {error && t(`party.errors.${error}`)}
            </p>
            {live && party && match && <RemoteMatch code={match.code} token={match.token} />}
            {live && !party && <PadInvite />}
        </>
    );
}

/** A framed game's way in: this phone in one tap, or the code the TV shows. */
function PadInvite() {
    const t = useArcadeT();
    // Only a phone or a tablet is a controller: a computer is offered the code to scan
    const [touch, setTouch] = useState(false);
    useEffect(() => setTouch(window.matchMedia("(pointer: coarse)").matches), []);
    const QRCodeSVG = hostUi.qrCode?.QRCodeSVG;
    const appUrl = hostUi.appUrl?.useAppUrl() ?? "";
    return (
        <div className="flex min-w-0 flex-col items-center gap-3 text-center">
            {touch && (
                <Button asChild>
                    <Link href="/games/pad">
                        <Gamepad2 className="h-4 w-4" aria-hidden />
                        {t("tv.pad")}
                    </Link>
                </Button>
            )}
            {QRCodeSVG && appUrl && (
                <div className="rounded-md bg-white p-3">
                    <QRCodeSVG value={`${appUrl}/games/pad`} size={160} />
                </div>
            )}
            <p className="text-sm text-muted-foreground">{t("tv.padScan")}</p>
        </div>
    );
}
