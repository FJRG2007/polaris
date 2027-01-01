"use client";

/**
 * What is left of the company limits, where a model is picked and under an
 * answer a limit refused, with the button that asks for more. Draws nothing
 * when no limit holds the person.
 */

import { useDisplayFormat } from "@/components/display-format";
import { z } from "zod";
import { Button, cn } from "@polaris/ui";
import { useEffect, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";

const limitsSchema = z.object({
    limits: z.array(
        z.object({
            id: z.string(),
            provider: z.string(),
            model: z.string(),
            metric: z.enum(["usd", "tokens"]),
            period: z.enum(["day", "week", "month"]),
            amount: z.number(),
            used: z.number(),
            unpriced: z.number()
        })
    )
});
export type LimitLine = z.infer<typeof limitsSchema>["limits"][number];

export function LimitsLeft({ className, initial }: { className?: string; initial?: LimitLine[] }) {
    const [limits, setLimits] = useState<LimitLine[]>(initial ?? []);
    useEffect(() => {
        if (initial) return;
        const stop = new AbortController();
        fetch("/api/polar/limits", { signal: stop.signal })
            .then((response) => (response.ok ? response.json() : null))
            .then((body) => {
                const parsed = limitsSchema.safeParse(body);
                if (parsed.success) setLimits(parsed.data.limits);
            })
            .catch(() => undefined);
        return () => stop.abort();
    }, [initial]);
    if (limits.length === 0) return null;
    return (
        <ul className={cn("flex flex-col gap-1.5 border-t border-border px-2 py-2 text-xs", className)}>
            {limits.map((limit) => (
                <Line key={limit.id} limit={limit} />
            ))}
        </ul>
    );
}

function Line({ limit }: { limit: LimitLine }) {
    const display = useDisplayFormat();
    const t = useTranslations("polar");
    const number = new Intl.NumberFormat(display.numberLocale);
    const [asked, setAsked] = useState<"no" | "sending" | "yes" | "failed">("no");
    const left = Math.max(0, limit.amount - limit.used);
    const amount =
        limit.metric === "usd"
            ? new Intl.NumberFormat(display.numberLocale, { style: "currency", currency: "USD" }).format(left)
            : t("company.tokens", { count: number.format(Math.round(left)) });
    const what = limit.model || limit.provider || t("company.allModels");
    const ask = async () => {
        setAsked("sending");
        const response = await fetch("/api/polar/limits", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ limitId: limit.id })
        }).catch(() => null);
        setAsked(response?.ok ? "yes" : "failed");
    };
    return (
        <li className="flex flex-col gap-1">
            <span className={cn("min-w-0 break-words", left === 0 && "text-danger-ink")}>
                {t(left === 0 ? `company.reached.${limit.period}` : `company.left.${limit.period}`, { amount, what })}
            </span>
            {limit.metric === "usd" && limit.unpriced > 0 ? (
                <span className="text-muted-foreground">
                    {t("company.unpriced", { count: number.format(limit.unpriced) })}
                </span>
            ) : null}
            {left === 0 ? (
                asked === "yes" ? (
                    <span className="text-muted-foreground">{t("company.asked")}</span>
                ) : (
                    <Button
                        variant="outline"
                        size="sm"
                        className="self-start"
                        disabled={asked === "sending"}
                        onClick={() => void ask()}
                    >
                        {asked === "failed" ? t("company.askAgain") : t("company.askMore")}
                    </Button>
                )
            ) : null}
        </li>
    );
}
