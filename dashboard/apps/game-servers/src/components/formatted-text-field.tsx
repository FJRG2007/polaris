"use client";

/**
 * Text with Minecraft's colors and styles, edited the way people expect to:
 * select a word, press a color. Written by the server's description first, and
 * shared now with everything else that sends formatted text to the game - an
 * announcement's title, subtitle, action bar and chat line.
 *
 * The value is the text with its `&` codes in it (`motd.ts`), so what is stored,
 * previewed and sent is one string read by one set of functions. The field shows
 * the words alone by default - the codes are an implementation detail - and
 * "Codes" shows them, for somebody faster at typing them or pasting from a
 * generator on the web.
 */

import { Code2, Plus } from "lucide-react";
import { colorName, styleName, useGameText, useSchemaText } from "../screens/game-text";
import {
    Button,
    ColorPicker,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
    Popover,
    PopoverContent,
    PopoverTrigger,
    cn
} from "@polaris/ui";
import * as mc from "../lib/minecraft/motd";
import { useCallback, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { acceptCompletion, completionSpot, completionsFor } from "../lib/minecraft/completion";

export function FormattedTextField({
    value,
    onChange,
    rows,
    label,
    placeholder,
    singleLine = false,
    actions,
    footnote,
    inserts = []
}: {
    /** The text, with its `&` codes. */
    value: string;
    onChange: (next: string) => void;
    rows: number;
    /** What the field is, for a screen reader: it has no visible label of its
     *  own, because every screen using it already titles it. */
    label: string;
    placeholder?: string;
    /** A title is one line: Enter does not start a second. */
    singleLine?: boolean;
    /** More buttons beside "Codes", for the screen's own tools. */
    actions?: ReactNode;
    /** A line of help under the field, left of the buttons. */
    footnote?: ReactNode;
    /** Words the screen fills in when it sends the text, such as each player's
     *  name, offered as buttons that put them where the caret is. */
    inserts?: readonly { readonly label: string; readonly text: string; readonly title: string }[];
}) {
    const schemaText = useSchemaText();
    const t = useGameText("games");
    // Whether the field holds the text or the codes.
    const [raw, setRaw] = useState(false);
    const area = useRef<HTMLTextAreaElement>(null);
    const map = useMemo(() => mc.motdMap(value), [value]);
    // What the caret is on, so the buttons can show whether their code is already
    // in force - a toggle that does not say which way it is pointing is a button
    // you press to find out.
    const [selection, setSelection] = useState({ start: 0, end: 0 });
    const active = useMemo(() => {
        const from = raw ? mc.plainIndexAt(map, selection.start) : selection.start;
        const to = raw ? mc.plainIndexAt(map, selection.end) : selection.end;
        return mc.codesOver(map, from, to);
    }, [map, raw, selection]);
    const shown = raw ? value : map.plain;

    // The variables offered as they are typed. Worked out from the text and the
    // caret on every render, so there is no second copy of either to go stale;
    // only which one is highlighted, and whether the list was sent away, is kept.
    const listId = useId();
    const [highlight, setHighlight] = useState(0);
    const [dismissedAt, setDismissedAt] = useState<number | null>(null);
    const spot =
        inserts.length > 0 && selection.start === selection.end
            ? completionSpot(shown, selection.start)
            : null;
    const offered = spot ? completionsFor(spot.query, inserts) : [];
    const suggesting = spot !== null && offered.length > 0 && dismissedAt !== spot.from;
    const current = Math.min(highlight, Math.max(0, offered.length - 1));

    /**
     * Apply a code to whatever is selected.
     *
     * The selection is wrapped, not replaced, and the formatting after it is put
     * back - so coloring a word colors that word. With nothing selected the
     * code lands at the caret and applies from there on, which is what the game
     * does with it.
     */
    const apply = useCallback(
        (code: string) => {
            const field = area.current;
            const from = field?.selectionStart ?? shown.length;
            const to = field?.selectionEnd ?? from;
            // The field's offsets are the stored string's in raw mode and the
            // visible text's in formatted mode; the edit is always in the latter.
            const start = raw ? mc.plainIndexAt(map, from) : from;
            const end = raw ? mc.plainIndexAt(map, to) : to;
            setSelection({ start: from, end: to });
            const next = mc.applyMotdCode(value, start, end, code);
            onChange(next.text);
            requestAnimationFrame(() => {
                if (!field) return;
                field.focus();
                const after = mc.motdMap(next.text);
                const caret = raw
                    ? [
                          after.offsets[next.start] ?? next.text.length,
                          after.offsets[next.end] ?? next.text.length
                      ]
                    : [next.start, next.end];
                field.setSelectionRange(caret[0] as number, caret[1] as number);
            });
        },
        [map, raw, shown.length, value, onChange]
    );

    /**
     * A color outside the sixteen, applied from the caret onwards.
     *
     * Not toggled over a selection the way a named color is. Sixteen shades can be
     * reasoned about as a set - is this one on, take it off - and sixteen million
     * cannot, so this does what a color code does in the game: it holds until
     * something changes it.
     */
    const [picked, setPicked] = useState<string | null>(null);
    const applyHex = useCallback(
        (hex: string) => {
            const field = area.current;
            const from = field?.selectionStart ?? shown.length;
            const start = raw ? mc.plainIndexAt(map, from) : from;
            const next = mc.applyMotdHex(value, start, hex);
            onChange(next.text);
            requestAnimationFrame(() => {
                if (!field) return;
                field.focus();
                const after = mc.motdMap(next.text);
                const caret = raw ? (after.offsets[next.start] ?? next.text.length) : next.start;
                field.setSelectionRange(caret, caret);
            });
        },
        [map, raw, shown.length, value, onChange]
    );

    /** Put a word the screen fills in where the caret is, over any selection. */
    const insert = useCallback(
        (word: string) => {
            const field = area.current;
            const from = field?.selectionStart ?? shown.length;
            const to = field?.selectionEnd ?? from;
            const next = raw
                ? `${value.slice(0, from)}${word}${value.slice(to)}`
                : mc.replaceMotdPlain(value, `${shown.slice(0, from)}${word}${shown.slice(to)}`);
            onChange(next);
            requestAnimationFrame(() => {
                if (!field) return;
                field.focus();
                field.setSelectionRange(from + word.length, from + word.length);
            });
        },
        [raw, shown, value, onChange]
    );

    /** Write the highlighted variable over what was typed of it. */
    const complete = useCallback(
        (index: number) => {
            const field = area.current;
            const option = offered[index];
            if (!spot || !option) return;
            const next = acceptCompletion(shown, selection.start, spot, option);
            onChange(raw ? next.text : mc.replaceMotdPlain(value, next.text));
            setHighlight(0);
            setSelection({ start: next.caret, end: next.caret });
            requestAnimationFrame(() => {
                if (!field) return;
                field.focus();
                field.setSelectionRange(next.caret, next.caret);
            });
        },
        [offered, spot, shown, selection.start, raw, value, onChange]
    );

    /** What the person typed, folded back into the string with its codes. */
    const edit = useCallback(
        (typed: string) => {
            const text = singleLine ? typed.replace(/\r?\n/g, " ") : typed;
            onChange(raw ? text : mc.replaceMotdPlain(value, text));
        },
        [raw, singleLine, value, onChange]
    );

    return (
        <div className="flex flex-col gap-1.5">
            <div className="flex flex-wrap items-center gap-1">
                {Object.entries(mc.MOTD_COLORS).map(([code, color]) => (
                    <button
                        key={code}
                        type="button"
                        onClick={() => apply(code)}
                        aria-label={colorName(t, code)}
                        aria-pressed={active.color === code}
                        title={
                            active.color === code
                                ? t("textField.pressToClear", { name: colorName(t, code) })
                                : colorName(t, code)
                        }
                        className={cn(
                            "size-6 rounded border transition-transform hover:scale-110",
                            active.color === code
                                ? "border-foreground ring-2 ring-foreground/40"
                                : "border-border"
                        )}
                        style={{ backgroundColor: color.hex }}
                    />
                ))}
                {/* Anything the sixteen do not have. Modern servers draw it;
                    one old enough not to shows the nearest it knows, which is
                    the game's own behavior rather than something to guard. */}
                <Popover
                    onOpenChange={(open) => {
                        // Applied once, on close: the picker moves through every
                        // shade on the way, and each would be a code in the text.
                        if (open || !picked) return;
                        applyHex(picked);
                        setPicked(null);
                    }}
                >
                    <PopoverTrigger asChild>
                        <button
                            type="button"
                            aria-label={t("textField.anyOtherColor")}
                            title={t("textField.anyOtherColor")}
                            className="size-6 rounded border border-border transition-transform hover:scale-110"
                            style={{
                                background: picked ?? "conic-gradient(#f00,#ff0,#0f0,#0ff,#00f,#f0f,#f00)"
                            }}
                        />
                    </PopoverTrigger>
                    <PopoverContent align="start" className="w-[min(18rem,calc(100vw-1rem))]">
                        <ColorPicker
                            value={picked ?? "#5b8def"}
                            onChange={setPicked}
                            label={t("textField.anyOtherColor")}
                        />
                    </PopoverContent>
                </Popover>
                <span className="mx-1 h-5 w-px bg-border" />
                {Object.keys(mc.MOTD_STYLES).map((code) => (
                    <Button
                        key={code}
                        size="sm"
                        variant="ghost"
                        onClick={() => apply(code)}
                        title={
                            active.styles.includes(code)
                                ? t("textField.pressToRemove", { name: styleName(t, code) })
                                : styleName(t, code)
                        }
                        aria-label={styleName(t, code)}
                        aria-pressed={active.styles.includes(code)}
                        className={cn(
                            "h-6 px-2 text-xs",
                            active.styles.includes(code) && "bg-primary/15 text-foreground"
                        )}
                    >
                        {styleName(t, code)}
                    </Button>
                ))}
                <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => apply(mc.RESET)}
                    title={t("textField.resetTheFormattingFromHere")}
                    aria-label={t("textField.resetTheFormattingFromHere")}
                    className="h-6 px-2 text-xs"
                >
                    {t("textField.reset")}
                </Button>
            </div>

            <div className="relative">
                <textarea
                    ref={area}
                    value={shown}
                    onChange={(event) => {
                        edit(event.target.value);
                        // Where the caret is after the keystroke, which the list
                        // is worked out from; the select event is not sure to
                        // arrive before the next render.
                        setSelection({
                            start: event.target.selectionStart,
                            end: event.target.selectionEnd
                        });
                        setHighlight(0);
                        setDismissedAt(null);
                    }}
                    onKeyDown={(event) => {
                        if (suggesting) {
                            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                                event.preventDefault();
                                const step = event.key === "ArrowDown" ? 1 : -1;
                                setHighlight((current + step + offered.length) % offered.length);
                                return;
                            }
                            if (event.key === "Enter" || event.key === "Tab") {
                                event.preventDefault();
                                complete(current);
                                return;
                            }
                            if (event.key === "Escape") {
                                // The field's own Escape, not the dialog's around it.
                                event.preventDefault();
                                event.stopPropagation();
                                setDismissedAt(spot?.from ?? null);
                                return;
                            }
                        }
                        // Asked for again, the way an editor does it.
                        if (event.key === " " && event.ctrlKey) {
                            event.preventDefault();
                            setDismissedAt(null);
                            return;
                        }
                        if (singleLine && event.key === "Enter") event.preventDefault();
                    }}
                    onSelect={(event) =>
                        setSelection({
                            start: event.currentTarget.selectionStart,
                            end: event.currentTarget.selectionEnd
                        })
                    }
                    onBlur={() => setDismissedAt(spot?.from ?? null)}
                    onFocus={() => setDismissedAt(null)}
                    rows={rows}
                    placeholder={placeholder}
                    aria-label={raw ? t("textField.withCodes", { label }) : label}
                    role={inserts.length > 0 ? "combobox" : undefined}
                    aria-autocomplete={inserts.length > 0 ? "list" : undefined}
                    aria-expanded={inserts.length > 0 ? suggesting : undefined}
                    aria-controls={suggesting ? listId : undefined}
                    aria-activedescendant={suggesting ? `${listId}-${current}` : undefined}
                    spellCheck={false}
                    className="w-full resize-none rounded-md border border-border bg-surface px-3 py-2 font-mono text-sm hover:border-border-strong focus:border-border-strong"
                />
                {suggesting && (
                    <ul
                        id={listId}
                        role="listbox"
                        aria-label={t("textField.variables")}
                        className="absolute start-0 top-full z-50 mt-1 max-h-60 w-72 max-w-full overflow-y-auto overscroll-contain rounded-lg border border-border-strong bg-elevated p-1 shadow-popover"
                    >
                        {offered.map((option, index) => (
                            <li
                                key={option.text}
                                id={`${listId}-${index}`}
                                role="option"
                                aria-selected={index === current}
                                title={option.title}
                                // Chosen on the press rather than the click, so the
                                // field never loses the caret in between.
                                onMouseDown={(event) => {
                                    event.preventDefault();
                                    complete(index);
                                }}
                                onMouseEnter={() => setHighlight(index)}
                                className={cn(
                                    "flex cursor-pointer items-baseline justify-between gap-3 rounded px-2 py-1 text-xs",
                                    index === current && "bg-option-hover"
                                )}
                            >
                                <code className="shrink-0 font-mono text-foreground">
                                    {option.text}
                                </code>
                                <span className="truncate text-muted-foreground">
                                    {schemaText(option.label)}
                                </span>
                            </li>
                        ))}
                    </ul>
                )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs text-muted-foreground">{footnote}</span>
                <span className="flex items-center gap-1">
                    <Button
                        size="sm"
                        variant="ghost"
                        className="h-6 px-2 text-xs"
                        onClick={() => setRaw((current) => !current)}
                        title={
                            raw
                                ? t("textField.editTheTextAndLet")
                                : t("textField.editTheCodesYourself")
                        }
                    >
                        <Code2 className="size-3.5" />{" "}
                        {raw ? t("textField.formatted") : t("textField.codes")}
                    </Button>
                    {inserts.length > 0 && (
                        <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                                <Button
                                    size="sm"
                                    variant="ghost"
                                    className="h-6 px-2 text-xs"
                                    title={t("textField.putAWordPolarisFills")}
                                >
                                    <Plus className="size-3.5" /> {t("textField.variable")}
                                </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent
                                align="end"
                                className="max-h-[min(20rem,var(--radix-dropdown-menu-content-available-height))] overflow-y-auto"
                            >
                                {inserts.map((one) => (
                                    <DropdownMenuItem
                                        key={one.text}
                                        onSelect={() => insert(one.text)}
                                        title={one.title}
                                    >
                                        <span className="flex min-w-0 flex-col">
                                            <span>{schemaText(one.label)}</span>
                                            <code className="text-[11px] text-muted-foreground">
                                                {one.text}
                                            </code>
                                        </span>
                                    </DropdownMenuItem>
                                ))}
                                <p className="max-w-64 px-2 py-1.5 text-[11px] text-muted-foreground">
                                    {t("textField.fallbackHint")}
                                </p>
                            </DropdownMenuContent>
                        </DropdownMenu>
                    )}
                    {actions}
                </span>
            </div>
        </div>
    );
}
