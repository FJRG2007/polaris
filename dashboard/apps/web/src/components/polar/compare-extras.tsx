"use client";

/**
 * The parts of a comparison around the answers: what each one took, the
 * follow-up sent to every column, the person's own tally of picks, and the
 * models' specs side by side.
 */

import { useDisplayFormat } from "@/components/display-format";
import { z } from "zod";
import { ArrowUp } from "lucide-react";
import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "@/components/i18n/i18n-provider";
import { contextLabel, isFree, modelFacts, priceLabel } from "@/lib/polar/model-facts";
import type { ModelSelectorProvider } from "@/components/polar/elements/model-selector";
import {
    Button,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    Textarea
} from "@polaris/ui";

const usageSchema = z.object({
    usage: z.object({
        inputTokens: z.number(),
        outputTokens: z.number(),
        costUsd: z.number().nullable()
    })
});

/** The tokens and cost a saved answer carries, or null. */
export function answerFigures(metadata: unknown) {
    const parsed = usageSchema.safeParse(metadata);
    return parsed.success ? parsed.data.usage : null;
}

/** Time, tokens and cost of one column's last answer; only what was measured is shown. */
export function ColumnFigures({
    milliseconds,
    metadata,
    hideCost
}: {
    milliseconds: number | null;
    metadata: unknown;
    /** A blind comparison: a price would name the model. */
    hideCost: boolean;
}) {
    const display = useDisplayFormat();
    const t = useTranslations("polar");
    const figures = answerFigures(metadata);
    const parts = [
        milliseconds === null
            ? null
            : t("compareMore.seconds", {
                  seconds: (milliseconds / 1000).toLocaleString(display.numberLocale, {
                      maximumFractionDigits: 1
                  })
              }),
        figures
            ? t("compareMore.tokens", { count: display.number(figures.outputTokens) })
            : null,
        !hideCost && figures && figures.costUsd !== null
            ? new Intl.NumberFormat(display.numberLocale, {
                  style: "currency",
                  currency: "USD",
                  maximumSignificantDigits: 2
              }).format(figures.costUsd)
            : null
    ].filter(Boolean);
    const line = parts.join(" · ");
    return (
        <span
            className="min-w-0 flex-1 truncate text-xs tabular-nums text-muted-foreground"
            title={line}
        >
            {line}
        </span>
    );
}

export function FollowUp({ busy, onSend }: { busy: boolean; onSend: (text: string) => void }) {
    const t = useTranslations("polar");
    const [text, setText] = useState("");
    const send = () => {
        if (busy || !text.trim()) return;
        onSend(text.trim());
        setText("");
    };
    return (
        <form
            className="flex shrink-0 items-end gap-2 border-t border-border px-3 py-2"
            onSubmit={(event) => {
                event.preventDefault();
                send();
            }}
        >
            <Textarea
                rows={1}
                value={text}
                maxLength={20_000}
                aria-label={t("compareMore.followUp")}
                placeholder={t("compareMore.followUp")}
                className="max-h-32 min-h-9 min-w-0 flex-1 resize-none"
                onChange={(event) => setText(event.target.value)}
                onKeyDown={(event) => {
                    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing)
                        return;
                    event.preventDefault();
                    send();
                }}
            />
            <Button
                type="submit"
                size="sm"
                disabled={busy || !text.trim()}
                aria-label={t("compareMore.send")}
                title={busy ? t("compareMore.wait") : t("compareMore.send")}
            >
                <ArrowUp className="size-4" aria-hidden />
            </Button>
        </form>
    );
}

const statsSchema = z.object({
    models: z.array(z.object({ model: z.string(), wins: z.number(), shown: z.number() }))
});

/** The models this person has picked most, shown where a comparison is set up. */
export function VoteTally({
    providers
}: {
    providers: readonly ModelSelectorProvider[];
}) {
    const t = useTranslations("polar");
    const [rows, setRows] = useState<z.infer<typeof statsSchema>["models"]>([]);
    useEffect(() => {
        let live = true;
        fetch("/api/polar/compare-votes")
            .then(async (response) => (response.ok ? response.json() : null))
            .then((body) => {
                const parsed = statsSchema.safeParse(body);
                if (live && parsed.success) setRows(parsed.data.models);
            })
            .catch(() => undefined);
        return () => {
            live = false;
        };
    }, []);
    if (rows.length === 0) return null;
    const nameOf = (key: string) => {
        for (const entry of providers)
            for (const model of entry.models)
                if (`${model.provider}/${model.model}` === key) return model.name;
        return key.slice(key.indexOf("/") + 1);
    };
    return (
        <section className="flex min-w-0 flex-col gap-1">
            <h3 className="text-xs font-medium text-muted-foreground">{t("compareMore.picks")}</h3>
            <ul className="flex min-w-0 flex-col">
                {rows.slice(0, 3).map((row) => (
                    <li key={row.model} className="flex min-w-0 gap-2 text-xs">
                        <span className="min-w-0 flex-1 truncate" title={nameOf(row.model)}>
                            {nameOf(row.model)}
                        </span>
                        <span className="shrink-0 tabular-nums text-muted-foreground">
                            {t("compareMore.won", { wins: row.wins, shown: row.shown })}
                        </span>
                    </li>
                ))}
            </ul>
        </section>
    );
}

/** The compared models' facts, one column each. A fact nobody published is a dash. */
export function CompareSpecs({
    models,
    providers,
    open,
    onOpenChange
}: {
    models: readonly { provider: string; model: string }[];
    providers: readonly ModelSelectorProvider[];
    open: boolean;
    onOpenChange: (open: boolean) => void;
}) {
    const t = useTranslations("polar");
    const locale = useLocale();
    const listed = models.map((choice) => {
        const model = providers
            .find((entry) => entry.provider === choice.provider)
            ?.models.find((entry) => entry.model === choice.model);
        return {
            key: `${choice.provider}/${choice.model}`,
            name: model?.name ?? choice.model,
            facts: model ? modelFacts(model) : undefined
        };
    });
    const yesNo = (value: boolean | undefined, known: boolean) =>
        !known ? "-" : value ? t("compareMore.yes") : t("compareMore.no");
    const rows = [
        {
            label: t("compareMore.context"),
            values: listed.map((one) => contextLabel(one.facts, locale) ?? "-")
        },
        {
            label: t("compareMore.price"),
            values: listed.map((one) =>
                isFree(one.facts)
                    ? t("compareMore.free")
                    : (priceLabel(one.facts, locale) ?? "-")
            )
        },
        {
            label: t("compareMore.reasoning"),
            values: listed.map((one) => yesNo(one.facts?.reasoning, Boolean(one.facts)))
        },
        {
            label: t("compareMore.images"),
            values: listed.map((one) => yesNo(one.facts?.images, Boolean(one.facts)))
        }
    ];
    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="flex max-h-[90dvh] max-w-2xl flex-col gap-4">
                <DialogHeader>
                    <DialogTitle>{t("compareMore.specs")}</DialogTitle>
                    <DialogDescription>{t("compareMore.specsIntro")}</DialogDescription>
                </DialogHeader>
                <div className="min-h-0 overflow-auto overscroll-contain">
                    <table className="w-full text-sm">
                        <thead>
                            <tr>
                                <th />
                                {listed.map((one) => (
                                    <th
                                        key={one.key}
                                        scope="col"
                                        title={one.name}
                                        className="max-w-[10rem] truncate px-2 py-1 text-start font-medium"
                                    >
                                        {one.name}
                                    </th>
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            {rows.map((row) => (
                                <tr key={row.label} className="border-t border-border">
                                    <th
                                        scope="row"
                                        className="py-1 pe-2 text-start font-normal text-muted-foreground"
                                    >
                                        {row.label}
                                    </th>
                                    {row.values.map((value, index) => (
                                        <td key={index} className="px-2 py-1 tabular-nums">
                                            {value}
                                        </td>
                                    ))}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </DialogContent>
        </Dialog>
    );
}
