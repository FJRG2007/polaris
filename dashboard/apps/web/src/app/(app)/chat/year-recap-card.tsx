"use client";

/**
 * The card of a shared recap: who shared it, the picture they sent, and the way
 * into the reader's own year. The picture is the message's attachment, handed in
 * as drawn, so a sealed one opens the way every sealed file does.
 */

import Link from "next/link";
import { Button } from "@polaris/ui";
import { Sparkles } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";

export function YearRecapCard({
    year,
    sharer,
    mine,
    children
}: {
    year: number;
    /** Null on a copy passed on: whoever forwarded it did not make the recap. */
    sharer: string | null;
    mine: boolean;
    children?: ReactNode;
}) {
    const t = useTranslations("chat");
    const openable = useOpenable(year);
    return (
        <div className="mt-1 flex w-full min-w-0 max-w-md flex-col gap-2 rounded-md border border-border bg-card p-3">
            <p className="flex min-w-0 items-start gap-2 text-sm font-medium">
                <Sparkles className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
                <span className="min-w-0 break-words">
                    {sharer === null
                        ? t("yearRecapCard.forwarded", { year })
                        : mine
                          ? t("yearRecapCard.youShared", { year })
                          : t("yearRecapCard.shared", { name: sharer, year })}
                </span>
            </p>
            {children}
            {openable === false ? (
                <p className="text-xs text-muted-foreground">
                    {t("yearRecapCard.unavailable", { year })}
                </p>
            ) : (
                // Holds the button's height while the answer is on its way.
                <div className="flex min-h-8 flex-wrap items-center">
                    {openable ? (
                        <Button size="sm" asChild>
                            <Link href={`/year?year=${year}`} prefetch={false}>
                                {t("yearRecapCard.see", { year })}
                            </Link>
                        </Button>
                    ) : null}
                </div>
            )}
        </div>
    );
}

/** One question per year for the whole page, however many cards ask it. */
const answers = new Map<number, Promise<boolean>>();

/** Whether this reader has a recap of that year to open; undefined until known. */
function useOpenable(year: number): boolean | undefined {
    const [openable, setOpenable] = useState<boolean>();
    useEffect(() => {
        let live = true;
        let answer = answers.get(year);
        if (!answer) {
            answer = import("@/app/(app)/year/actions").then((actions) =>
                actions.recapOpenableAction(year)
            );
            answers.set(year, answer);
        }
        answer
            .then((found) => live && setOpenable(found))
            .catch(() => {
                // Asked again by the next card; the page itself says what it can.
                answers.delete(year);
                if (live) setOpenable(true);
            });
        return () => {
            live = false;
        };
    }, [year]);
    return openable;
}
