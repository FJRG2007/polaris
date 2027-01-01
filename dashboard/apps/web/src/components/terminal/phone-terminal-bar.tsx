"use client";

/**
 * The row of keys above a phone's keyboard: Esc, Tab, Ctrl, the arrows and the
 * person's own, with history, copy, paste and size behind the last button.
 */

import * as ui from "@polaris/ui";
import * as keys from "@/lib/terminal-keys";
import * as own from "@/lib/polar/phone/terminal";
import { useEffect, useState, type ReactNode } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { PhoneSheet, SheetItem } from "@/components/polar/phone/sheet";
import {
    ArrowDown,
    ArrowLeft,
    ArrowRight,
    ArrowUp,
    ChevronDown,
    ChevronUp,
    ClipboardPaste,
    Copy,
    Ellipsis,
    History,
    Keyboard,
    Minus,
    MoveHorizontal,
    Pencil,
    Plus,
    Trash2
} from "lucide-react";

type BarSheet = "more" | "history" | "keys" | "copy";

const KEY =
    "grid h-11 min-w-11 shrink-0 place-items-center rounded-lg px-2.5 font-mono text-[0.8125rem] active:opacity-70 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";

const ARROWS = [
    ["left", ArrowLeft],
    ["up", ArrowUp],
    ["down", ArrowDown],
    ["right", ArrowRight]
] as const;

export function PhoneTerminalBar({
    inset,
    above,
    onBottom,
    ctrl,
    prefs,
    onPrefs,
    onKey,
    onType,
    onPaste,
    screenText,
    onCopy
}: {
    /** What the keyboard covers; the bar sits on top of it. */
    inset: number;
    /** Scrolled up from the newest line. */
    above?: boolean;
    onBottom?: () => void;
    ctrl: boolean;
    prefs: own.TerminalPrefs;
    onPrefs: (change: Partial<own.TerminalPrefs>) => void;
    onKey: (key: keys.BarKey) => void;
    /** Types text as if from the keyboard. */
    onType: (data: string) => void;
    onPaste: () => void;
    /** The selection, or the latest lines of output. */
    screenText: () => string;
    onCopy: (text: string) => void;
}) {
    const t = useTranslations("common");
    const [sheet, setSheet] = useState<BarSheet | null>(null);
    const close = () => setSheet(null);
    const button = (label: string, face: ReactNode, onClick: () => void, on?: boolean, title = label) => (
        <button
            key={label}
            type="button"
            aria-label={label}
            title={title}
            aria-pressed={on}
            // A press must not take the keyboard away from the terminal.
            onPointerDown={(event) => event.preventDefault()}
            onClick={onClick}
            className={ui.cn(KEY, on ? "bg-primary text-primary-foreground" : "bg-muted text-foreground")}
        >
            {face}
        </button>
    );
    return (
        <>
            {/* The fixed bar would cover the last lines; this keeps their room. */}
            {inset > 0 ? <div aria-hidden className="h-[3.25rem] shrink-0" /> : null}
            <div
                role="toolbar"
                aria-label={t("terminal.keys.bar")}
                style={inset > 0 ? { bottom: inset } : undefined}
                className={ui.cn(
                    "relative flex min-w-0 gap-1",
                    inset > 0 && "!fixed inset-x-0 z-40 border-t border-border bg-surface px-1 py-1"
                )}
            >
                {above ? (
                    <ui.Button
                        size="icon"
                        variant="secondary"
                        className="absolute bottom-full end-2 z-10 mb-3 size-11 rounded-full shadow-lg"
                        aria-label={t("terminal.phone.bottom")}
                        title={t("terminal.phone.bottom")}
                        onPointerDown={(event) => event.preventDefault()}
                        onClick={onBottom}
                    >
                        <ArrowDown />
                    </ui.Button>
                ) : null}
                <div className="flex min-w-0 flex-1 gap-1 overflow-x-auto overscroll-x-contain">
                    {button(t("terminal.keys.escName"), t("terminal.keys.esc"), () => onKey("esc"))}
                    {button(t("terminal.keys.tabName"), t("terminal.keys.tab"), () => onKey("tab"))}
                    {button(t("terminal.keys.ctrlName"), t("terminal.keys.ctrl"), () => onKey("ctrl"), ctrl)}
                    {ARROWS.map(([key, Icon]) =>
                        button(t(`terminal.keys.${key}`), <Icon className="size-4" aria-hidden />, () => onKey(key))
                    )}
                    {prefs.keys.map((key) => (
                        <button
                            key={key.id}
                            type="button"
                            title={key.send}
                            onPointerDown={(event) => event.preventDefault()}
                            onClick={() => onType(own.keySends(key))}
                            className={ui.cn(KEY, "bg-muted text-foreground")}
                        >
                            <span className="max-w-24 truncate" title={key.label}>{key.label}</span>
                        </button>
                    ))}
                </div>
                {button(t("terminal.menu.paste"), <ClipboardPaste className="size-4" aria-hidden />, onPaste)}
                {button(t("terminal.phone.more"), <Ellipsis className="size-4" aria-hidden />, () => setSheet("more"))}
            </div>
            <PhoneSheet open={sheet === "more"} onClose={close} title={t("terminal.phone.more")}>
                <SheetItem icon={<History />} label={t("terminal.phone.history")} onClick={() => setSheet("history")} />
                <SheetItem icon={<Copy />} label={t("terminal.menu.copy")} onClick={() => setSheet("copy")} />
                <SheetItem icon={<Keyboard />} label={t("terminal.phone.editKeys")} onClick={() => setSheet("keys")} />
                <SheetItem
                    icon={<MoveHorizontal />}
                    label={t(prefs.wide ? "terminal.phone.fit" : "terminal.phone.wide")}
                    onClick={() => {
                        onPrefs({ wide: !prefs.wide });
                        close();
                    }}
                />
                <div className="flex min-h-[52px] items-center gap-2 px-3">
                    <span className="min-w-0 flex-1 truncate text-[0.9375rem]">{t("terminal.phone.textSize")}</span>
                    {button(t("terminal.phone.smaller"), <Minus className="size-4" aria-hidden />, () =>
                        onPrefs({ font: Math.max(own.FONT.min, prefs.font - 1) })
                    )}
                    <span className="w-8 text-center tabular-nums" role="status">
                        {prefs.font}
                    </span>
                    {button(t("terminal.phone.larger"), <Plus className="size-4" aria-hidden />, () =>
                        onPrefs({ font: Math.min(own.FONT.max, prefs.font + 1) })
                    )}
                </div>
            </PhoneSheet>
            <HistorySheet
                open={sheet === "history"}
                onClose={close}
                history={prefs.history}
                onPick={(command) => {
                    close();
                    onType(command);
                }}
                onClear={() => onPrefs({ history: [] })}
            />
            <CopySheet open={sheet === "copy"} onClose={close} read={screenText} onCopy={onCopy} />
            <KeysSheet
                open={sheet === "keys"}
                onClose={close}
                list={prefs.keys}
                onList={(list) => onPrefs({ keys: list })}
            />
        </>
    );
}

function HistorySheet({
    open,
    onClose,
    history,
    onPick,
    onClear
}: {
    open: boolean;
    onClose: () => void;
    history: readonly string[];
    onPick: (command: string) => void;
    onClear: () => void;
}) {
    const t = useTranslations("common");
    const [query, setQuery] = useState("");
    useEffect(() => {
        if (!open) setQuery("");
    }, [open]);
    const found = own.searchHistory(history, query);
    return (
        <PhoneSheet open={open} onClose={onClose} title={t("terminal.phone.history")}>
            <ui.Input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={t("terminal.phone.searchHistory")}
                aria-label={t("terminal.phone.searchHistory")}
                className="mb-2 h-11"
            />
            {found.length === 0 ? (
                <p className="py-3 text-sm text-muted-foreground">
                    {t(history.length === 0 ? "terminal.phone.noHistory" : "terminal.phone.noMatch")}
                </p>
            ) : (
                <ul>
                    {found.map((command) => (
                        <li key={command}>
                            <button
                                type="button"
                                title={command}
                                onClick={() => onPick(command)}
                                className="flex min-h-11 w-full items-center rounded-lg px-2 text-start font-mono text-[0.8125rem] active:bg-foreground/10"
                            >
                                <span className="line-clamp-2 min-w-0 break-all">{command}</span>
                            </button>
                        </li>
                    ))}
                </ul>
            )}
            {history.length > 0 ? (
                <ui.Button variant="ghost" className="mt-2 h-11 w-full" onClick={onClear}>
                    <Trash2 className="size-4" />
                    {t("terminal.phone.clearHistory")}
                </ui.Button>
            ) : null}
        </PhoneSheet>
    );
}

/** The output as plain text, where a finger can select it. */
function CopySheet({
    open,
    onClose,
    read,
    onCopy
}: {
    open: boolean;
    onClose: () => void;
    read: () => string;
    onCopy: (text: string) => void;
}) {
    const t = useTranslations("common");
    const [text, setText] = useState("");
    useEffect(() => {
        if (open) setText(read());
        // Read once as it opens: output arriving must not move what is being selected.
    }, [open]);
    return (
        <PhoneSheet open={open} onClose={onClose} title={t("terminal.menu.copy")}>
            <pre className="max-h-[50dvh] select-text overflow-auto overscroll-contain whitespace-pre-wrap break-all rounded-lg bg-muted p-3 font-mono text-xs">
                {text || t("terminal.phone.nothing")}
            </pre>
            <ui.Button
                className="mt-2 h-11 w-full"
                disabled={!text}
                onClick={() => {
                    onCopy(window.getSelection()?.toString() || text);
                    onClose();
                }}
            >
                <Copy className="size-4" />
                {t("terminal.menu.copy")}
            </ui.Button>
        </PhoneSheet>
    );
}

const BLANK: own.OwnKey = { id: "", label: "", send: "", enter: false, ctrl: false };

function KeysSheet({
    open,
    onClose,
    list,
    onList
}: {
    open: boolean;
    onClose: () => void;
    list: readonly own.OwnKey[];
    onList: (list: own.OwnKey[]) => void;
}) {
    const t = useTranslations("common");
    const [editing, setEditing] = useState<own.OwnKey | null>(null);
    useEffect(() => {
        if (!open) setEditing(null);
    }, [open]);
    const ready = Boolean(editing?.label.trim() && editing.send);
    const save = () => {
        if (!editing || !ready) return;
        const key = { ...editing, label: editing.label.trim(), id: editing.id || Date.now().toString(36) };
        onList(editing.id ? list.map((each) => (each.id === key.id ? key : each)) : [...list, key]);
        setEditing(null);
    };
    const tool = (label: string, icon: ReactNode, onClick: () => void, disabled = false) => (
        <button
            type="button"
            aria-label={label}
            title={label}
            disabled={disabled}
            onClick={onClick}
            className="grid size-11 shrink-0 place-items-center rounded-lg text-muted-foreground active:bg-foreground/10 disabled:opacity-40 [&_svg]:size-4"
        >
            {icon}
        </button>
    );
    const check = (label: string, value: boolean, set: (on: boolean) => void) => (
        <label className="flex min-h-11 items-center gap-3 text-[0.9375rem]">
            <ui.Checkbox checked={value} onChange={(event) => set(event.target.checked)} />
            {label}
        </label>
    );
    return (
        <PhoneSheet open={open} onClose={onClose} title={t("terminal.phone.editKeys")}>
            {editing ? (
                <form
                    className="space-y-2"
                    onSubmit={(event) => {
                        event.preventDefault();
                        save();
                    }}
                >
                    <ui.Input
                        value={editing.label}
                        maxLength={16}
                        placeholder={t("terminal.phone.keyName")}
                        aria-label={t("terminal.phone.keyName")}
                        className="h-11"
                        onChange={(event) => setEditing({ ...editing, label: event.target.value })}
                    />
                    <ui.Input
                        value={editing.send}
                        maxLength={editing.ctrl ? 1 : 500}
                        autoCapitalize="off"
                        autoCorrect="off"
                        spellCheck={false}
                        placeholder={t(editing.ctrl ? "terminal.phone.keyLetter" : "terminal.phone.keyText")}
                        aria-label={t(editing.ctrl ? "terminal.phone.keyLetter" : "terminal.phone.keyText")}
                        className="h-11 font-mono"
                        onChange={(event) => setEditing({ ...editing, send: event.target.value })}
                    />
                    {check(t("terminal.phone.withCtrl"), editing.ctrl, (ctrl) =>
                        setEditing({ ...editing, ctrl, send: ctrl ? editing.send.slice(0, 1) : editing.send })
                    )}
                    {check(t("terminal.phone.thenEnter"), editing.enter, (enter) => setEditing({ ...editing, enter }))}
                    <div className="flex gap-2">
                        <ui.Button type="button" variant="ghost" className="h-11 flex-1" onClick={() => setEditing(null)}>
                            {t("actions.cancel")}
                        </ui.Button>
                        <ui.Button type="submit" className="h-11 flex-1" disabled={!ready}>
                            {t("actions.save")}
                        </ui.Button>
                    </div>
                </form>
            ) : (
                <>
                    {list.length === 0 ? (
                        <p className="py-3 text-sm text-muted-foreground">{t("terminal.phone.noKeys")}</p>
                    ) : (
                        <ul>
                            {list.map((key, index) => (
                                <li key={key.id} className="flex min-h-[52px] items-center">
                                    <span className="min-w-0 flex-1 px-2">
                                        <span className="block truncate" title={key.label}>
                                            {key.label}
                                        </span>
                                        <span
                                            className="block truncate font-mono text-xs text-muted-foreground"
                                            title={key.send}
                                        >
                                            {key.ctrl ? `${t("terminal.keys.ctrl")}+${key.send}` : key.send}
                                        </span>
                                    </span>
                                    {tool(
                                        t("terminal.phone.earlier", { name: key.label }),
                                        <ChevronUp />,
                                        () => onList(own.moved(list, index, -1)),
                                        index === 0
                                    )}
                                    {tool(
                                        t("terminal.phone.later", { name: key.label }),
                                        <ChevronDown />,
                                        () => onList(own.moved(list, index, 1)),
                                        index === list.length - 1
                                    )}
                                    {tool(t("terminal.phone.edit", { name: key.label }), <Pencil />, () =>
                                        setEditing(key)
                                    )}
                                    {tool(t("terminal.phone.remove", { name: key.label }), <Trash2 />, () =>
                                        onList(list.filter((each) => each.id !== key.id))
                                    )}
                                </li>
                            ))}
                        </ul>
                    )}
                    <ui.Button
                        className="mt-2 h-11 w-full"
                        disabled={list.length >= own.KEYS_MOST}
                        onClick={() => setEditing(BLANK)}
                    >
                        <Plus className="size-4" />
                        {t("terminal.phone.addKey")}
                    </ui.Button>
                </>
            )}
        </PhoneSheet>
    );
}
