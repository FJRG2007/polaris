"use client";

/**
 * Choosing what is on the Overview, by where a card comes from.
 *
 * The first level lists the sources: Polaris for the cards of no app, then one
 * row per app that has cards, with how many of them are on the grid. Opening one
 * shows its cards to add, remove, size and set up. A search reaches every card
 * from the first level. The order is one list across all sources, so it is
 * arranged on a screen of its own.
 *
 * Every change applies to the grid behind the panel as it is made, so the effect
 * of a choice is visible while the choice is being made rather than after
 * closing a modal.
 */

import { POLARIS_APPS } from "@/lib/apps";
import { AppWidgetSetup } from "./app-widget-setup";
import { searchItems } from "@polaris/core/search-text";
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavLabel } from "@/components/i18n/use-nav-label";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { AppWidgetKind } from "@/lib/overview/app-widgets";
import { ArrangeList, CardRow, KindRow, type CustomizeRow } from "./customize-rows";
import { ArrowDownUp, ChevronLeft, ChevronRight, LayoutGrid, RotateCcw } from "lucide-react";
import {
    MAX_APP_WIDGETS,
    type AppWidgetPreference,
    type OverviewCardKey,
    type OverviewWidgetSize
} from "@polaris/core";
import {
    AppLogo,
    Button,
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    SearchField,
    Switch
} from "@polaris/ui";

export type { CustomizeRow };

/** The source of the cards that belong to no app. */
const POLARIS = "";

/** One row of the first level. */
interface Source {
    id: string;
    name: string;
    rows: CustomizeRow[];
    kinds: AppWidgetKind[];
}

type View = { at: "sources" } | { at: "source"; id: string } | { at: "arrange" };

/** Cards on the grid out of cards on offer. An app's kind counts once however
 *  many of it were added. */
function counts(source: Source): { added: number; total: number } {
    const own = source.rows.filter((row) => !row.instance);
    const used = source.kinds.filter((kind) =>
        source.rows.some(
            (row) =>
                !row.hidden &&
                row.instance?.kind.app === kind.app &&
                row.instance.kind.kind === kind.kind
        )
    );
    return {
        added: own.filter((row) => !row.hidden).length + used.length,
        total: own.length + source.kinds.length
    };
}

export function CustomizeDialog({
    open,
    onOpenChange,
    layout,
    kinds,
    apps,
    full,
    greeting,
    onMoveOnto,
    onToggle,
    onResize,
    onAdd,
    onRetarget,
    onRemove,
    onGreetingChange,
    onReset
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    /** Every card, on the grid or off it, in the grid's order. */
    layout: readonly CustomizeRow[];
    /** The kinds of card the installed apps offer. */
    kinds: readonly AppWidgetKind[];
    /** The apps this account can open. A card of any other is listed as Polaris's. */
    apps: readonly { id: string; label: string }[];
    /** No more app cards fit. */
    full: boolean;
    greeting: boolean;
    /** Put one card where another one is. */
    onMoveOnto: (key: OverviewCardKey, target: OverviewCardKey) => void;
    onToggle: (key: OverviewCardKey, visible: boolean) => void;
    onResize: (key: OverviewCardKey, size: OverviewWidgetSize) => void;
    onAdd: (kind: AppWidgetKind, targets: string[]) => void;
    onRetarget: (id: string, targets: string[]) => void;
    onRemove: (id: string) => void;
    onGreetingChange: (greeting: boolean) => void;
    onReset: () => void;
}) {
    const t = useTranslations("home");
    const navLabel = useNavLabel();
    const [view, setView] = useState<View>({ at: "sources" });
    const [query, setQuery] = useState("");
    const [setup, setSetup] = useState<{ kind: AppWidgetKind; card?: AppWidgetPreference } | null>(
        null
    );
    const back = useRef<HTMLButtonElement | null>(null);

    useEffect(() => {
        if (open) return;
        setView({ at: "sources" });
        setQuery("");
        setSetup(null);
    }, [open]);

    // The row that was pressed is gone with its list: keep the keyboard inside.
    useEffect(() => {
        if (view.at !== "sources") back.current?.focus();
    }, [view]);

    const sources = useMemo((): Source[] => {
        const found = new Map<string, Source>();
        const source = (id: string): Source => {
            let held = found.get(id);
            if (!held) {
                const label =
                    apps.find((app) => app.id === id)?.label ??
                    POLARIS_APPS.find((app) => app.id === id)?.label ??
                    id;
                held = {
                    id,
                    name: id === POLARIS ? "Polaris" : navLabel(label),
                    rows: [],
                    kinds: []
                };
                found.set(id, held);
            }
            return held;
        };
        for (const row of layout) {
            const owner = row.instance
                ? row.instance.kind.app
                : apps.find((app) => app.id === row.appId)?.id;
            source(owner ?? POLARIS).rows.push(row);
        }
        for (const kind of kinds) source(kind.app).kinds.push(kind);
        return [...found.values()].sort((a, b) =>
            a.id === POLARIS ? -1 : b.id === POLARIS ? 1 : a.name.localeCompare(b.name)
        );
    }, [layout, kinds, apps, navLabel]);

    const current = view.at === "source" ? sources.find((source) => source.id === view.id) : null;

    // By a card's name, what it is for, or the app it comes from.
    const found = query.trim()
        ? sources.flatMap((source) => {
              const rows = searchItems(source.rows, query, [
                  { text: (row) => row.label },
                  { text: (row) => [row.description, source.name] }
              ]);
              const offered = searchItems(source.kinds, query, [
                  { text: (kind) => kind.label },
                  { text: (kind) => [kind.hint, source.name] }
              ]);
              return rows.length || offered.length ? [{ ...source, rows, kinds: offered }] : [];
          })
        : null;

    /** One source's cards, then the kinds more can be added of. */
    const cardsOf = (source: Source) => (
        <>
            {source.rows.length > 0 ? (
                <ul>
                    {source.rows.map((row) => (
                        <CardRow
                            key={row.key}
                            row={row}
                            onToggle={onToggle}
                            onResize={onResize}
                            onConfigure={(card, kind) => setSetup({ card, kind })}
                            onRemove={onRemove}
                        />
                    ))}
                </ul>
            ) : null}
            {source.kinds.length > 0 ? (
                <section className="border-t border-border pt-2">
                    <h4 className="text-xs font-medium text-muted-foreground">
                        {t("customize.addAnother")}
                    </h4>
                    <ul>
                        {source.kinds.map((kind) => (
                            <KindRow
                                key={kind.kind}
                                kind={kind}
                                full={full}
                                onAdd={(picked) => setSetup({ kind: picked })}
                            />
                        ))}
                    </ul>
                    {full ? (
                        <p className="text-xs text-muted-foreground">
                            {t("appCards.full", { count: MAX_APP_WIDGETS })}
                        </p>
                    ) : null}
                </section>
            ) : null}
        </>
    );

    const title =
        view.at === "arrange"
            ? t("customize.arrange")
            : current
              ? current.name
              : t("customize.title");

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="max-w-lg" aria-describedby={undefined}>
                <DialogHeader>
                    <div className="flex min-w-0 items-center gap-2 pe-8">
                        {view.at !== "sources" ? (
                            <button
                                ref={back}
                                type="button"
                                onClick={() => setView({ at: "sources" })}
                                title={t("customize.back")}
                                aria-label={t("customize.back")}
                                className="-ms-1.5 grid size-8 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                            >
                                <ChevronLeft className="size-4 rtl:rotate-180" aria-hidden="true" />
                            </button>
                        ) : null}
                        <DialogTitle className="min-w-0 truncate" title={title}>
                            {title}
                        </DialogTitle>
                    </div>
                </DialogHeader>

                {view.at === "sources" ? (
                    <SearchField
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                        placeholder={t("customize.search")}
                        aria-label={t("customize.search")}
                        wrapperClassName="mb-2"
                    />
                ) : null}

                <div className="-mx-1 max-h-[min(55vh,26rem)] overflow-y-auto overscroll-contain px-1">
                    {view.at === "arrange" ? (
                        <ArrangeList
                            rows={layout.filter((row) => !row.hidden)}
                            onMoveOnto={onMoveOnto}
                        />
                    ) : current ? (
                        cardsOf(current)
                    ) : found ? (
                        found.length === 0 ? (
                            <p className="py-6 text-center text-sm text-muted-foreground">
                                {t("customize.noMatch")}
                            </p>
                        ) : (
                            found.map((source) => (
                                <section key={source.id} className="pt-2">
                                    <h3
                                        className="truncate text-sm font-semibold"
                                        title={source.name}
                                    >
                                        {source.name}
                                    </h3>
                                    {cardsOf(source)}
                                </section>
                            ))
                        )
                    ) : (
                        <ul>
                            {sources.map((source) => (
                                <li
                                    key={source.id}
                                    className="border-b border-border/60 last:border-b-0"
                                >
                                    <button
                                        type="button"
                                        data-source={source.id || "polaris"}
                                        onClick={() => setView({ at: "source", id: source.id })}
                                        className="flex w-full min-w-0 items-center gap-3 rounded-md px-1 py-3 text-start transition-colors hover:bg-muted"
                                    >
                                        <AppLogo
                                            appId={source.id}
                                            size={20}
                                            className="shrink-0"
                                            fallback={
                                                <LayoutGrid
                                                    className="size-5 shrink-0 text-muted-foreground"
                                                    aria-hidden="true"
                                                />
                                            }
                                        />
                                        <span
                                            className="min-w-0 flex-1 truncate text-sm font-medium"
                                            title={source.name}
                                        >
                                            {source.name}
                                        </span>
                                        <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                                            {t("customize.added", counts(source))}
                                        </span>
                                        <ChevronRight
                                            className="size-4 shrink-0 text-muted-foreground rtl:rotate-180"
                                            aria-hidden="true"
                                        />
                                    </button>
                                </li>
                            ))}
                        </ul>
                    )}
                </div>

                {view.at === "sources" ? (
                    <>
                        <Button
                            variant="outline"
                            size="sm"
                            className="mt-3"
                            onClick={() => {
                                setQuery("");
                                setView({ at: "arrange" });
                            }}
                        >
                            <ArrowDownUp className="size-4" aria-hidden="true" />
                            {t("customize.arrange")}
                        </Button>
                        <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
                            <label className="flex items-center gap-2 text-sm">
                                <Switch
                                    checked={greeting}
                                    onChange={onGreetingChange}
                                    aria-label={t("customize.greet")}
                                />
                                {t("customize.greet")}
                            </label>
                            <Button variant="ghost" size="sm" onClick={onReset}>
                                <RotateCcw className="size-4" aria-hidden="true" />
                                {t("customize.reset")}
                            </Button>
                        </div>
                    </>
                ) : null}

                <AppWidgetSetup
                    subject={
                        setup
                            ? {
                                  app: setup.kind.app,
                                  kind: setup.kind.kind,
                                  label: setup.kind.label,
                                  targets: setup.card?.targets ?? []
                              }
                            : null
                    }
                    onCancel={() => setSetup(null)}
                    onSave={(targets) => {
                        if (setup?.card) onRetarget(setup.card.id, targets);
                        else if (setup) onAdd(setup.kind, targets);
                        setSetup(null);
                    }}
                />
            </DialogContent>
        </Dialog>
    );
}
