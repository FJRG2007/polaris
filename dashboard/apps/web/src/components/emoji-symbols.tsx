"use client";

/**
 * Comet's Emoji & Symbols command, as Raycast draws it: a grid of large tiles,
 * eight to a row, a category dropdown at the end of the field, the selected
 * tile's name in the footer, Enter to copy and Ctrl+K (Cmd+K) for the rest.
 * It lives inside the palette, so the desktop launcher's window, which shows
 * the palette, has it too; `host.paste` is what puts a tile into the app in
 * front there.
 *
 * `useEmojiSymbols` holds the state and the keys; the palette draws
 * `EmojiSymbolsGrid` in its list, `EmojiCategorySelect` in the field's trail and
 * `EmojiSymbolsFooter` in its footer while the command is open.
 */

import { stepActive } from "@polaris/ui/search-match";
import { useVirtualizer } from "@tanstack/react-virtual";
import { KEY_GLYPHS, KeyHint, Select, cn } from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { SearchGroup, SearchMessage, SearchSkeleton } from "@polaris/ui/search-palette";
import { Check, ClipboardPaste, Copy, Hash, Smile, Star, StarOff, Type } from "lucide-react";
import * as catalogs from "@/lib/emoji/catalog";
import type { CatalogEntry, EmojiCategory, SkinTone } from "@/lib/emoji/catalog";
import { useCallback, useEffect, useLayoutEffect, useMemo, useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";
import { GRID_COLUMNS, gridEntries, gridRows, gridSections, rowOf, stepGrid, type GridRow, type SectionKey } from "@/lib/emoji/grid";
import { NO_PREFERENCES, readPreferences, toggledFavorite, withRecent, writePreferences, type EmojiPreferences } from "@/lib/emoji/preferences";
import { writeClipboardText } from "@polaris/ui/clipboard";

type Translate = ReturnType<typeof useTranslations>;

export type EmojiAction = "copy" | "paste" | "copyName" | "copyCode" | "favorite" | `tone:${SkinTone}`;

const TONES: readonly SkinTone[] = [0, 1, 2, 3, 4, 5];
const TONE_KEYS = ["default", "light", "mediumLight", "medium", "mediumDark", "dark"] as const;
/** The hand the skin tone rows are drawn with. */
const TONE_SAMPLE = { char: "\u{1F44B}", toned: true } as const;

export interface EmojiSymbolsHost {
    /** Put the search away and paste into the app in front; absent where the surface cannot. */
    readonly paste?: (text: string) => Promise<boolean>;
    /** A short confirmation ("Copied to clipboard"). */
    readonly notify: (title: string) => void;
    readonly locale: string;
}

/** The palette's list: its width before it is measured, its padding, and the grid's gap. */
const LIST_WIDTH = 576;
const LIST_PADDING = 16;
const TILE_GAP = 6;
const MIN_TILE = 32;
const HEADING_ROW = 34;

export function tileId(position: number): string {
    return `emoji-tile-${position}`;
}

export function emojiActionId(position: number): string {
    return `emoji-action-${position}`;
}

function sectionLabel(t: Translate, key: SectionKey): string {
    return t(`search.emoji.sections.${key}`);
}

/** The command's state and keys, for the palette to draw and route to. */
export function useEmojiSymbols(query: string, host: EmojiSymbolsHost) {
    const t = useTranslations("components");
    const [active, setActive] = useState(false);
    const [catalog, setCatalog] = useState<readonly CatalogEntry[] | null>(catalogs.loadedCatalog);
    const [failed, setFailed] = useState(false);
    const [category, setCategory] = useState<EmojiCategory | null>(null);
    const [preferences, setPreferences] = useState<EmojiPreferences>(NO_PREFERENCES);
    const [selected, setSelected] = useState(0);
    const [panel, setPanel] = useState<number | null>(null);

    const load = useCallback(() => {
        setFailed(false);
        catalogs.loadCatalog().then(setCatalog, () => setFailed(true));
    }, []);

    const open = useCallback(() => {
        setActive(true);
        setCategory(null);
        setSelected(0);
        setPanel(null);
        setPreferences(readPreferences());
        load();
    }, [load]);

    const exit = useCallback(() => {
        setActive(false);
        setPanel(null);
    }, []);

    const sections = useMemo(
        () => (catalog ? gridSections(catalog, query, category, preferences) : []),
        [catalog, query, category, preferences]
    );
    const entries = useMemo(() => gridEntries(sections), [sections]);
    const rows = useMemo(() => gridRows(sections), [sections]);

    // A new search or category starts at its first tile.
    useEffect(() => {
        setSelected(0);
        setPanel(null);
    }, [query, category]);

    const current: CatalogEntry | null = entries[Math.min(selected, entries.length - 1)] ?? null;

    const remember = useCallback((next: EmojiPreferences) => {
        setPreferences(next);
        writePreferences(next);
    }, []);

    const actions = useMemo<EmojiAction[]>(() => {
        if (!current) return [];
        const list: EmojiAction[] = ["copy"];
        if (host.paste) list.push("paste");
        list.push("copyName", "copyCode", "favorite");
        if (current.toned) list.push(...TONES.map((tone) => `tone:${tone}` as const));
        return list;
    }, [current, host.paste]);

    const copy = useCallback(
        (text: string, done: string) => {
            void writeClipboardText(text).then(
                () => host.notify(done),
                () => host.notify(t("search.emoji.copyFailed"))
            );
        },
        [host, t]
    );

    const run = useCallback(
        (action: EmojiAction, entry: CatalogEntry | null = current) => {
            setPanel(null);
            if (!entry) return;
            const text = catalogs.withTone(entry, preferences.tone);
            if (action === "copy") {
                remember(withRecent(preferences, entry.char));
                copy(text, t("search.emoji.copied"));
            } else if (action === "paste") {
                remember(withRecent(preferences, entry.char));
                // A host that could not paste leaves it on the clipboard instead.
                void host.paste?.(text).then(
                    (pasted) => {
                        if (!pasted) copy(text, t("search.emoji.copied"));
                    },
                    () => copy(text, t("search.emoji.copied"))
                );
            } else if (action === "copyName") {
                copy(catalogs.entryName(entry, host.locale), t("search.emoji.copied"));
            } else if (action === "copyCode") {
                copy(catalogs.codePoints(text), t("search.emoji.copied"));
            } else if (action === "favorite") {
                const was = preferences.favorites.includes(entry.char);
                remember(toggledFavorite(preferences, entry.char));
                host.notify(was ? t("search.emoji.unfavorited") : t("search.emoji.favorited"));
            } else {
                const tone = Number(action.slice(5)) as SkinTone;
                remember({ ...preferences, tone });
            }
        },
        [copy, current, host, preferences, remember, t]
    );

    /**
     * The keys while the command is open; true when one was taken. Escape is the
     * palette's (it has to come before the dialog's own): `escape` below.
     */
    const onKey = useCallback(
        (event: ReactKeyboardEvent<HTMLInputElement>, mac: boolean): boolean => {
            const actionsKey = event.key.toLowerCase() === "k" && (mac ? event.metaKey : event.ctrlKey) && !event.altKey && !event.shiftKey;
            if (panel !== null) {
                const next = stepActive(event.key, panel, actions.length);
                if (next !== null) setPanel(next);
                else if (event.key === "Enter") {
                    const action = actions[panel];
                    if (action) run(action);
                } else if (actionsKey) setPanel(null);
                else return false;
                event.preventDefault();
                event.stopPropagation();
                return true;
            }
            if (actionsKey) {
                event.preventDefault();
                event.stopPropagation();
                if (actions.length > 0) setPanel(0);
                return true;
            }
            // Left and right belong to the caret while there is text to move it in.
            const caretKey = (event.key === "ArrowLeft" || event.key === "ArrowRight") && event.currentTarget.value.length > 0;
            const next = caretKey ? null : stepGrid(event.key, selected, rows);
            if (next !== null) {
                event.preventDefault();
                setSelected(next);
                return true;
            }
            if (event.key === "Enter") {
                if (event.nativeEvent.isComposing) return true;
                event.preventDefault();
                // Ctrl+Enter (Cmd+Enter) pastes where the surface can, as Raycast's second action.
                run(host.paste && (mac ? event.metaKey : event.ctrlKey) ? "paste" : "copy");
                return true;
            }
            return false;
        },
        [actions, host.paste, panel, rows, run, selected]
    );

    /** Escape: the actions close first, then the search is cleared, then the command is left. */
    const escape = useCallback(
        (clearQuery: () => void) => {
            if (panel !== null) setPanel(null);
            else if (query) clearQuery();
            else exit();
        },
        [exit, panel, query]
    );

    const activeId = panel !== null ? emojiActionId(panel) : current ? tileId(Math.min(selected, entries.length - 1)) : undefined;

    return {
        active,
        open,
        exit,
        escape,
        onKey,
        run,
        load,
        catalog,
        failed,
        category,
        setCategory,
        preferences,
        sections,
        rows,
        entries,
        selected: Math.min(selected, Math.max(0, entries.length - 1)),
        setSelected,
        current,
        panel,
        setPanel,
        actions,
        activeId,
        locale: host.locale
    };
}

export type EmojiSymbols = ReturnType<typeof useEmojiSymbols>;

/** The category dropdown at the end of the field: All Categories, the emoji groups, then the symbols. */
export function EmojiCategorySelect({ emoji, onPicked }: { emoji: EmojiSymbols; onPicked: () => void }) {
    const t = useTranslations("components");
    const options = [
        { value: "all", label: t("search.emoji.allCategories") },
        ...catalogs.EMOJI_CATEGORIES.map((key) => ({
            value: key,
            label: catalogs.SYMBOL_CATEGORIES.includes(key)
                ? t("search.emoji.symbolCategory", { name: sectionLabel(t, key) })
                : sectionLabel(t, key)
        }))
    ];
    return (
        <Select
            value={emoji.category ?? "all"}
            onValueChange={(value) => {
                emoji.setCategory(value === "all" ? null : (value as EmojiCategory));
                onPicked();
            }}
            options={options}
            aria-label={t("search.emoji.category")}
            className="h-8 w-44 max-w-[40%] shrink-0 text-xs"
        />
    );
}

/** The grid, drawn a row at a time as it scrolls into the list. */
export function EmojiSymbolsGrid({ emoji, scrollRef }: { emoji: EmojiSymbols; scrollRef: RefObject<HTMLDivElement | null> }) {
    const t = useTranslations("components");
    const { rows, entries, selected, preferences, locale } = emoji;
    // Rows are sized from the list's width rather than measured: a tile is square,
    // so its row is an eighth of the width, and nothing is laid out twice.
    const [width, setWidth] = useState(LIST_WIDTH);
    useLayoutEffect(() => {
        const list = scrollRef.current;
        if (!list) return;
        const update = () => setWidth(list.clientWidth || LIST_WIDTH);
        update();
        if (typeof ResizeObserver === "undefined") return;
        const observer = new ResizeObserver(update);
        observer.observe(list);
        return () => observer.disconnect();
    }, [scrollRef]);
    const tileRow = Math.max(MIN_TILE, (width - LIST_PADDING - (GRID_COLUMNS - 1) * TILE_GAP) / GRID_COLUMNS) + TILE_GAP;
    const virtualizer = useVirtualizer({
        count: rows.length,
        getScrollElement: () => scrollRef.current,
        estimateSize: (at) => (rows[at]?.kind === "heading" ? HEADING_ROW : tileRow),
        overscan: 4,
        // Drawn before the list has a size (and in tests), as the palette's box.
        initialRect: { width: LIST_WIDTH, height: 416 }
    });
    useEffect(() => virtualizer.measure(), [tileRow, virtualizer]);

    // The selected tile is kept in view, so aria-activedescendant names a drawn element.
    const selectedRow = rowOf(rows, selected);
    useEffect(() => {
        if (selectedRow >= 0) virtualizer.scrollToIndex(selectedRow, { align: "auto" });
    }, [selectedRow, virtualizer]);

    if (emoji.failed) {
        return (
            <SearchMessage tone="danger">
                <span className="flex flex-wrap items-center gap-2">
                    {t("search.emoji.loadFailed")}
                    <button type="button" onClick={emoji.load} className="underline underline-offset-2">
                        {t("search.emoji.retry")}
                    </button>
                </span>
            </SearchMessage>
        );
    }
    if (!emoji.catalog) return <SearchSkeleton />;
    if (entries.length === 0) return <SearchMessage>{t("search.emoji.empty")}</SearchMessage>;

    return (
        <div role="group" aria-label={t("search.emoji.title")} className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
            {virtualizer.getVirtualItems().map((item) => {
                const row = rows[item.index] as GridRow;
                return (
                    <div
                        key={item.key}
                        data-index={item.index}
                        className="absolute inset-x-0 top-0 overflow-hidden"
                        style={{ height: item.size, transform: `translateY(${item.start}px)` }}
                    >
                        {row.kind === "heading" ? (
                            <p aria-hidden="true" className="truncate px-1 pt-2.5 text-xs font-medium leading-4 text-muted-foreground">
                                {sectionLabel(t, row.section)}
                            </p>
                        ) : (
                            <div className="grid gap-1.5" style={{ gridTemplateColumns: `repeat(${GRID_COLUMNS}, minmax(0, 1fr))` }}>
                                {entries.slice(row.start, row.start + row.count).map((entry, offset) => {
                                    const position = row.start + offset;
                                    const name = catalogs.entryName(entry, locale);
                                    return (
                                        <div
                                            key={position}
                                            id={tileId(position)}
                                            role="option"
                                            aria-selected={position === selected}
                                            aria-label={name}
                                            title={name}
                                            data-active={position === selected}
                                            onMouseMove={() => emoji.setSelected(position)}
                                            onMouseDown={(event) => event.preventDefault()}
                                            onClick={() => emoji.run("copy", entry)}
                                            className={cn(
                                                "flex aspect-square min-w-0 cursor-pointer items-center justify-center rounded-md border text-[2rem] leading-none transition-colors",
                                                position === selected
                                                    ? "border-foreground/70 bg-option-hover"
                                                    : "border-transparent bg-muted/50 hover:bg-option-hover/60"
                                            )}
                                        >
                                            <span aria-hidden="true" className="select-none">
                                                {catalogs.withTone(entry, preferences.tone)}
                                            </span>
                                        </div>
                                    );
                                })}
                            </div>
                        )}
                    </div>
                );
            })}
        </div>
    );
}

const ACTION_ICONS = { copy: Copy, paste: ClipboardPaste, copyName: Type, copyCode: Hash } as const;

/** Ctrl+K on a tile: copy, paste, the name, the code point, favorites and the skin tone. */
export function EmojiActionsList({ emoji }: { emoji: EmojiSymbols }) {
    const t = useTranslations("components");
    const { current, actions, panel, preferences } = emoji;
    if (!current || panel === null) return null;
    const favorite = preferences.favorites.includes(current.char);
    return (
        <SearchGroup label={t("search.rowActions.of", { title: catalogs.entryName(current, emoji.locale) })}>
            {actions.map((action, position) => {
                const tone = action.startsWith("tone:") ? (Number(action.slice(5)) as SkinTone) : null;
                const label =
                    tone !== null
                        ? t("search.emoji.tone", { tone: t(`search.emoji.tones.${TONE_KEYS[tone]}`) })
                        : action === "favorite"
                          ? favorite
                              ? t("search.emoji.actions.unfavorite")
                              : t("search.emoji.actions.favorite")
                          : t(`search.emoji.actions.${action as "copy" | "paste" | "copyName" | "copyCode"}`);
                const Icon = tone !== null ? null : action === "favorite" ? (favorite ? StarOff : Star) : ACTION_ICONS[action as keyof typeof ACTION_ICONS];
                return (
                    <div
                        key={action}
                        id={emojiActionId(position)}
                        role="option"
                        aria-selected={position === panel}
                        aria-label={label}
                        data-active={position === panel}
                        onMouseMove={() => emoji.setPanel(position)}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => emoji.run(action)}
                        className={cn(
                            "flex w-full cursor-pointer items-center gap-3 rounded-md px-2 py-2 text-start text-sm transition-colors",
                            position === panel ? "bg-option-hover" : "hover:bg-option-hover/60"
                        )}
                    >
                        {Icon ? (
                            <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                        ) : (
                            <span aria-hidden="true" className="flex size-4 shrink-0 items-center justify-center text-sm leading-none">
                                {catalogs.withTone(TONE_SAMPLE, tone!)}
                            </span>
                        )}
                        <span className="min-w-0 flex-1 truncate" title={label}>{label}</span>
                        {tone !== null && tone === preferences.tone ? <Check className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" /> : null}
                    </div>
                );
            })}
        </SearchGroup>
    );
}

/** "Search Emoji & Symbols - Thumbs Up" at the left, the keys at the right. */
export function EmojiSymbolsFooter({ emoji, mac }: { emoji: EmojiSymbols; mac: boolean }) {
    const t = useTranslations("components");
    const name = emoji.current ? catalogs.entryName(emoji.current, emoji.locale) : "";
    const title = name ? t("search.emoji.footerNamed", { name }) : t("search.emoji.title");
    return (
        <>
            <span className="flex min-w-0 items-center gap-2" data-testid="emoji-footer-name">
                <Smile className="size-4 shrink-0" aria-hidden="true" />
                <span className="truncate" title={title}>
                    {title}
                </span>
            </span>
            <span className="flex shrink-0 items-center gap-3">
                {emoji.panel !== null ? (
                    <button type="button" onClick={() => emoji.setPanel(null)} className="rounded-sm text-xs text-muted-foreground transition-colors hover:text-foreground">
                        <KeyHint keys={[{ cap: "Esc", name: t("search.rowActions.keyEscape") }]} label={t("search.rowActions.back")} />
                    </button>
                ) : emoji.current ? (
                    <>
                        <button type="button" onClick={() => emoji.run("copy")} className="rounded-sm text-xs text-foreground transition-colors">
                            <KeyHint keys={[{ cap: KEY_GLYPHS.enter, name: t("search.keyEnter") }]} label={t("search.emoji.actions.copy")} className="flex-row-reverse" />
                        </button>
                        <button type="button" onClick={() => emoji.setPanel(0)} className="rounded-sm text-xs text-muted-foreground transition-colors hover:text-foreground">
                            <KeyHint
                                keys={[
                                    mac ? { cap: "⌘", name: t("search.rowActions.keyCommand") } : { cap: "Ctrl", name: t("search.rowActions.keyControl") },
                                    { cap: "K", name: "K" }
                                ]}
                                label={t("search.rowActions.label")}
                                className="flex-row-reverse"
                            />
                        </button>
                    </>
                ) : null}
            </span>
        </>
    );
}

