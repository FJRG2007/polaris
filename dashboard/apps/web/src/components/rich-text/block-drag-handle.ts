/**
 * A grip beside the block under the pointer, to drag the whole block somewhere
 * else in the document.
 *
 * Dragging hands ProseMirror the block as a moved slice, so the drop, the drop
 * cursor and undo are the editor's own. A surface opts in (the notes editor):
 * the grip needs a gutter, which this widens on the editor it is added to and
 * on no other.
 */

import { Extension } from "@tiptap/core";
import type { EditorView } from "@tiptap/pm/view";
import { NodeSelection, Plugin, PluginKey } from "@tiptap/pm/state";

/** Room left of the text for the grip, and where the grip sits in it. */
const GUTTER = "1.75rem";
const GRIP_OFFSET = 24;

/** A six-dot grip, drawn as static markup: nothing here comes from the document. */
const GRIP = `<svg width="10" height="14" viewBox="0 0 10 14" fill="currentColor" aria-hidden="true">${[2, 7, 12]
    .map((y) => `<circle cx="2" cy="${y}" r="1.4"/><circle cx="8" cy="${y}" r="1.4"/>`)
    .join("")}</svg>`;

/** The top-level block at a point in the editor, as its start position. */
export function blockAt(view: EditorView, left: number, top: number): number | null {
    const found = view.posAtCoords({ left, top });
    if (!found) return null;
    const $pos = view.state.doc.resolve(found.pos);
    if ($pos.depth >= 1) return $pos.before(1);
    if (found.inside < 0) return null;
    const $inside = view.state.doc.resolve(found.inside);
    return $inside.depth >= 1 ? $inside.before(1) : found.inside;
}

export const BlockDragHandle = Extension.create<{ say: () => string }>({
    name: "polarisBlockDragHandle",

    addOptions() {
        return { say: () => "Drag to move" };
    },

    addProseMirrorPlugins() {
        const say = this.options.say;
        return [
            new Plugin({
                key: new PluginKey("polarisBlockDragHandle"),
                view(view) {
                    const host = view.dom.parentElement;
                    if (!host) return {};
                    const hostWasStatic = getComputedStyle(host).position === "static";
                    if (hostWasStatic) host.style.position = "relative";
                    const padding = view.dom.style.paddingInlineStart;
                    view.dom.style.paddingInlineStart = GUTTER;

                    const grip = document.createElement("div");
                    grip.draggable = true;
                    grip.contentEditable = "false";
                    grip.setAttribute("data-drag-handle", "");
                    grip.className =
                        "absolute z-10 hidden h-6 w-5 cursor-grab items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground active:cursor-grabbing";
                    grip.innerHTML = GRIP;
                    host.appendChild(grip);

                    let block: number | null = null;
                    const hide = () => {
                        grip.style.display = "none";
                        block = null;
                    };

                    const onMove = (event: MouseEvent) => {
                        if (event.target === grip || grip.contains(event.target as Node)) return;
                        if (!view.editable) return hide();
                        const box = view.dom.getBoundingClientRect();
                        // Probe just inside the text, so the gutter and the margin find the line beside them.
                        const left = Math.min(Math.max(event.clientX, box.left + GRIP_OFFSET + 8), box.right - 4);
                        const start = blockAt(view, left, event.clientY);
                        if (start === null) return hide();
                        const dom = view.nodeDOM(start);
                        if (!(dom instanceof HTMLElement)) return hide();
                        const rect = dom.getBoundingClientRect();
                        const frame = host.getBoundingClientRect();
                        const line = Math.min(rect.height, 24);
                        grip.style.top = `${rect.top - frame.top + host.scrollTop + (line - 24) / 2}px`;
                        grip.style.left = `${box.left - frame.left + 2}px`;
                        grip.style.display = "flex";
                        grip.title = say();
                        block = start;
                    };

                    const onDragStart = (event: DragEvent) => {
                        if (block === null || block >= view.state.doc.content.size) return;
                        const selection = NodeSelection.create(view.state.doc, block);
                        view.dispatch(view.state.tr.setSelection(selection));
                        const dom = view.nodeDOM(block);
                        if (event.dataTransfer) {
                            event.dataTransfer.effectAllowed = "move";
                            event.dataTransfer.setData("text/plain", selection.node.textContent);
                            if (dom instanceof HTMLElement) event.dataTransfer.setDragImage(dom, 0, 0);
                        }
                        view.dragging = { slice: selection.content(), move: true };
                    };

                    // The editor clears its drag on a drop inside it; a drop anywhere else
                    // ends on the grip, outside the editor's own listeners.
                    const onDragEnd = () => {
                        hide();
                        view.dragging = null;
                    };

                    host.addEventListener("mousemove", onMove);
                    host.addEventListener("mouseleave", hide);
                    view.dom.addEventListener("keydown", hide);
                    grip.addEventListener("dragstart", onDragStart);
                    grip.addEventListener("dragend", onDragEnd);

                    return {
                        destroy() {
                            host.removeEventListener("mousemove", onMove);
                            host.removeEventListener("mouseleave", hide);
                            view.dom.removeEventListener("keydown", hide);
                            grip.remove();
                            view.dom.style.paddingInlineStart = padding;
                            if (hostWasStatic) host.style.position = "";
                        }
                    };
                }
            })
        ];
    }
});
