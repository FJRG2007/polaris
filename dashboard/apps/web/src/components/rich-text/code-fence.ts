/**
 * The fences around a code block, typed or pasted, and never left in its code.
 *
 * Opening a block was handled and closing one was not: ```powershell, Enter,
 * the code, Enter and ``` left the three closing backticks inside the block as
 * code, and ```powershell``` on one line stayed a line of backticks. Discord,
 * Slack and GitHub all treat the fence as the edge of the block, and so does
 * this:
 *
 * - The closing fence, typed at the end of the block - on a line of its own or
 *   straight after the code - is taken out and the caret moves to a line after
 *   the block.
 * - A line that is a whole fenced block, ```code```, becomes that block. When
 *   what is between the fences is only a language, it is an empty block in that
 *   language with the caret inside, which is what ```powershell``` means.
 * - A fenced snippet pasted into a block that is already open keeps only its
 *   code, and gives the block its language if it had none.
 *
 * Both typed cases are settled from the document, the same way the inline
 * shortcuts are (`composed-shortcuts.ts`), so a backtick that arrives from a
 * dead key closes the block exactly like one typed on an English keyboard. A
 * fence typed anywhere but the end of the block, and one that came in with a
 * paste, is code and stays.
 */

import { typedRanges } from "./composed-shortcuts";
import { languageForToken } from "@/lib/code-language";
import type { Node as ProseNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state";

/** A block's text ending in a fence that is not part of a longer run of backticks. */
const CLOSING = /(^|[^`])```$/;

/** A line that is a whole fenced block. */
const INLINE = /^```([^`\n]+)```$/;

/** A pasted snippet that is a single fenced block, its language and its code. */
const PASTED = /^\s*```([\w+#-]*)[ \t]*\r?\n([\s\S]*?)\r?\n```\s*$/;

const key = new PluginKey("codeFence");

/** The paragraph after the block at `after`, reusing an empty one already
 *  there, with the caret in it. */
function caretAfter(tr: Transaction, after: number): Transaction {
    const next = tr.doc.nodeAt(after);
    if (!(next?.type.name === "paragraph" && next.content.size === 0))
        tr.insert(after, tr.doc.type.schema.nodes.paragraph!.create());
    return tr.setSelection(TextSelection.create(tr.doc, after + 1));
}

/** Whether `node` holds nothing but text - a mention or a line break inside it
 *  is not a fence somebody typed. */
function plainText(node: ProseNode): boolean {
    let plain = true;
    node.forEach((child) => (plain &&= child.isText));
    return plain;
}

/** The fence just typed at the end of a code block, taken out and stepped past. */
function closeFence(state: EditorState, head: number): Transaction | null {
    const $head = state.doc.resolve(head);
    const block = $head.parent;
    if (!block.type.spec.code || head !== $head.end()) return null;
    const text = block.textContent;
    if (!CLOSING.test(text)) return null;
    const before = text.slice(0, -3);
    const tr = state.tr.setMeta(key, true);
    if (!before) {
        // Nothing was written between the fences: there is no block to close.
        tr.delete(head - 3, head).setNodeMarkup($head.before(), state.schema.nodes.paragraph);
        return tr.scrollIntoView();
    }
    // A fence on a line of its own takes its line with it.
    tr.delete(head - (before.endsWith("\n") ? 4 : 3), head);
    return caretAfter(tr, tr.mapping.map($head.after())).scrollIntoView();
}

/** A line that is a whole fenced block, turned into that block. */
function openInline(state: EditorState, head: number): Transaction | null {
    const $head = state.doc.resolve(head);
    const line = $head.parent;
    if (line.type.name !== "paragraph" || head !== $head.end() || !plainText(line)) return null;
    const match = INLINE.exec(line.textContent);
    const inner = match?.[1]!.trim();
    if (!inner) return null;
    const { codeBlock, paragraph } = state.schema.nodes;
    const parent = $head.node(-1);
    const index = $head.index(-1);
    if (!codeBlock || !paragraph || !parent.canReplaceWith(index, index + 1, codeBlock)) return null;
    const from = $head.before();
    const tr = state.tr.setMeta(key, true);
    if (!/\s/.test(inner) && languageForToken(inner)) {
        tr.replaceWith(from, $head.after(), codeBlock.create({ language: inner }));
        return tr.setSelection(TextSelection.create(tr.doc, from + 1)).scrollIntoView();
    }
    const block = codeBlock.create(null, state.schema.text(inner));
    tr.replaceWith(from, $head.after(), block);
    return caretAfter(tr, from + block.nodeSize).scrollIntoView();
}

export function codeFencePlugin(): Plugin {
    return new Plugin({
        key,
        appendTransaction(transactions, old, state) {
            if (transactions.some((tr) => tr.getMeta(key))) return null;
            const { empty, head } = state.selection;
            if (!empty) return null;
            if (!typedRanges(transactions, old).some((range) => range.to === head)) return null;
            return closeFence(state, head) ?? openInline(state, head);
        },
        props: {
            handlePaste(view, event) {
                const { $from } = view.state.selection;
                if (!$from.parent.type.spec.code) return false;
                const match = PASTED.exec(event.clipboardData?.getData("text/plain") ?? "");
                if (!match) return false;
                const tr = view.state.tr.insertText(match[2]!.replace(/\r\n?/g, "\n"));
                const language = match[1];
                if (language && !$from.parent.attrs.language)
                    tr.setNodeMarkup($from.before(), undefined, { ...$from.parent.attrs, language });
                view.dispatch(tr.setMeta("paste", true).setMeta("uiEvent", "paste").scrollIntoView());
                return true;
            }
        }
    });
}
