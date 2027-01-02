"use client";

/**
 * The word of the day, first on the word game's page: one scored board a day,
 * its streak, and the board of a challenge opened from a chat
 * (`?challenge=<code>`) with how everybody who finished it did.
 */

import Link from "next/link";
import { call } from "../party/api";
import { useArcadeT } from "../i18n";
import { useEffect, useState } from "react";
import { clock } from "../rankings/rankings";
import { WordPlay } from "../party/word/board";
import { copyText } from "@polaris/ui/clipboard";
import { useSearchParams } from "next/navigation";
import { Check, Copy, Flame } from "lucide-react";
import { hostUi } from "@polaris/app-host/client";
import * as rules from "../../lib/party/word/rules";
import { ChallengeButton } from "../rankings/challenge";
import type { Attempt, ChallengeFacts, Compared } from "../../lib/daily/word";
import { Button, Card, CardBody, SegmentedControl, Skeleton } from "@polaris/ui";

interface State {
    readonly day: string;
    readonly attempt: Attempt | null;
    readonly streak: number;
    readonly challenge: ChallengeFacts | null;
    readonly results: readonly Compared[] | null;
    readonly canSend: boolean;
}

export function DailyPanel({ gameId, onFinished }: { gameId: string; onFinished: () => void }) {
    const t = useArcadeT();
    const challenge = useSearchParams()?.get("challenge") ?? null;
    const locale = hostUi.i18nProvider?.useLocale();
    const [lang, setLang] = useState<rules.Lang>(
        locale?.toLowerCase().startsWith("es") ? "es" : "en"
    );
    const [state, setState] = useState<State | null>(null);
    const [failed, setFailed] = useState(false);
    const [missing, setMissing] = useState(false);
    const [busy, setBusy] = useState(false);
    const [copied, setCopied] = useState(false);

    const query = challenge ? `?challenge=${encodeURIComponent(challenge)}` : "";
    const load = async () => {
        setFailed(false);
        setMissing(false);
        const answer = await call<State>(`daily${query}`);
        if (answer.ok && answer.data.day) return setState(answer.data);
        if (!answer.ok && answer.error === "missing") return setMissing(true);
        setFailed(true);
    };
    useEffect(() => {
        setState(null);
        setCopied(false);
        void load();
    }, [challenge]);

    const send = async (method: "POST" | "PUT", body: object) => {
        if (busy) return;
        setBusy(true);
        setFailed(false);
        const answer = await call<State>("daily", method, {
            ...body,
            ...(challenge ? { challenge } : {})
        });
        setBusy(false);
        if (!answer.ok || !answer.data.day) return setFailed(true);
        const over = answer.data.attempt?.over && !state?.attempt?.over;
        setState(answer.data);
        if (over) onFinished();
    };

    const attempt = state?.attempt ?? null;
    const title = t(challenge ? "daily.challengeTitle" : "daily.title");
    const share = () =>
        attempt &&
        void copyText(
            rules.shareText(
                t("games.five-keys.name"),
                attempt,
                challenge ? null : attempt.key,
                attempt.solved
            )
        ).then(() => setCopied(true));

    return (
        <Card>
            <CardBody className="flex min-w-0 flex-col items-center gap-3">
                <div className="flex w-full min-w-0 flex-wrap items-center justify-between gap-2">
                    <h2 className="text-lg font-semibold">{title}</h2>
                    {state && (
                        <p className="flex items-center gap-1 text-sm font-medium">
                            <Flame className="h-4 w-4 text-warning" aria-hidden />
                            {t("daily.streak", { count: state.streak })}
                        </p>
                    )}
                </div>
                {challenge && (
                    <Button asChild variant="ghost" size="sm" className="self-start">
                        <Link href={`/games/${gameId}`}>{t("daily.back")}</Link>
                    </Button>
                )}
                {missing && <p className="text-sm text-muted-foreground">{t("daily.missing")}</p>}
                {failed && (
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                        <p role="alert">{t("daily.failed")}</p>
                        <Button size="sm" variant="outline" onClick={() => void load()}>
                            {t("progress.retry")}
                        </Button>
                    </div>
                )}
                {!state && !failed && !missing && (
                    <Skeleton aria-busy="true" className="h-24 w-full" />
                )}
                {state && !attempt && (
                    <div className="flex min-w-0 flex-col items-center gap-3 text-center">
                        <p className="text-sm text-muted-foreground">
                            {t(challenge ? "daily.challengeIntro" : "daily.intro")}
                        </p>
                        {!challenge && (
                            <SegmentedControl
                                value={lang}
                                onValueChange={setLang}
                                aria-label={t("daily.language")}
                                options={[
                                    { value: "en", label: t("daily.en") },
                                    { value: "es", label: t("daily.es") }
                                ]}
                            />
                        )}
                        <Button
                            size="lg"
                            data-cursor
                            disabled={busy}
                            onClick={() =>
                                void send("POST", { lang: state.challenge?.lang ?? lang })
                            }
                        >
                            {t("daily.play")}
                        </Button>
                    </div>
                )}
                {attempt && (
                    <>
                        {attempt.over && (
                            <p className="text-center font-medium" role="status">
                                {attempt.solved
                                    ? t("daily.solved", {
                                          count: attempt.guesses.length,
                                          time: clock(attempt.durationMs)
                                      })
                                    : t("party.word.lost", {
                                          word: (attempt.answer ?? "").toUpperCase()
                                      })}
                            </p>
                        )}
                        <WordPlay
                            lang={attempt.lang}
                            board={{ scores: attempt.scores, guesses: attempt.guesses }}
                            playing={!attempt.over && !busy}
                            onGuess={(guess) => void send("PUT", { guess })}
                            keys={!attempt.over}
                        />
                    </>
                )}
                {attempt?.over && (
                    <div className="flex min-w-0 flex-wrap items-start justify-center gap-2">
                        <Button variant="outline" onClick={share}>
                            {copied ? (
                                <Check className="h-4 w-4" aria-hidden />
                            ) : (
                                <Copy className="h-4 w-4" aria-hidden />
                            )}
                            {t(copied ? "party.word.copied" : "party.word.share")}
                        </Button>
                        {state?.canSend && (
                            <ChallengeButton game="word" gameId={gameId} lang={attempt.lang} />
                        )}
                    </div>
                )}
                {state?.results && (
                    <div className="flex w-full min-w-0 flex-col gap-1">
                        <h3 className="font-medium">{t("daily.results")}</h3>
                        <ol className="flex min-w-0 flex-col gap-1">
                            {state.results.map((row) => (
                                <li key={row.userId} className="flex min-w-0 gap-3 text-sm">
                                    <span className="min-w-0 flex-1 truncate" title={row.name}>
                                        {row.you ? `${row.name} (${t("progress.you")})` : row.name}
                                    </span>
                                    <span className="shrink-0">
                                        {row.solved
                                            ? t("rankings.guesses", { count: row.guesses })
                                            : t("daily.unsolved")}
                                    </span>
                                    <span className="shrink-0 text-muted-foreground">
                                        {clock(row.durationMs)}
                                    </span>
                                </li>
                            ))}
                        </ol>
                        {state.results.every((row) => row.you) && (
                            <p className="text-sm text-muted-foreground">{t("daily.waiting")}</p>
                        )}
                    </div>
                )}
                <p className="text-center text-xs text-muted-foreground">{t("daily.practice")}</p>
            </CardBody>
        </Card>
    );
}
