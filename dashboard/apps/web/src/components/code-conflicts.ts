/** A merge conflict's sides painted in the editor, and F8 from one to the next. */

import * as view from "@codemirror/view";
import * as marks from "@/lib/polar/workbench/conflict-marks";
import { EditorSelection, RangeSetBuilder, type Extension } from "@codemirror/state";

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
    view.keymap.of([
        { key: "F8", run: (editor) => go(editor, 1), shift: (editor) => go(editor, -1) }
    ])
];
