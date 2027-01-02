/**
 * The whole file small beside the editor, with the part on screen marked:
 * pressed, it goes there; dragged, it scrolls. Drawn only where there is room
 * for it and the file is longer than the screen. An aid for the pointer, so
 * hidden from a screen reader, which has the lines themselves.
 */

import * as view from "@codemirror/view";
import type { Extension } from "@codemirror/state";
import * as language from "@codemirror/language";
import * as frame from "@/lib/polar/workbench/minimap-frame";
import { highlightTree, tagHighlighter, tags } from "@lezer/highlight";

const WIDTH = 80;
/** A narrower editor keeps its width for the code. */
const MIN_EDITOR = 640;
/** Past this much text on the map, it is drawn without its colors. */
const COLORED_MAX = 200_000;

/** Each token by the variable its color is kept in, as the editor colors it. */
const COLORS = tagHighlighter([
    { tag: [tags.comment, tags.quote], class: "code-comment" },
    { tag: [tags.keyword, tags.bool, tags.null, tags.self, tags.modifier], class: "code-keyword" },
    { tag: [tags.string, tags.regexp, tags.special(tags.string)], class: "code-string" },
    { tag: [tags.number, tags.link, tags.url, tags.atom], class: "code-number" },
    {
        tag: [
            tags.function(tags.variableName),
            tags.function(tags.propertyName),
            tags.function(tags.definition(tags.variableName)),
            tags.heading,
            tags.tagName
        ],
        class: "code-function"
    },
    { tag: [tags.typeName, tags.className, tags.namespace], class: "code-type" },
    {
        tag: [tags.propertyName, tags.attributeName, tags.definition(tags.propertyName)],
        class: "code-attr"
    }
]);

const THEME = view.EditorView.baseTheme({
    "&.cm-mapped > .cm-scroller": { marginInlineEnd: `${WIDTH}px` },
    ".cm-map": {
        position: "absolute",
        insetBlock: "0",
        insetInlineEnd: "0",
        width: `${WIDTH}px`,
        cursor: "default",
        touchAction: "none",
        borderInlineStart: "1px solid hsl(var(--border))"
    },
    "&:not(.cm-mapped) > .cm-map": { display: "none" }
});

interface Seen {
    readonly fits: boolean;
    readonly height: number;
    readonly from: number;
    readonly to: number;
}

const plugin = view.ViewPlugin.fromClass(
    class {
        readonly canvas = document.createElement("canvas");
        readonly themed: MutationObserver;
        seen: Seen = { fits: false, height: 0, from: 1, to: 1 };
        held: { y: number; line: number } | null = null;

        constructor(readonly editor: view.EditorView) {
            this.canvas.className = "cm-map";
            this.canvas.setAttribute("aria-hidden", "true");
            this.canvas.onpointerdown = (event) => this.press(event);
            this.canvas.onpointermove = (event) => this.drag(event);
            this.canvas.onpointerup = this.canvas.onpointercancel = () => (this.held = null);
            // Turned over the map, the wheel scrolls the file as anywhere else.
            this.canvas.onwheel = (event) => {
                event.preventDefault();
                const unit = event.deltaMode === 1 ? editor.defaultLineHeight : 1;
                editor.scrollDOM.scrollTop += event.deltaY * unit;
            };
            editor.dom.append(this.canvas);
            editor.scrollDOM.addEventListener("scroll", this.plan, { passive: true });
            this.themed = new MutationObserver(this.plan);
            this.themed.observe(document.documentElement, {
                attributes: true,
                attributeFilter: ["class", "style", "data-theme", "data-code-theme"]
            });
            this.plan();
        }

        update(change: view.ViewUpdate) {
            if (
                change.docChanged ||
                change.geometryChanged ||
                language.syntaxTree(change.startState) !== language.syntaxTree(change.state)
            )
                this.plan();
        }

        destroy() {
            this.themed.disconnect();
            this.editor.scrollDOM.removeEventListener("scroll", this.plan);
            this.editor.dom.classList.remove("cm-mapped");
            this.canvas.remove();
        }

        /** Once per frame, however many things ask for it. */
        readonly plan = () =>
            this.editor.requestMeasure<Seen>({
                key: this,
                read: (editor) => {
                    const { scrollDOM: scroller, state } = editor;
                    const top = scroller.scrollTop - editor.documentPadding.top;
                    const lineOf = (height: number) =>
                        state.doc.lineAt(editor.lineBlockAtHeight(Math.max(0, height)).from).number;
                    return {
                        fits:
                            editor.dom.clientWidth >= MIN_EDITOR &&
                            scroller.scrollHeight > scroller.clientHeight + 1,
                        height: editor.dom.clientHeight,
                        from: lineOf(top),
                        to: lineOf(top + scroller.clientHeight)
                    };
                },
                write: (seen, editor) => {
                    this.seen = seen;
                    editor.dom.classList.toggle("cm-mapped", seen.fits);
                    if (seen.fits) this.draw();
                }
            });

        draw() {
            const { canvas, editor, seen } = this;
            const { doc } = editor.state;
            const scale = window.devicePixelRatio || 1;
            canvas.width = WIDTH * scale;
            canvas.height = seen.height * scale;
            canvas.style.height = `${seen.height}px`;
            const paint = canvas.getContext("2d");
            if (!paint) return;
            paint.scale(scale, scale);
            const style = getComputedStyle(editor.dom);
            const known = new Map<string, string>();
            const color = (name: string) => {
                const have = known.get(name);
                if (have) return have;
                const made = `hsl(${style.getPropertyValue(`--${name}`).trim() || "0 0% 50%"})`;
                known.set(name, made);
                return made;
            };
            const { first, count } = frame.mapFrame(doc.lines, seen, seen.height);
            const last = first + count - 1;

            paint.fillStyle = color("foreground");
            paint.globalAlpha = 0.1;
            paint.fillRect(
                0,
                (seen.from - first) * frame.ROW,
                WIDTH,
                (seen.to - seen.from + 1) * frame.ROW
            );

            paint.globalAlpha = 0.6;
            const runs = (number: number, text: string, from: number, to: number) => {
                for (const run of frame.inkOf(text, from, to, WIDTH - 4))
                    paint.fillRect(
                        4 + run.from,
                        (number - first) * frame.ROW,
                        run.to - run.from,
                        frame.ROW - 0.5
                    );
            };
            paint.fillStyle = color("muted-foreground");
            for (let number = first; number <= last; number += 1) {
                const { text } = doc.line(number);
                runs(number, text, 0, text.length);
            }
            const start = doc.line(first).from;
            const end = doc.line(last).to;
            if (end - start > COLORED_MAX) return;
            highlightTree(
                language.syntaxTree(editor.state),
                COLORS,
                (from, to, name) => {
                    // The innermost of several, and the token's own first line:
                    // the rest of a long comment is drawn line by line.
                    paint.fillStyle = color(name.split(" ").at(-1)!);
                    for (let at = from; at < to; ) {
                        const line = doc.lineAt(at);
                        runs(line.number, line.text, at - line.from, Math.min(to, line.to) - line.from);
                        at = line.to + 1;
                    }
                },
                start,
                end
            );
        }

        press(event: PointerEvent) {
            if (event.button !== 0) return;
            event.preventDefault();
            const { doc } = this.editor.state;
            const y = event.offsetY;
            const { first } = frame.mapFrame(doc.lines, this.seen, this.seen.height);
            const line = first + Math.floor(y / frame.ROW);
            const within = line >= this.seen.from && line <= this.seen.to;
            this.held = { y, line: within ? (this.seen.from + this.seen.to) / 2 : line };
            this.canvas.setPointerCapture(event.pointerId);
            // Held by the marked part, it stays where it is until it is moved.
            if (!within) this.show(line);
        }

        drag(event: PointerEvent) {
            if (!this.held) return;
            const { doc } = this.editor.state;
            const pace = frame.dragPace(doc.lines, this.seen, this.seen.height);
            this.show(this.held.line + ((event.offsetY - this.held.y) / frame.ROW) * pace);
        }

        show(wanted: number) {
            const { doc } = this.editor.state;
            const line = doc.line(Math.min(doc.lines, Math.max(1, Math.round(wanted))));
            this.editor.dispatch({
                effects: view.EditorView.scrollIntoView(line.from, { y: "center" })
            });
        }
    }
);

export const minimap: Extension = [THEME, plugin];
