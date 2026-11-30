/**
 * The command a message starts with, drawn as a chip while it is typed in the
 * rich editor - Chat's composer, a task's conversation - the way the Polar
 * composers draw it (`PromptInputTextarea`). Only a command the conversation
 * answers counts: `/online` where a game server is linked, `/polar` and
 * `/task` where apps are on.
 *
 * A decoration, not a node: the words stay text, so the caret, an accent
 * typed with a dead key, the IME and a copy all see `/name words` as they
 * were. The keys that treat it as one piece are `tokenKeyEdit`'s, shared with
 * the textareas.
 */

import { Extension } from "@tiptap/core";
import type { SlashCommand } from "./block-menu";
import type { Node as PmNode } from "@tiptap/pm/model";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import { SLASH_MARK_CLASS } from "@/components/slash/slash-command-chip";
import { hintText, leadingCommand, tokenKeyEdit, type CommandToken } from "@/lib/slash/command-token";

export const SLASH_TOKEN_KEY = new PluginKey("polarisSlashToken");

/** Where the command is in the document: its first block starts at 1. */
interface Found {
    readonly token: CommandToken;
    readonly text: string;
    /** Where the first block's words end. */
    readonly blockEnd: number;
    readonly hint: string | null;
}

function find(doc: PmNode, commands: readonly SlashCommand[]): Found | null {
    const first = doc.firstChild;
    // Inside code a slash is a path, as the menu reads it.
    if (!first || !first.isTextblock || first.type.spec.code) return null;
    // One character for anything that is not text, so offsets stay positions.
    const text = first.textBetween(0, first.content.size, undefined, "￼");
    const token = leadingCommand(text, (name) => commands.some((command) => command.name.toLowerCase() === name));
    if (!token) return null;
    const name = token.name.toLowerCase();
    const command = commands.find((entry) => entry.name.toLowerCase() === name);
    const hint = command?.hint && !token.rest.trim() ? hintText(command.hint) : null;
    return { token, text, blockEnd: 1 + first.content.size, hint };
}

export const SlashToken = Extension.create<{
    /** The conversation's commands, read on every change so they can arrive late. */
    commands: () => readonly SlashCommand[];
}>({
    name: "polarisSlashToken",

    addOptions() {
        return { commands: () => [] };
    },

    addProseMirrorPlugins() {
        const commands = this.options.commands;
        return [
            new Plugin({
                key: SLASH_TOKEN_KEY,
                props: {
                    decorations: (state) => {
                        const found = find(state.doc, commands());
                        if (!found) return null;
                        const marks = [
                            Decoration.inline(1, 1 + found.token.end, {
                                class: `${SLASH_MARK_CLASS} px-0.5 font-mono`,
                                "data-slash-command": ""
                            })
                        ];
                        if (found.hint) {
                            const hint = found.hint;
                            const spaced = found.text.endsWith(" ");
                            marks.push(
                                Decoration.widget(
                                    found.blockEnd,
                                    () => {
                                        const span = document.createElement("span");
                                        span.className = "pointer-events-none select-none text-foreground-subtle";
                                        span.setAttribute("aria-hidden", "true");
                                        span.setAttribute("data-slash-hint", "");
                                        span.textContent = spaced ? hint : ` ${hint}`;
                                        return span;
                                    },
                                    { side: 1, ignoreSelection: true, key: `hint:${hint}:${spaced}` }
                                )
                            );
                        }
                        return DecorationSet.create(state.doc, marks);
                    },
                    handleKeyDown: (view, event) => {
                        if (event.isComposing || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) {
                            return false;
                        }
                        const found = find(view.state.doc, commands());
                        if (!found) return false;
                        const { from, to } = view.state.selection;
                        // Only inside the first block: offsets there are positions less one.
                        if (from < 1 || to > found.blockEnd) return false;
                        const rtl = getComputedStyle(view.dom).direction === "rtl";
                        const edit = tokenKeyEdit(found.text, found.token, event.key, from - 1, to - 1, rtl);
                        if (!edit) return false;
                        let tr = view.state.tr;
                        const removed = found.text.length - edit.value.length;
                        if (removed > 0) tr = tr.delete(1, 1 + removed);
                        tr = tr.setSelection(TextSelection.create(tr.doc, 1 + edit.caret));
                        view.dispatch(tr.scrollIntoView());
                        return true;
                    }
                }
            })
        ];
    }
});
