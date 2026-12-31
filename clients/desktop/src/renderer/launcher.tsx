/**
 * The launcher's page: the dashboard's own search panel (`@polaris/ui`'s
 * `search-panel`, the component the command palette draws), fed with the rows
 * the main process sends for what is typed. It draws and reports a choice; what
 * a choice does is the main process's (`main/launcher`).
 *
 * The window covers the work area of the screen the pointer is on and is
 * transparent, so the panel sits where the dashboard's palette sits in a
 * browser window: centered both ways, the same width, border, radius and shadow.
 */

import { createRoot } from "react-dom/client";
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { LauncherRowAction } from "@/shared/game-kinds";
import type { LauncherRow, LauncherRowKind, PolarisLauncher } from "@/shared/launcher";
import { highlightAfter, launcherKeyAction } from "@/shared/launcher";
import { HISTORY_STORAGE_KEY, parseHistory, questionAndAnswer, recordCalculation, searchHistory, type CalculationEntry } from "@/shared/calculator-history";
import { continueQuery } from "@/shared/quick-answer";
import { CalculationCard } from "../../../../dashboard/packages/ui/src/search/calculation-card";
import { groupRows, searchTerms, stepActive } from "../../../../dashboard/packages/ui/src/search/search-match";
import { listenForTitles } from "../../../../dashboard/packages/ui/src/lib/title-tooltips";
import { AppWindow, Calculator, ClipboardList, Compass, Gamepad2, Globe, History, Link, Power, Search, Sparkles, type LucideIcon } from "lucide-react";
import { SearchGroup, SearchItem, SearchMessage, SearchOption, SearchSheet } from "../../../../dashboard/packages/ui/src/search/search-panel";
import { KEY_GLYPHS, KeyHint, type HintKey } from "../../../../dashboard/packages/ui/src/shortcuts/key-cap";

/** The footer's keys, drawn as caps as Raycast's footer draws them. */
const MOVE_KEYS: readonly HintKey[] = [
    { cap: KEY_GLYPHS.up, name: "Up arrow" },
    { cap: KEY_GLYPHS.down, name: "Down arrow" }
];
const OPEN_KEYS: readonly HintKey[] = [{ cap: KEY_GLYPHS.enter, name: "Enter" }];
const TAB_KEYS: readonly HintKey[] = [{ cap: "Tab", name: "Tab" }];
const CLOSE_KEYS: readonly HintKey[] = [{ cap: "Esc", name: "Escape" }];
const IS_MAC = /Mac/i.test(navigator.userAgent);
const ACTION_KEYS: readonly HintKey[] = [
    IS_MAC ? { cap: "\u2318", name: "Command" } : { cap: "Ctrl", name: "Control" },
    { cap: "K", name: "K" }
];
const MOD_KEY: HintKey = IS_MAC ? { cap: "\u2318", name: "Command" } : { cap: "Ctrl", name: "Control" };
const PASTE_KEYS: readonly HintKey[] = [MOD_KEY, { cap: KEY_GLYPHS.enter, name: "Enter" }];
const USE_KEYS: readonly HintKey[] = [MOD_KEY, { cap: "Shift", name: "Shift" }, { cap: KEY_GLYPHS.enter, name: "Enter" }];
const PLAIN_KEYS: readonly HintKey[] = [MOD_KEY, { cap: "Alt", name: "Alt" }, { cap: "C", name: "C" }];
const BOTH_KEYS: readonly HintKey[] = [MOD_KEY, { cap: "Alt", name: "Alt" }, { cap: "Shift", name: "Shift" }, { cap: "C", name: "C" }];
const HISTORY_KEYS: readonly HintKey[] = [MOD_KEY, { cap: "Y", name: "Y" }];

/** The panel's words, in one place for a translation (Raycast's action names). */
const TEXT = {
    actions: "Actions",
    open: "Open",
    back: "Back",
    quickAi: "Quick AI",
    quickAiLabel: "Ask Polar what you typed",
    copyAnswer: "Copy Answer",
    useAnswer: "Put Answer in Search",
    pasteAnswer: "Paste Answer",
    copyPlain: "Copy Unformatted Answer",
    copyBoth: "Copy Question and Answer",
    history: "Show History",
    historyTitle: "Calculator history",
    historyEmpty: "Nothing calculated in the last 3 months.",
    historyNothing: "No calculation matches.",
    carryOn: "Type + - x / to carry on",
    cardLabel: (question: string, answer: string) => `${question} = ${answer}. Enter copies it.`,
    actionsOf: (title: string) => `Actions for ${title}`,
    action: { "treat-as-game": "Treat as Game", "treat-as-app": "Treat as Application" } satisfies Record<LauncherRowAction, string>
} as const;

const ACTION_ICONS: Readonly<Record<LauncherRowAction, LucideIcon>> = { "treat-as-game": Gamepad2, "treat-as-app": AppWindow };

/** One entry of a row's action panel: opening it first, as Enter does, then what else it can do. */
interface PanelEntry {
    readonly id: "open" | LauncherRowAction;
    readonly label: string;
}

function panelEntries(row: LauncherRow): PanelEntry[] {
    return [{ id: "open", label: TEXT.open }, ...(row.actions ?? []).map((id) => ({ id, label: TEXT.action[id] }))];
}

/** Ctrl+K, or Cmd+K on a Mac: the key Raycast opens a row's actions with. */
function isActionsKey(event: KeyboardEvent<HTMLInputElement>): boolean {
    return event.key.toLowerCase() === "k" && (IS_MAC ? event.metaKey : event.ctrlKey) && !event.altKey && !event.shiftKey;
}

declare global {
    interface Window {
        readonly polarisLauncher: PolarisLauncher;
    }
}

/** Each kind's heading and icon, in the order the main process ranks them. */
const KINDS: Readonly<Record<LauncherRowKind, { label: string; icon: LucideIcon; }>> = {
    url: { label: "Link", icon: Link },
    answer: { label: "Calculator", icon: Calculator },
    polaris: { label: "Polaris", icon: Search },
    page: { label: "Pages", icon: Compass },
    system: { label: "System", icon: Power },
    app: { label: "Apps", icon: AppWindow },
    polar: { label: "Polar", icon: Sparkles },
    web: { label: "Web", icon: Globe },
    clip: { label: "Clipboard", icon: ClipboardList }
};

const LIST_ID = "launcher-results";

function rowId(index: number): string {
    return `launcher-row-${index}`;
}

function entryId(index: number): string {
    return `launcher-action-${index}`;
}

const FOOTER_BUTTON = "rounded-sm text-xs text-muted-foreground transition-colors hover:text-foreground";

function Launcher() {
    // Polaris's own tooltip for a title, as on every dashboard page, never the system's box.
    useEffect(() => listenForTitles(document), []);
    const [query, setQuery] = useState("");
    const [rows, setRows] = useState<readonly LauncherRow[]>([]);
    const [notice, setNotice] = useState<string | null>(null);
    const [active, setActive] = useState(0);
    const [answered, setAnswered] = useState(false);
    /** The row that asks Polar, drawn as the "Quick AI" hint in the field (Tab) rather than in the list. */
    const [polar, setPolar] = useState<string | null>(null);
    /** The row whose actions are listed instead of the results (Raycast's action panel), and the entry the keys are on. */
    const [panel, setPanel] = useState<{ row: LauncherRow; version: number; active: number; } | null>(null);
    /** The number of the answer the rows on screen came from, which an action names. */
    const [version, setVersion] = useState<number | null>(null);
    /** The calculator's history (Raycast's Show History), listed instead of the results; `null` while closed. */
    const [history, setHistory] = useState<{ entries: readonly CalculationEntry[]; active: number; } | null>(null);
    const field = useRef<HTMLInputElement>(null);
    const list = useRef<HTMLDivElement>(null);
    /** Each query numbered, so a slow answer never replaces a newer one. */
    const asked = useRef(0);
    /** The text the rows on screen answered, and the id of the row highlighted in them. */
    const answeredText = useRef<string | null>(null);
    const highlighted = useRef<string | null>(null);
    /** The text in the field now, for a refresh asked by the main process. */
    const typedNow = useRef("");

    /** `keep`: the row the keys stay on, after an action changed the list under them. */
    const search = useCallback(async (text: string, keep = 0) => {
        typedNow.current = text;
        const mine = ++asked.current;
        const answer = await window.polarisLauncher.query(text).catch(() => null);
        if (mine !== asked.current || !answer) return;
        // The same text answered again (a late source, an action's refresh)
        // keeps the highlight on the row the reader was looking at, wherever
        // it moved to; a new text starts at the top.
        const same = answeredText.current === text;
        const listed = answer.rows.filter((row) => row.kind !== "polar");
        const at = highlightAfter(listed, highlighted.current, same, keep);
        answeredText.current = text;
        setRows(listed);
        setPolar(answer.rows.find((row) => row.kind === "polar")?.id ?? null);
        setVersion(answer.version ?? null);
        setNotice(answer.notice);
        setActive(at);
        setAnswered(true);
    }, []);

    useEffect(() => {
        void search("");
        window.polarisLauncher.onOpened((typed) => {
            setPanel(null);
            setHistory(null);
            setQuery(typed);
            void search(typed);
            field.current?.focus();
        });
        // Put away: emptied now, so the next show's first frame is already a fresh one.
        window.polarisLauncher.onHidden(() => {
            setPanel(null);
            setHistory(null);
            setQuery("");
            void search("");
        });
        window.polarisLauncher.onRefreshed?.(() => void search(typedNow.current));
    }, [search]);

    useEffect(() => {
        list.current?.querySelector(`#${rowId(active)}`)?.scrollIntoView({ block: "nearest" });
    }, [active]);

    const change = (text: string) => {
        setPanel(null);
        setQuery(text);
        void search(text);
    };
    /** Typing: an operator right after an answer carries on from it, as on a calculator. */
    const type = (text: string) => {
        const row = rows[active];
        const carried = row?.kind === "answer" && answeredText.current === query ? continueQuery(query, text, row.use, field.current?.selectionStart === text.length) : null;
        change(carried ?? text);
    };
    /** Kept on this computer for 3 months, newest first, bounded (`calculator-history`). */
    const remember = (row: LauncherRow | undefined) => {
        if (row?.kind !== "answer" || !row.use || !row.card) return;
        const now = Date.now();
        try {
            const kept = recordCalculation(parseHistory(localStorage.getItem(HISTORY_STORAGE_KEY), now), query, row.card.answer, now);
            localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(kept));
        } catch {
            // Storage that is full or refused only costs the history entry.
        }
    };
    const choose = (index: number) => {
        const row = rows[index];
        if (!row) return;
        remember(row);
        void window.polarisLauncher.run(row.id);
    };
    /** Text onto the clipboard and the panel away, as copying an answer does. */
    const copyText = (text: string) => {
        void navigator.clipboard.writeText(text).catch(() => undefined);
        void window.polarisLauncher.hide();
    };
    const pasteText = (text: string) => {
        if (window.polarisLauncher.paste) void window.polarisLauncher.paste(text);
        else copyText(text);
    };
    const openHistory = () => {
        setHistory({ entries: parseHistory(localStorage.getItem(HISTORY_STORAGE_KEY), Date.now()), active: 0 });
        field.current?.focus();
    };
    const closeHistory = () => {
        setHistory(null);
        field.current?.focus();
    };
    const shownHistory = history ? searchHistory(history.entries, query) : [];
    const onHistoryKey = (event: KeyboardEvent<HTMLInputElement>, open: { entries: readonly CalculationEntry[]; active: number; }) => {
        const next = stepActive(event.key, open.active, shownHistory.length);
        const entry = shownHistory[open.active];
        if (next !== null) {
            event.preventDefault();
            setHistory({ ...open, active: next });
        } else if (event.key === "Enter") {
            if (event.nativeEvent.isComposing) return;
            event.preventDefault();
            if (!entry) return;
            if (event.shiftKey) {
                setHistory(null);
                change(entry.question);
            } else if (IS_MAC ? event.metaKey : event.ctrlKey) pasteText(entry.answer);
            else copyText(entry.answer);
        } else if (event.key === "Escape" || launcherKeyAction(event, { mac: IS_MAC, row: undefined, quickAi: false }) === "history") {
            event.preventDefault();
            closeHistory();
        }
    };
    const clearClips = () => {
        void window.polarisLauncher.clearClipboard().then(() => search(query));
        field.current?.focus();
    };
    const activeRow = rows[active];
    highlighted.current = activeRow?.id ?? null;
    const hasActions = Boolean(activeRow?.actions?.length && window.polarisLauncher.act && version !== null);
    const openPanel = () => {
        if (activeRow && hasActions && version !== null) setPanel({ row: activeRow, version, active: 0 });
        field.current?.focus();
    };
    const closePanel = () => {
        setPanel(null);
        field.current?.focus();
    };
    const runEntry = (entry: PanelEntry) => {
        if (!panel) return;
        const at = rows.findIndex((row) => row.id === panel.row.id);
        setPanel(null);
        if (entry.id === "open") {
            if (at >= 0) choose(at);
            return;
        }
        void window.polarisLauncher.act?.(panel.row.id, entry.id, panel.version).then(() => search(query, Math.max(0, at)));
        field.current?.focus();
    };
    const onPanelKey = (event: KeyboardEvent<HTMLInputElement>, open: { row: LauncherRow; version: number; active: number; }) => {
        const entries = panelEntries(open.row);
        const next = stepActive(event.key, open.active, entries.length);
        if (next !== null) {
            event.preventDefault();
            setPanel({ ...open, active: next });
        } else if (event.key === "Enter") {
            event.preventDefault();
            const entry = entries[open.active];
            if (entry) runEntry(entry);
        } else if (event.key === "Escape" || isActionsKey(event)) {
            event.preventDefault();
            closePanel();
        }
    };
    const quickAi = polar !== null && query.trim().length > 0;
    /** Tab: Polar's window opens with what was typed, as Raycast's Tab opens Quick AI. */
    const askPolar = () => {
        if (polar) void window.polarisLauncher.run(polar);
    };
    const onKey = (event: KeyboardEvent<HTMLInputElement>) => {
        if (panel) return onPanelKey(event, panel);
        if (history) return onHistoryKey(event, history);
        if (isActionsKey(event)) {
            event.preventDefault();
            openPanel();
            return;
        }
        const keyAction = launcherKeyAction(event, { mac: IS_MAC, row: rows[active], quickAi });
        if (keyAction === "quick-ai") {
            event.preventDefault();
            askPolar();
            return;
        }
        if (keyAction === "history") {
            event.preventDefault();
            openHistory();
            return;
        }
        if (keyAction === "use-answer") {
            event.preventDefault();
            remember(rows[active]);
            change(rows[active]?.use ?? query);
            field.current?.focus();
            return;
        }
        const answerRow = rows[active];
        if (answerRow && (keyAction === "paste-answer" || keyAction === "copy-plain" || keyAction === "copy-both")) {
            event.preventDefault();
            remember(answerRow);
            if (keyAction === "paste-answer") pasteText(answerRow.use ?? answerRow.title);
            else if (keyAction === "copy-plain") copyText(answerRow.plain ?? answerRow.use ?? answerRow.title);
            else copyText(questionAndAnswer(query.trim(), answerRow.card?.answer ?? answerRow.title));
            return;
        }
        const next = stepActive(event.key, active, rows.length);
        if (next !== null) {
            event.preventDefault();
            setActive(next);
        } else if (event.key === "Enter") {
            // Enter that confirms an IME candidate is not a command to run.
            if (event.nativeEvent.isComposing) return;
            event.preventDefault();
            choose(active);
        } else if (event.key === "Escape") {
            event.preventDefault();
            if (query) change("");
            else void window.polarisLauncher.hide();
        }
    };

    const terms = searchTerms(query);
    const groups = groupRows(rows, (row) => KINDS[row.kind].label);
    const clips = rows.some((row) => row.kind === "clip");
    return (
        <SearchSheet
            title="Polaris search"
            dim={false}
            onClose={() => void window.polarisLauncher.hide()}
            query={query}
            onQueryChange={type}
            onFieldKeyDown={onKey}
            placeholder="Search Polaris, apps and the web, or type a sum"
            fieldLabel="Search"
            fieldRef={field}
            fieldProps={{ enterKeyHint: "go" }}
            activeId={history ? entryId(history.active) : panel ? entryId(panel.active) : rows.length ? rowId(active) : undefined}
            listId={LIST_ID}
            listLabel="Results"
            listRef={list}
            trail={
                quickAi ? (
                    <button
                        type="button"
                        title={TEXT.quickAiLabel}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={askPolar}
                        className="flex min-w-0 shrink-0 items-center rounded-sm text-xs text-muted-foreground transition-colors hover:text-foreground"
                    >
                        <KeyHint className="flex-row-reverse" keys={TAB_KEYS} label={TEXT.quickAi} />
                    </button>
                ) : null
            }
            toolbar={
                notice ? (
                    <p className="border-b border-border px-3 py-2 text-xs text-muted-foreground">{notice}</p>
                ) : null
            }
            footer={
                <>
                    <span className="flex min-w-0 items-center gap-3">
                        <KeyHint keys={MOVE_KEYS} label="Move" />
                        <KeyHint keys={OPEN_KEYS} label={TEXT.open} />
                    </span>
                    {history ? (
                        <button type="button" onClick={closeHistory} className={FOOTER_BUTTON}>
                            <KeyHint keys={CLOSE_KEYS} label={TEXT.back} />
                        </button>
                    ) : !panel && activeRow?.kind === "answer" ? (
                        activeRow.use ? (
                            <span className="flex min-w-0 items-center gap-3">
                                <button type="button" onClick={() => choose(active)} className={FOOTER_BUTTON}>
                                    <KeyHint className="flex-row-reverse" keys={OPEN_KEYS} label={TEXT.copyAnswer} />
                                </button>
                                <button type="button" onClick={() => pasteText(activeRow.use ?? activeRow.title)} className={FOOTER_BUTTON}>
                                    <KeyHint className="flex-row-reverse" keys={PASTE_KEYS} label={TEXT.pasteAnswer} />
                                </button>
                                <button type="button" onClick={() => change(activeRow.use ?? query)} className={FOOTER_BUTTON}>
                                    <KeyHint className="flex-row-reverse" keys={USE_KEYS} label={TEXT.useAnswer} />
                                </button>
                                <button type="button" onClick={openHistory} className={FOOTER_BUTTON}>
                                    <KeyHint className="flex-row-reverse" keys={HISTORY_KEYS} label={TEXT.history} />
                                </button>
                                <span className="hidden truncate text-xs text-muted-foreground sm:inline" title={TEXT.carryOn}>{TEXT.carryOn}</span>
                            </span>
                        ) : (
                            <KeyHint keys={CLOSE_KEYS} label="Close" />
                        )
                    ) : panel ? (
                        <button type="button" onClick={closePanel} className={FOOTER_BUTTON}>
                            <KeyHint keys={CLOSE_KEYS} label={TEXT.back} />
                        </button>
                    ) : hasActions ? (
                        <button type="button" onClick={openPanel} className={FOOTER_BUTTON}>
                            <KeyHint keys={ACTION_KEYS} label={TEXT.actions} />
                        </button>
                    ) : clips ? (
                        <button
                            type="button"
                            onClick={clearClips}
                            className="text-xs text-muted-foreground underline-offset-2 transition-colors hover:text-foreground hover:underline"
                        >
                            Clear clipboard history
                        </button>
                    ) : (
                        <KeyHint keys={CLOSE_KEYS} label="Close" />
                    )}
                </>
            }
        >
            {history ? (
                shownHistory.length === 0 ? (
                    <SearchMessage>{history.entries.length === 0 ? TEXT.historyEmpty : TEXT.historyNothing}</SearchMessage>
                ) : (
                    <SearchGroup label={TEXT.historyTitle}>
                        {shownHistory.map((entry, position) => (
                            <SearchOption
                                key={`${entry.at}-${entry.question}`}
                                id={entryId(position)}
                                selected={position === history.active}
                                label={TEXT.cardLabel(entry.question, entry.answer)}
                                onSelect={() => copyText(entry.answer)}
                                onHover={() => setHistory({ ...history, active: position })}
                            >
                                <SearchItem icon={<History className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />} label={`${entry.question} = ${entry.answer}`} />
                            </SearchOption>
                        ))}
                    </SearchGroup>
                )
            ) : panel ? (
                <SearchGroup label={TEXT.actionsOf(panel.row.title)}>
                    {panelEntries(panel.row).map((entry, position) => {
                        const Icon = entry.id === "open" ? (panel.row.game ? Gamepad2 : KINDS[panel.row.kind].icon) : ACTION_ICONS[entry.id];
                        return (
                            <SearchOption
                                key={entry.id}
                                id={entryId(position)}
                                selected={position === panel.active}
                                label={entry.label}
                                onSelect={() => runEntry(entry)}
                                onHover={() => setPanel({ ...panel, active: position })}
                            >
                                <SearchItem icon={<Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />} label={entry.label} />
                            </SearchOption>
                        );
                    })}
                </SearchGroup>
            ) : rows.length === 0 ? (
                answered && query.trim() ? <SearchMessage>Nothing matches.</SearchMessage> : null
            ) : (
                groups.map((group) => (
                    <SearchGroup key={`${group.label}-${group.rows[0]?.position}`} label={group.label}>
                        {group.rows.map(({ row, position }) => {
                            if (row.kind === "answer" && row.card) {
                                return (
                                    <CalculationCard
                                        key={row.id}
                                        id={rowId(position)}
                                        selected={position === active}
                                        onSelect={() => choose(position)}
                                        onHover={() => setActive(position)}
                                        question={row.card.question}
                                        answer={row.card.answer}
                                        questionPill={row.card.questionPill}
                                        answerPill={row.card.answerPill}
                                        label={row.use ? TEXT.cardLabel(query.trim(), row.card.answer) : row.title}
                                        unavailable={!row.use}
                                    />
                                );
                            }
                            const Icon = row.game ? Gamepad2 : KINDS[row.kind].icon;
                            return (
                                <SearchOption
                                    key={row.id}
                                    id={rowId(position)}
                                    selected={position === active}
                                    label={row.title}
                                    onSelect={() => choose(position)}
                                    onHover={() => setActive(position)}
                                >
                                    <SearchItem
                                        icon={
                                            row.icon ? (
                                                <img src={row.icon} alt="" width={18} height={18} className="size-[18px] shrink-0 object-contain" />
                                            ) : (
                                                <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                                            )
                                        }
                                        label={row.title}
                                        context={row.subtitle}
                                        terms={terms}
                                    />
                                </SearchOption>
                            );
                        })}
                    </SearchGroup>
                ))
            )}
        </SearchSheet>
    );
}

const mount = document.getElementById("root");
if (mount) createRoot(mount).render(<Launcher />);
