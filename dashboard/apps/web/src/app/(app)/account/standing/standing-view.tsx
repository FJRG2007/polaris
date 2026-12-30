"use client";

/**
 * The standing card and the ladder under it.
 *
 * The ladder is the whole point of the screen. A word on its own - "limited" -
 * says nothing about how far that is from fine and how far from gone; five marks
 * with the one you are on lit says both at a glance, which is why every service
 * that tells people this draws it the same way.
 *
 * Marks after the one in force are drawn in the same muted gray rather than in
 * their own color: they have not happened, and a red dot on the screen of
 * somebody who is fine is a warning about nothing.
 */

import { Check } from "lucide-react";
import { Avatar } from "@/components/avatar";
import { Card, CardBody, cn, settingType } from "@polaris/ui";
import { useDisplayFormat } from "@/components/display-format";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    ACCOUNT_STANDINGS,
    standingIndex,
    type AccountStanding
} from "@polaris/core";

/** Something in force, as the page is handed it - moments as strings, since it
 *  crosses from a server component. */
interface Restriction {
    readonly kind: "timeout" | "ban" | "spam" | "app";
    readonly where: string;
    readonly until: string | null;
    readonly reason?: string;
}

/** The color a step is drawn in when it is the one in force. Three tokens for
 *  five steps: only ever one is lit, so the pairs cannot be confused with each
 *  other, and inventing two more semantic colors for this one screen would put
 *  colors in the design system that mean nothing anywhere else. */
const STEP_COLOURS: Record<AccountStanding, string> = {
    good: "bg-success",
    limited: "bg-warning",
    veryLimited: "bg-warning",
    atRisk: "bg-danger",
    suspended: "bg-danger"
};

const WORD_COLOURS: Record<AccountStanding, string> = {
    good: "text-success",
    limited: "text-warning",
    veryLimited: "text-warning",
    atRisk: "text-danger",
    suspended: "text-danger"
};

export function StandingView({
    person,
    standing,
    upheld,
    since,
    restrictions
}: {
    person: { readonly id: string; readonly name: string };
    standing: AccountStanding;
    upheld: number;
    since: string;
    restrictions: readonly Restriction[];
}) {
    const format = useDisplayFormat();
    const t = useTranslations("account");
    const current = standingIndex(standing);

    return (
        <div className="flex flex-col gap-4">
            <Card>
                <CardBody className="flex flex-col gap-6">
                    <div className="flex items-start gap-4">
                        <Avatar person={person} size={64} status={false} className="mt-0.5 shrink-0" />
                        <div className="flex min-w-0 flex-col gap-1">
                            <h2 className="text-[0.9375rem] font-medium">
                                {t.rich("standing.yourAccount", {
                                    word: (chunks) => (
                                        <span key="word" className={cn("font-semibold", WORD_COLOURS[standing])}>
                                            {chunks}
                                        </span>
                                    ),
                                    standing: t(`standing.words.${standing}` as const)
                                })}
                            </h2>
                            <p className={cn(settingType.body, "text-muted-foreground")}>
                                {t(`standing.notes.${standing}` as const)}
                            </p>
                            {upheld > 0 && (
                                <p className={settingType.hint}>
                                    {t("standing.countedSince", { date: format.date(since) })}
                                </p>
                            )}
                        </div>
                    </div>

                    {/* The rail: a mark per step with the line between them, and
                        the names underneath. A grid rather than a flex row so
                        every name sits under its own mark whatever its length. */}
                    <ol
                        className="grid items-start gap-y-2"
                        style={{ gridTemplateColumns: `repeat(${ACCOUNT_STANDINGS.length}, minmax(0, 1fr))` }}
                    >
                        {ACCOUNT_STANDINGS.map((step, index) => {
                            const lit = index === current;
                            return (
                                <li
                                    key={step}
                                    className="flex flex-col items-center gap-2 text-center"
                                    aria-current={lit ? "step" : undefined}
                                >
                                    {/* A fixed height, and it is what keeps the
                                        rail straight: the mark in force is
                                        twice the size of the rest, so a row that
                                        took its height from its contents drew
                                        the lit column taller than its
                                        neighbors - the line through it sat
                                        lower and the name under it lower still.
                                        Every column is the height of the biggest
                                        mark, and the small ones center in it. */}
                                    <span className="flex h-6 w-full items-center">
                                        {/* Half a line either side, so the rail is
                                            continuous across the row and stops at
                                            both ends. */}
                                        <span
                                            className={cn(
                                                "h-0.5 flex-1 rounded-full",
                                                index === 0 ? "bg-transparent" : "bg-border-strong"
                                            )}
                                        />
                                        <span
                                            className={cn(
                                                "grid shrink-0 place-items-center rounded-full",
                                                lit
                                                    ? cn("size-6 text-white", STEP_COLOURS[step])
                                                    : "size-3 bg-border-strong"
                                            )}
                                        >
                                            {lit && standing === "good" && (
                                                <Check className="size-4" strokeWidth={3} />
                                            )}
                                        </span>
                                        <span
                                            className={cn(
                                                "h-0.5 flex-1 rounded-full",
                                                index === ACCOUNT_STANDINGS.length - 1
                                                    ? "bg-transparent"
                                                    : "bg-border-strong"
                                            )}
                                        />
                                    </span>
                                    <span
                                        className={cn(
                                            "text-[0.6875rem] leading-tight sm:text-xs",
                                            lit ? "font-medium text-foreground" : "text-muted-foreground"
                                        )}
                                    >
                                        {t(`standing.labels.${step}` as const)}
                                    </span>
                                </li>
                            );
                        })}
                    </ol>
                </CardBody>
            </Card>

            <Card>
                <CardBody className="flex flex-col gap-3">
                    <div>
                        <h2 className="text-sm font-medium">{t("standing.inForce.title")}</h2>
                        <p className={settingType.hint}>{t("standing.inForce.description")}</p>
                    </div>
                    {restrictions.length === 0 ? (
                        <p className={cn(settingType.body, "text-muted-foreground")}>
                            {t("standing.inForce.none")}
                        </p>
                    ) : (
                        <ul className="flex flex-col gap-2">
                            {restrictions.map((restriction, index) => (
                                <li
                                    key={`${restriction.kind}-${restriction.where}-${index}`}
                                    className={cn(settingType.body, "flex items-center justify-between gap-3 rounded-md border border-border bg-muted/30 px-3 py-2")}
                                >
                                    <span className="min-w-0 break-words">
                                        {restriction.kind === "spam"
                                            ? t("standing.inForce.spamRestricted", { people: Number(restriction.where) })
                                            : t.rich(restriction.kind === "app" ? "standing.inForce.suspendedApp" : restriction.kind === "ban" ? "standing.inForce.banned" : "standing.inForce.timedOut", {
                                            where: (chunks) => (
                                                <span key="where" className="font-medium">
                                                    {chunks}
                                                </span>
                                            ),
                                            place: restriction.where
                                        })}
                                        {restriction.reason && (
                                            <span className={cn(settingType.hint, "block")}>
                                                {t("standing.inForce.reason", { reason: restriction.reason })}
                                            </span>
                                        )}
                                    </span>
                                    <span className={cn(settingType.hint, "shrink-0")}>
                                        {restriction.until
                                            ? t("standing.inForce.until", { time: format.dateTime(restriction.until) })
                                            : t("standing.inForce.untilLifted")}
                                    </span>
                                </li>
                            ))}
                        </ul>
                    )}
                </CardBody>
            </Card>
        </div>
    );
}
