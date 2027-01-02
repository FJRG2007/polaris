/** A merge conflict's sides painted in the editor, and F8 from one to the next. */

import * as view from "@codemirror/view";
import * as marks from "@/lib/polar/workbench/conflict-marks";
import {
    EditorSelection,
    RangeSetBuilder,
    StateField,
    type EditorState,
    type Extension
} from "@codemirror/state";

const SHADES: Record<marks.ConflictPart, string> = {
    marker: "hsl(var(--muted))",
    current: "hsl(var(--success) / 0.14)",
    ancestor: "hsl(var(--warning) / 0.14)",
    incoming: "hsl(var(--primary) / 0.14)"
};

function painted(editor: view.EditorView): view.DecorationSet {
    const builder = new RangeSetBuilder<view.Decoration>();
    const text = editor.state.doc.toString();
    // Most files hold none, and are not split into lines to find that out.
    if (!text.includes("<<<<<<<")) return builder.finish();
    for (const { line, part } of marks.conflictsIn(text).lines) {
        const from = editor.state.doc.line(line).from;
        builder.add(
            from,
            from,
            view.Decoration.line({ attributes: { style: `background-color: ${SHADES[part]}` } })
        );
    }
    return builder.finish();
}

const highlighting = view.ViewPlugin.fromClass(
    class {
        decorations: view.DecorationSet;
        constructor(editor: view.EditorView) {
            this.decorations = painted(editor);
        }
        update(change: view.ViewUpdate) {
            if (change.docChanged) this.decorations = painted(change.view);
        }
    },
    { decorations: (plugin) => plugin.decorations }
);

const CHOICES: readonly (readonly [marks.ConflictChoice, string])[] = [
    ["current", "Accept current"],
    ["incoming", "Accept incoming"],
    ["both", "Accept both"]
];

/** The choices above one conflict. */
class Accept extends view.WidgetType {
    constructor(readonly start: number) {
        super();
    }
    override eq(other: Accept): boolean {
        return other.start === this.start;
    }
    override toDOM(editor: view.EditorView): HTMLElement {
        const row = document.createElement("div");
        row.className = "flex flex-wrap gap-1 px-1 py-0.5";
        for (const [choice, words] of CHOICES) {
            const button = document.createElement("button");
            button.type = "button";
            button.textContent = editor.state.phrase(words);
            button.className =
                "min-h-6 rounded border border-border bg-muted px-2 font-sans text-xs text-foreground hover:bg-foreground/10 [@media(pointer:coarse)]:min-h-11";
            button.addEventListener("click", () => {
                if (editor.state.readOnly) return;
                const doc = editor.state.doc;
                const found = marks.acceptedConflict(doc.toString(), this.start, choice);
                if (!found) return;
                const end = doc.line(found.to).to;
                // With nothing kept, the line break after the block goes too.
                const drop = found.lines.length === 0 && end < doc.length ? 1 : 0;
                editor.dispatch({
                    changes: {
                        from: doc.line(found.from).from,
                        to: end + drop,
                        insert: found.lines.join("\n")
                    },
                    userEvent: "input.conflict"
                });
                editor.focus();
            });
            row.append(button);
        }
        return row;
    }
    override ignoreEvent(): boolean {
        return true;
    }
}

function offered(state: EditorState): view.DecorationSet {
    const builder = new RangeSetBuilder<view.Decoration>();
    const text = state.doc.toString();
    if (state.readOnly || !text.includes("<<<<<<<")) return builder.finish();
    for (const start of marks.conflictsIn(text).starts) {
        const from = state.doc.line(start).from;
        builder.add(
            from,
            from,
            view.Decoration.widget({ widget: new Accept(start), block: true, side: -1 })
        );
    }
    return builder.finish();
}

const choices = StateField.define<view.DecorationSet>({
    create: offered,
    update: (now, change) =>
        change.docChanged || change.startState.readOnly !== change.state.readOnly
            ? offered(change.state)
            : now,
    provide: (field) => view.EditorView.decorations.from(field)
});

function go(editor: view.EditorView, way: 1 | -1): boolean {
    const doc = editor.state.doc;
    const at = doc.lineAt(editor.state.selection.main.head).number;
    const line = marks.nextConflict(marks.conflictsIn(doc.toString()).starts, at, way);
    if (line === null) return false;
    const from = doc.line(line).from;
    editor.dispatch({
        selection: EditorSelection.cursor(from),
        effects: view.EditorView.scrollIntoView(from, { y: "center" })
    });
    return true;
}

export const conflicts: Extension = [
    highlighting,
    choices,
    view.keymap.of([
        { key: "F8", run: (editor) => go(editor, 1), shift: (editor) => go(editor, -1) }
    ])
];
