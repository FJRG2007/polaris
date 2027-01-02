"use client";

/**
 * A code editor: undo, indentation, several cursors, bracket matching, folding,
 * find and replace, and the colors of the page's code theme. Loaded on its own
 * (`next/dynamic`), since only a file being edited needs it.
 *
 * The text belongs to the editor while it is open: `value` replaces it only
 * when it differs from what the editor last said, so typing never waits on a
 * render.
 */

import { cn } from "@polaris/ui";
import { tags } from "@lezer/highlight";
import * as view from "@codemirror/view";
import * as search from "@codemirror/search";
import * as commands from "@codemirror/commands";
import * as language from "@codemirror/language";
import { goToNextChunk, goToPreviousChunk, unifiedMergeView } from "@codemirror/merge";
import { languages } from "@codemirror/language-data";
import { minimap } from "@/components/code-minimap";
import { conflicts } from "@/components/code-conflicts";
import { useEffect, useLayoutEffect, useRef } from "react";
import { closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete";
import { Compartment, EditorSelection, EditorState, type Extension } from "@codemirror/state";

export interface CodeSelection {
    /** Lines counted from 1. */
    readonly from: number;
    readonly to: number;
    readonly text: string;
}

const color = (name: string) => `hsl(var(--${name}))`;

const HIGHLIGHT = language.HighlightStyle.define([
    { tag: [tags.comment, tags.quote], color: color("code-comment"), fontStyle: "italic" },
    {
        tag: [tags.keyword, tags.bool, tags.null, tags.self, tags.modifier],
        color: color("code-keyword")
    },
    { tag: [tags.string, tags.regexp, tags.special(tags.string)], color: color("code-string") },
    { tag: [tags.number, tags.link, tags.url, tags.atom], color: color("code-number") },
    {
        tag: [
            tags.function(tags.variableName),
            tags.function(tags.propertyName),
            tags.function(tags.definition(tags.variableName)),
            tags.heading,
            tags.tagName
        ],
        color: color("code-function")
    },
    { tag: [tags.typeName, tags.className, tags.namespace], color: color("code-type") },
    {
        tag: [tags.propertyName, tags.attributeName, tags.definition(tags.propertyName)],
        color: color("code-attr")
    },
    { tag: [tags.meta, tags.punctuation, tags.operator], color: color("muted-foreground") },
    { tag: tags.strong, fontWeight: "600" },
    { tag: tags.emphasis, fontStyle: "italic" },
    { tag: tags.strikethrough, textDecoration: "line-through" }
]);

const THEME = view.EditorView.theme({
    "&": {
        height: "100%",
        fontSize: "12px",
        color: color("foreground"),
        backgroundColor: "transparent"
    },
    "&.cm-focused": { outline: "none" },
    ".cm-scroller": {
        fontFamily: "var(--font-mono, ui-monospace, monospace)",
        lineHeight: "1.625",
        overscrollBehavior: "contain"
    },
    ".cm-content": { padding: "8px 0", caretColor: color("foreground") },
    ".cm-line": { padding: "0 16px 0 8px" },
    ".cm-gutters": {
        backgroundColor: "transparent",
        color: color("muted-foreground"),
        border: "none"
    },
    ".cm-blame .cm-gutterElement": {
        width: "18ch",
        overflow: "hidden",
        whiteSpace: "nowrap",
        textOverflow: "ellipsis",
        padding: "0 8px",
        cursor: "pointer",
        opacity: "0.7"
    },
    ".cm-lineNumbers .cm-gutterElement": { minWidth: "44px", padding: "0 8px 0 12px" },
    ".cm-activeLine, .cm-activeLineGutter": { backgroundColor: "hsl(var(--foreground) / 0.04)" },
    ".cm-activeLineGutter": { color: color("foreground") },
    ".cm-cursor, .cm-dropCursor": { borderLeftColor: color("foreground") },
    "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground":
        {
            backgroundColor: "hsl(var(--primary) / 0.28)"
        },
    ".cm-selectionMatch": { backgroundColor: "hsl(var(--primary) / 0.14)" },
    ".cm-searchMatch": { backgroundColor: "hsl(var(--warning) / 0.3)", borderRadius: "2px" },
    ".cm-searchMatch-selected": { backgroundColor: "hsl(var(--warning) / 0.6)" },
    "&.cm-focused .cm-matchingBracket": {
        backgroundColor: "hsl(var(--foreground) / 0.14)",
        outline: "none"
    },
    ".cm-foldPlaceholder": {
        backgroundColor: "hsl(var(--foreground) / 0.08)",
        border: "none",
        color: color("muted-foreground")
    },
    ".cm-changedLine, &.cm-merge-b .cm-changedLine": {
        backgroundColor: "var(--code-diff-add, hsl(var(--success) / 0.14))"
    },
    ".cm-deletedChunk": { backgroundColor: "var(--code-diff-remove, hsl(var(--danger) / 0.14))" },
    "&.cm-merge-b .cm-changedText": { background: "hsl(var(--success) / 0.28)" },
    ".cm-deletedChunk .cm-deletedText": { background: "hsl(var(--danger) / 0.28)" },
    ".cm-revert": {
        padding: "0 6px",
        borderRadius: "4px",
        fontFamily: "var(--font-sans, sans-serif)",
        color: color("muted-foreground"),
        backgroundColor: color("card"),
        cursor: "pointer"
    },
    ".cm-revert:hover": { color: color("foreground") },
    ".cm-panels": { backgroundColor: color("muted"), color: color("foreground") },
    ".cm-panels-top": { borderBottom: `1px solid ${color("border")}` },
    ".cm-panel.cm-search": { padding: "6px 32px 6px 8px", fontSize: "12px" },
    ".cm-textfield": {
        backgroundColor: color("background"),
        border: `1px solid ${color("border")}`,
        borderRadius: "6px",
        color: color("foreground")
    },
    ".cm-button": {
        backgroundColor: "hsl(var(--foreground) / 0.08)",
        backgroundImage: "none",
        border: "none",
        borderRadius: "6px",
        color: color("foreground")
    }
});

/** What a file's own first indented line uses, so new lines match it. */
function indentOf(text: string): string {
    const found = /^(\t+| {2,8})\S/m.exec(text)?.[1];
    if (!found) return "    ";
    return found.startsWith("\t")
        ? "\t"
        : found.length >= 4 && found.length % 4 === 0
          ? "    "
          : "  ";
}

export interface CodeEditorProps {
    value: string;
    onChange: (value: string) => void;
    onSave: () => void;
    /** The lines selected, or null when nothing is. */
    onSelect?: (selection: CodeSelection | null) => void;
    fileName: string;
    ariaLabel: string;
    readOnly?: boolean;
    wrap?: boolean;
    /** Vim's keys and modes; its `:w` is the save. */
    vim?: boolean;
    /** The whole file small at the side, where there is room for it. */
    map?: boolean;
    /** What the text is compared with, drawn among its lines; null for no comparison. */
    original?: string | null;
    /** The button on each change that puts the original lines back. */
    revertLabel?: string;
    /** A line to show, asked again with a new `turn`. */
    goTo?: { readonly line: number; readonly turn: number } | null;
    /** The next or previous change of the comparison, asked again with a new `turn`. */
    chunk?: { readonly step: 1 | -1; readonly turn: number } | null;
    /** The words the find panel uses, in the reader's language. */
    phrases?: Record<string, string>;
    /** A note before each line, in line order; null for none. */
    blame?: readonly string[] | null;
    /** The note of a line was pressed. */
    onBlame?: (line: number) => void;
    /** F12 or Shift+F12 on a word, or the same asked again with a new `turn`. */
    onLookUp?: (word: string, line: number, want: "definition" | "references") => void;
    lookUp?: { readonly want: "definition" | "references"; readonly turn: number } | null;
    /** The line the cursor is on, as it moves. */
    onLine?: (line: number) => void;
    className?: string;
}

/** The word under the cursor, handed on; false when there is none. */
function askedAbout(
    made: view.EditorView,
    want: "definition" | "references",
    found: CodeEditorProps["onLookUp"]
): boolean {
    const { head } = made.state.selection.main;
    const word = made.state.wordAt(head);
    if (!found || !word) return false;
    found(made.state.sliceDoc(word.from, word.to), made.state.doc.lineAt(head).number, want);
    return true;
}

class Note extends view.GutterMarker {
    constructor(readonly text: string) {
        super();
    }
    override eq(other: Note): boolean {
        return other.text === this.text;
    }
    override toDOM(): Node {
        return document.createTextNode(this.text);
    }
}

function noted(
    notes: readonly string[] | null | undefined,
    pressed: (line: number) => void
): Extension {
    if (!notes) return [];
    return view.gutter({
        class: "cm-blame",
        lineMarker: (made, line) => {
            const text = notes[made.state.doc.lineAt(line.from).number - 1];
            return text ? new Note(text) : null;
        },
        domEventHandlers: {
            click: (made, line) => {
                pressed(made.state.doc.lineAt(line.from).number);
                return true;
            }
        }
    });
}

/** The text with what changed since `original` marked in it. */
function compared(original: string | null | undefined, revertLabel: string | undefined): Extension {
    if (original === null || original === undefined) return [];
    return unifiedMergeView({
        original,
        syntaxHighlightDeletions: true,
        mergeControls: (type, action) => {
            const button = document.createElement("button");
            button.type = "button";
            if (type === "accept" || !revertLabel) button.hidden = true;
            button.className = "cm-revert";
            button.textContent = revertLabel ?? "";
            button.onmousedown = action;
            return button;
        }
    });
}

/** What saves each open editor, for Vim's `:w`, which is one command for all. */
const saves = new WeakMap<view.EditorView, () => void>();

/** Vim's keys, loaded the first time somebody turns them on. */
async function vimKeys(): Promise<Extension> {
    const { Vim, vim } = await import("@replit/codemirror-vim");
    Vim.defineEx("write", "w", (made: { cm6: view.EditorView }) => saves.get(made.cm6)?.());
    return vim({ status: true });
}

export default function CodeEditor(props: CodeEditorProps) {
    const {
        value,
        fileName,
        ariaLabel,
        readOnly = false,
        wrap = false,
        vim = false,
        map = false,
        original,
        revertLabel,
        goTo,
        chunk,
        phrases,
        blame,
        lookUp,
        className
    } = props;
    const host = useRef<HTMLDivElement>(null);
    const editor = useRef<view.EditorView | null>(null);
    const said = useRef(value);
    const latest = useRef(props);
    latest.current = props;
    const parts = useRef({
        language: new Compartment(),
        readOnly: new Compartment(),
        wrap: new Compartment(),
        vim: new Compartment(),
        map: new Compartment(),
        compare: new Compartment(),
        blame: new Compartment()
    });
    const locked = (on: boolean): Extension => [
        EditorState.readOnly.of(on),
        view.EditorView.editable.of(!on)
    ];

    useLayoutEffect(() => {
        if (!host.current) return;
        const {
            language: grammar,
            readOnly: lock,
            wrap: wrapping,
            vim: modal,
            map: small,
            compare,
            blame: notes
        } = parts.current;
        const extensions: Extension[] = [
            // Before every other key, which Vim's own take the place of.
            modal.of([]),
            view.keymap.of([
                {
                    key: "Mod-s",
                    preventDefault: true,
                    run: () => {
                        latest.current.onSave();
                        return true;
                    }
                },
                {
                    key: "F12",
                    run: (made) => askedAbout(made, "definition", latest.current.onLookUp),
                    shift: (made) => askedAbout(made, "references", latest.current.onLookUp)
                },
                // The changes of a comparison; without one these do nothing.
                { key: "F7", run: goToNextChunk, shift: goToPreviousChunk },
                ...closeBracketsKeymap,
                ...search.searchKeymap,
                ...commands.historyKeymap,
                ...language.foldKeymap,
                // Tab indents; Escape then Tab leaves, as the library offers it.
                commands.indentWithTab,
                ...commands.defaultKeymap
            ]),
            notes.of(noted(latest.current.blame, (line) => latest.current.onBlame?.(line))),
            view.lineNumbers(),
            language.foldGutter(),
            view.highlightActiveLine(),
            view.highlightActiveLineGutter(),
            view.highlightSpecialChars(),
            view.drawSelection(),
            view.dropCursor(),
            view.rectangularSelection(),
            view.crosshairCursor(),
            commands.history(),
            closeBrackets(),
            language.bracketMatching(),
            language.indentOnInput(),
            language.indentUnit.of(indentOf(latest.current.value)),
            language.syntaxHighlighting(HIGHLIGHT),
            search.search({ top: true }),
            search.highlightSelectionMatches(),
            EditorState.allowMultipleSelections.of(true),
            // Any other character that ends a line is kept as it is in the file.
            EditorState.lineSeparator.of("\n"),
            EditorState.phrases.of(phrases ?? {}),
            view.EditorView.contentAttributes.of({ "aria-label": ariaLabel }),
            grammar.of([]),
            lock.of(locked(latest.current.readOnly ?? false)),
            wrapping.of(latest.current.wrap ? view.EditorView.lineWrapping : []),
            compare.of(compared(latest.current.original, latest.current.revertLabel)),
            conflicts,
            small.of(latest.current.map ? minimap : []),
            THEME,
            view.EditorView.updateListener.of((update) => {
                if (update.docChanged) {
                    said.current = update.state.doc.toString();
                    latest.current.onChange(said.current);
                }
                if (update.selectionSet || update.docChanged) {
                    latest.current.onLine?.(
                        update.state.doc.lineAt(update.state.selection.main.head).number
                    );
                    const { main } = update.state.selection;
                    latest.current.onSelect?.(
                        main.empty
                            ? null
                            : {
                                  from: update.state.doc.lineAt(main.from).number,
                                  to: update.state.doc.lineAt(main.to).number,
                                  text: update.state.sliceDoc(main.from, main.to)
                              }
                    );
                }
            })
        ];
        said.current = latest.current.value;
        const made = new view.EditorView({
            parent: host.current,
            state: EditorState.create({ doc: said.current, extensions })
        });
        editor.current = made;
        return () => {
            editor.current = null;
            made.destroy();
        };
        // One editor per file: a new file is a new key where this is drawn.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => {
        const made = editor.current;
        if (!made || value === said.current) return;
        said.current = value;
        // Only what differs, so the cursor and the scroll stay where they are.
        const old = made.state.doc.toString();
        const shorter = Math.min(old.length, value.length);
        let from = 0;
        while (from < shorter && old[from] === value[from]) from += 1;
        let same = 0;
        while (same < shorter - from && old.at(-1 - same) === value.at(-1 - same)) same += 1;
        made.dispatch({
            changes: { from, to: old.length - same, insert: value.slice(from, value.length - same) }
        });
    }, [value]);

    useEffect(() => {
        let gone = false;
        const found = language.LanguageDescription.matchFilename(languages, fileName);
        found?.load().then(
            (support) => {
                if (!gone)
                    editor.current?.dispatch({
                        effects: parts.current.language.reconfigure(support)
                    });
            },
            // Without its grammar the file is still a file.
            () => undefined
        );
        return () => {
            gone = true;
        };
    }, [fileName]);

    useEffect(() => {
        const made = editor.current;
        if (!made) return;
        if (!vim) return made.dispatch({ effects: parts.current.vim.reconfigure([]) });
        let gone = false;
        saves.set(made, () => latest.current.onSave());
        void vimKeys().then(
            (keys) => {
                if (!gone) made.dispatch({ effects: parts.current.vim.reconfigure(keys) });
            },
            // Without it the editor keeps its usual keys.
            () => undefined
        );
        return () => {
            gone = true;
        };
    }, [vim]);
    useEffect(() => {
        editor.current?.dispatch({ effects: parts.current.readOnly.reconfigure(locked(readOnly)) });
    }, [readOnly]);
    useEffect(() => {
        editor.current?.dispatch({
            effects: parts.current.wrap.reconfigure(wrap ? view.EditorView.lineWrapping : [])
        });
    }, [wrap]);
    useEffect(() => {
        editor.current?.dispatch({ effects: parts.current.map.reconfigure(map ? minimap : []) });
    }, [map]);

    useEffect(() => {
        const made = editor.current;
        if (made && lookUp) askedAbout(made, lookUp.want, latest.current.onLookUp);
    }, [lookUp]);

    useEffect(() => {
        editor.current?.dispatch({
            effects: parts.current.blame.reconfigure(
                noted(blame, (line) => latest.current.onBlame?.(line))
            )
        });
    }, [blame]);

    useEffect(() => {
        editor.current?.dispatch({
            effects: parts.current.compare.reconfigure(compared(original, revertLabel))
        });
    }, [original, revertLabel]);

    useEffect(() => {
        const made = editor.current;
        if (!made || !goTo) return;
        const line = made.state.doc.line(Math.min(Math.max(1, goTo.line), made.state.doc.lines));
        made.dispatch({
            selection: EditorSelection.cursor(line.from),
            effects: view.EditorView.scrollIntoView(line.from, { y: "center" })
        });
        made.focus();
    }, [goTo]);

    useEffect(() => {
        const made = editor.current;
        if (!made || !chunk) return;
        (chunk.step === 1 ? goToNextChunk : goToPreviousChunk)(made);
        made.focus();
    }, [chunk]);

    return <div ref={host} dir="ltr" className={cn("min-h-0 flex-1 overflow-hidden", className)} />;
}
