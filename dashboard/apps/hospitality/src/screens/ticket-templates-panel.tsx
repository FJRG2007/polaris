"use client";

/**
 * Settings > Printers: the ticket templates - the customer's receipt, a
 * station's order, the VOID paper and the X / Z report - edited beside a
 * live preview of the paper, the way the side panel of a game server is
 * edited beside its preview: the editor on one side, the preview kept in view
 * on the other (stacked on a phone), redrawn on every keystroke by the same
 * functions that print. Save sends the kind being edited.
 */

import { Save } from "lucide-react";
import { HINT, TOUCH, TOUCH_ROW } from "./touch";
import { ListSkeleton } from "./skeleton-shapes";
import type { CashSettings } from "../lib/cash-settings";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ticketLabels, ticketWords } from "../model/ticket-words";
import { unwrap, useHospitalityLocale, useHospitalityT } from "./i18n";
import { samplePrint, type SampleWords } from "../model/ticket-samples";
import { Button, Select, Switch, cn, useToast } from "@polaris/ui";
import { readCashSettingsAction, saveTemplateAction } from "../actions/cash-settings";
import { blockLines, columnsOf, styleOf, type PrintDocument } from "@polaris/core/receipt-print";
import { DEFAULT_TEMPLATE, TEMPLATE_KINDS, TEMPLATE_LINE_MAX, TEMPLATE_LINES_MAX, TEMPLATE_SWITCHES, type TemplateKind, type TicketTemplate } from "../model/ticket-templates";

const PAPERS = ["80", "58"] as const;

export function TicketTemplatesPanel({ venueId }: { venueId: string }) {
    const t = useHospitalityT();
    const toast = useToast();
    const [state, setState] = useState<CashSettings | null>(null);
    const [kind, setKind] = useState<TemplateKind>("receipt");
    const [draft, setDraft] = useState<TicketTemplate>(DEFAULT_TEMPLATE);
    const [pending, setPending] = useState(false);
    const load = useCallback(() => {
        unwrap(() => readCashSettingsAction({ venueId }), t("errors.loadFailed"))
            .then((answer) => {
                setState(answer);
                setDraft(answer.templates.receipt);
            })
            .catch((caught: Error) => toast.show({ title: t("errors.loadFailed"), body: caught.message }));
    }, [venueId, t, toast]);
    useEffect(load, [load]);

    if (!state) return <ListSkeleton count={3} />;
    const saved = state.templates[kind];
    const dirty = JSON.stringify(saved) !== JSON.stringify(normalized(draft));
    const choose = (next: TemplateKind) => {
        setKind(next);
        setDraft(state.templates[next]);
    };
    const save = () => {
        if (!dirty || pending) return;
        const template = normalized(draft);
        setPending(true);
        unwrap(() => saveTemplateAction({ venueId, kind, template }), t("errors.saveFailed"))
            .then(() => {
                setState({ ...state, templates: { ...state.templates, [kind]: template } });
                toast.show({ title: t("templates.saved") });
            })
            .catch((caught: Error) => toast.show({ title: t("errors.saveFailed"), body: caught.message }))
            .finally(() => setPending(false));
    };
    const lines = (field: "header" | "footer") => (
        <label className="flex min-w-0 flex-col gap-1 text-sm">
            <span className="font-medium">{t(`templates.${field}`)}</span>
            <textarea
                className="min-h-20 w-full min-w-0 rounded-md border border-border bg-background px-3 py-2 text-sm"
                value={draft[field].join("\n")}
                maxLength={(TEMPLATE_LINE_MAX + 1) * TEMPLATE_LINES_MAX}
                onChange={(e) => setDraft({ ...draft, [field]: e.target.value.split("\n").slice(0, TEMPLATE_LINES_MAX).map((l) => l.slice(0, TEMPLATE_LINE_MAX)) })}
            />
            <span className={HINT}>{t("templates.linesHint", { lines: TEMPLATE_LINES_MAX, chars: TEMPLATE_LINE_MAX })}</span>
        </label>
    );
    return (
        <fieldset className="flex min-w-0 flex-col gap-3 border-t border-border pt-4">
            <legend className="mb-1 text-sm font-semibold">{t("templates.title")}</legend>
            <p className={HINT}>{t("templates.hint")}</p>
            <div role="tablist" aria-label={t("templates.title")} className="flex min-w-0 flex-wrap gap-2">
                {TEMPLATE_KINDS.map((k) => (
                    <Button key={k} type="button" role="tab" aria-selected={kind === k} className={TOUCH} variant={kind === k ? "primary" : "outline"} onClick={() => choose(k)}>
                        {t(`templates.kinds.${k}`)}
                    </Button>
                ))}
            </div>
            <div className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
                <div className="flex min-w-0 flex-col gap-3">
                    {lines("header")}
                    {lines("footer")}
                    <label className={cn("flex min-w-0 items-center gap-2 text-sm", TOUCH_ROW)}>
                        <Switch checked={draft.bigName} onChange={(on) => setDraft({ ...draft, bigName: on })} aria-label={t("templates.bigName")} />
                        <span>{t("templates.bigName")}</span>
                    </label>
                    {TEMPLATE_SWITCHES[kind].map((key) => (
                        <label key={key} className={cn("flex min-w-0 items-start gap-2 text-sm", TOUCH_ROW)}>
                            <Switch checked={draft[key]} onChange={(on) => setDraft({ ...draft, [key]: on })} aria-label={t(`templates.switches.${key}`)} />
                            <span className="flex min-w-0 flex-col">
                                <span>{t(`templates.switches.${key}`)}</span>
                                {key === "taxes" ? <span className={HINT}>{t("templates.taxesHint")}</span> : null}
                            </span>
                        </label>
                    ))}
                    <label className="flex min-w-0 flex-col gap-1 text-sm">
                        <span>{t("templates.copies")}</span>
                        <Select value={String(draft.copies)} onValueChange={(v) => setDraft({ ...draft, copies: Number(v) })} options={[1, 2, 3].map((n) => ({ value: String(n), label: String(n) }))} />
                    </label>
                    <div className="flex min-w-0 flex-wrap gap-2">
                        <Button type="button" className={TOUCH} disabled={!dirty || pending} aria-disabled={!dirty || pending} onClick={save}>
                            <Save aria-hidden /> {t("templates.save")}
                        </Button>
                        <Button type="button" className={TOUCH} variant="outline" disabled={JSON.stringify(normalized(draft)) === JSON.stringify(DEFAULT_TEMPLATE)} onClick={() => setDraft(DEFAULT_TEMPLATE)}>
                            {t("templates.reset")}
                        </Button>
                    </div>
                </div>
                <div className="flex min-w-0 flex-col gap-2 lg:sticky lg:top-4 lg:self-start">
                    <TicketPreview kind={kind} template={normalized(draft)} venue={state.venue} />
                </div>
            </div>
        </fieldset>
    );
}

/** What Save sends and the preview draws: empty lines dropped, as the server keeps them. */
function normalized(template: TicketTemplate): TicketTemplate {
    return { ...template, header: template.header.map((l) => l.trim()).filter(Boolean), footer: template.footer.map((l) => l.trim()).filter(Boolean) };
}

/**
 * The preview's font size: 11px where the column has room, smaller where a whole
 * line of `columns` monospace characters (about 0.6em each) would not fit.
 */
export function paperFont(columns: number): string {
    return `min(11px, calc(100cqw / ${(columns * 0.6).toFixed(1)}))`;
}

function TicketPreview(props: { kind: TemplateKind; template: TicketTemplate; venue: CashSettings["venue"] }) {
    const t = useHospitalityT();
    const locale = useHospitalityLocale();
    const [paper, setPaper] = useState<(typeof PAPERS)[number]>("80");
    const document = useMemo<PrintDocument | null>(() => {
        const words: SampleWords = {
            ticket: ticketWords(t),
            voids: { title: t("voids.ticketTitle"), reason: t("voids.reason"), by: t("voids.by") },
            say: (key, values) => t(key as never, values),
            items: { drink: t("templates.sample.drink"), dish: t("templates.sample.dish"), side: t("templates.sample.side") },
            table: t("templates.sample.table"),
            waiter: t("templates.sample.waiter"),
            station: t("stations.kitchen")
        };
        try {
            return samplePrint(props.kind, props.template, props.venue, words, ticketLabels(t), locale, new Date(), t("print.order.waiter"));
        } catch {
            return null;
        }
    }, [props.kind, props.template, props.venue, t, locale]);
    const profile = { paper, codepage: "cp858" as const };
    const columns = columnsOf(profile);
    return (
        <>
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-medium">{t("templates.preview")}</p>
                <div className="w-36">
                    <Select value={paper} onValueChange={(v) => setPaper(v as (typeof PAPERS)[number])} options={PAPERS.map((p) => ({ value: p, label: t("print.printers.paperMm", { mm: p }) }))} />
                </div>
            </div>
            {/* The paper is white in either theme, as it comes out of the printer; its ink stays black for contrast. */}
            {/* The roll is drawn at the width of its column: the font shrinks until a full
                line of the paper fits, so a 58 or 80 mm ticket never asks for a sideways scroll. */}
            <div role="img" aria-label={t("templates.previewOf", { kind: t(`templates.kinds.${props.kind}`) })} className="max-h-[70dvh] min-w-0 overflow-y-auto overflow-x-hidden rounded-md border border-border bg-white p-3 text-black shadow-sm">
                <div className="min-w-0" style={{ containerType: "inline-size" }}>
                {document ? (
                    <pre className="m-0 font-mono leading-snug" style={{ width: `${columns}ch`, fontSize: paperFont(columns) }}>
                        {document.blocks.map((block, index) => {
                            if (block.type === "text" || block.type === "row" || block.type === "rule") {
                                const style = styleOf(block);
                                return (
                                    <span key={index} className={cn("block whitespace-pre", style.bold && "font-bold", style.size && style.size !== "normal" && "text-[1.36em]")}>
                                        {blockLines(block, columns, profile.codepage).join("\n")}
                                    </span>
                                );
                            }
                            if (block.type === "qr") return <span key={index} className="my-1 block text-center">[QR]</span>;
                            if (block.type === "feed") return <span key={index} className="block whitespace-pre">{"\n".repeat(Math.max(0, block.lines - 1))}</span>;
                            if (block.type === "cut") return <span key={index} className="my-1 block border-t border-dashed border-black/60" aria-hidden />;
                            return null;
                        })}
                    </pre>
                ) : (
                    <p className="text-sm">{t("templates.previewFailed")}</p>
                )}
                </div>
            </div>
        </>
    );
}
