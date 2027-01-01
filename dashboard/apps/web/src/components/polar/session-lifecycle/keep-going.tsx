"use client";

/** The switch for carrying on by itself once a usage limit lifts. Drawn only
 *  for whoever started the session. */

import * as ui from "@polaris/ui";
import { useEffect, useState } from "react";
import { sendAction } from "@/lib/poll-fetch";
import { useDisplayFormat } from "@/components/display-format";
import { useTranslations } from "@/components/i18n/i18n-provider";

type Answer =
    | { ok: false }
    | { ok: true; on: boolean; compact: boolean | null; waitingUntil: string | null };

export function KeepGoing({ sessionId }: { sessionId: string }) {
    const t = useTranslations("polar");
    const format = useDisplayFormat();
    const [answer, setAnswer] = useState<Answer | null>(null);
    const [failed, setFailed] = useState(false);
    const ask = (change: { on?: boolean; compact?: boolean } = {}) =>
        sendAction<Answer>("/api/agents/sessions/keep-going", { sessionId, ...change });
    useEffect(() => {
        let live = true;
        void ask()
            .then((next) => (live ? setAnswer(next) : undefined))
            .catch(() => (live ? setFailed(true) : undefined));
        return () => {
            live = false;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [sessionId]);
    if (!answer?.ok) return null;
    const change = (patch: { on?: boolean; compact?: boolean }) => {
        const before = answer;
        setFailed(false);
        setAnswer({ ...before, ...patch });
        void ask(patch)
            .then((next) => setAnswer(next.ok ? next : before))
            .catch(() => {
                setAnswer(before);
                setFailed(true);
            });
    };
    return (
        <section className="flex min-w-0 flex-col gap-1 border-b border-border pb-4">
            <label className="flex min-h-6 items-center justify-between gap-3 text-[0.8125rem] font-semibold [@media(pointer:coarse)]:min-h-11">
                <span className="min-w-0">{t("sessionLifecycle.keepGoing.title")}</span>
                <ui.Switch
                    checked={answer.on}
                    onChange={(on) => change({ on })}
                    aria-label={t("sessionLifecycle.keepGoing.title")}
                />
            </label>
            <p className="text-xs text-muted-foreground">
                {t(
                    answer.on
                        ? "sessionLifecycle.keepGoing.on"
                        : "sessionLifecycle.keepGoing.off"
                )}
            </p>
            {answer.waitingUntil ? (
                <p role="status" className="text-xs text-warning-ink">
                    {t("sessionLifecycle.keepGoing.waiting", {
                        time: format.dateTime(answer.waitingUntil)
                    })}
                </p>
            ) : null}
            {answer.compact === null ? null : (
                <>
                    <label className="flex min-h-6 items-center justify-between gap-3 text-[0.8125rem] font-semibold [@media(pointer:coarse)]:min-h-11">
                        <span className="min-w-0">{t("sessionLifecycle.idleCompact.title")}</span>
                        <ui.Switch
                            checked={answer.compact}
                            onChange={(compact) => change({ compact })}
                            aria-label={t("sessionLifecycle.idleCompact.title")}
                        />
                    </label>
                    <p className="text-xs text-muted-foreground">
                        {t("sessionLifecycle.idleCompact.intro")}
                    </p>
                </>
            )}
            {failed ? (
                <p role="alert" className="text-xs text-danger-ink">
                    {t("sessionLifecycle.errors.failed")}
                </p>
            ) : null}
        </section>
    );
}
