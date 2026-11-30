"use client";

/**
 * The block menu, opened by typing "/".
 *
 * Every entry here also has a Markdown shortcut, and both routes are kept
 * because they suit different people: somebody who writes Markdown types "## ",
 * somebody who does not types "/" and reads the list. Neither is a fallback for
 * the other.
 *
 * The menu is a suggestion like the mention pickers, so it inherits the same
 * positioning and the same keys - arrows to move, enter to take, escape to
 * dismiss - rather than growing its own.
 *
 * It is also where a conversation's commands are offered: a chat linked to a
 * game server answers `/online`, and somebody who types "/" there sees those
 * first, above the blocks. Picking one writes it into the message, and sending
 * the message is asking - the same list, not a second menu for the same key.
 */

import { Extension } from "@tiptap/core";
import Suggestion from "@tiptap/suggestion";
import { ReactRenderer } from "@tiptap/react";
import type { Editor, Range } from "@tiptap/core";
import type { SuggestionProps } from "@tiptap/suggestion";
import { forwardRef, useEffect, useId, useImperativeHandle, useState } from "react";
import { stepPickable, SuggestionList } from "./suggestion-list";
import { hintText } from "@/lib/slash/command-token";
import { TABLE_OF_CONTENTS } from "./markdown";
import { BLOCK_MENU_KEY, mountPopup, POPUP_LAYER_CLASS, type SuggestionHandle } from "./suggestion";
import {
    Code2,
    Heading1,
    Heading2,
    Heading3,
    List,
    ListOrdered,
    ListTodo,
    ListTree,
    Minus,
    Quote,
    Sigma,
    Terminal,
    Type,
    Workflow
} from "lucide-react";

export interface BlockCommand {
    readonly label: string;
    /** A line under the label, for a command whose name does not say it all. */
    readonly detail?: string;
    /** What somebody would type looking for it, beyond the label itself. */
    readonly keywords: string;
    readonly icon: React.ComponentType<{ className?: string }>;
    readonly run: (editor: Editor, range: Range) => void;
    /** A conversation's command rather than a block, drawn as one. */
    readonly command?: boolean;
    /** What the command takes, as `hintText` writes it. */
    readonly hint?: string | null;
}

/** The blocks the slash offers, each named as `editor.blocks.<id>`. */
export type BlockId =
    | "text"
    | "heading"
    | "subheading"
    | "smallHeading"
    | "bullets"
    | "numbered"
    | "checklist"
    | "quote"
    | "code"
    | "divider"
    | "math"
    | "diagram"
    | "contents";

const BLOCKS: readonly (Omit<BlockCommand, "label"> & { readonly id: BlockId })[] = [
    {
        id: "text",
        keywords: "paragraph plain",
        icon: Type,
        run: (editor, range) => editor.chain().focus().deleteRange(range).setParagraph().run()
    },
    {
        id: "heading",
        keywords: "title h1",
        icon: Heading1,
        run: (editor, range) =>
            editor.chain().focus().deleteRange(range).setNode("heading", { level: 1 }).run()
    },
    {
        id: "subheading",
        keywords: "h2 section",
        icon: Heading2,
        run: (editor, range) =>
            editor.chain().focus().deleteRange(range).setNode("heading", { level: 2 }).run()
    },
    {
        id: "smallHeading",
        keywords: "h3",
        icon: Heading3,
        run: (editor, range) =>
            editor.chain().focus().deleteRange(range).setNode("heading", { level: 3 }).run()
    },
    {
        id: "bullets",
        keywords: "unordered ul points",
        icon: List,
        run: (editor, range) => editor.chain().focus().deleteRange(range).toggleBulletList().run()
    },
    {
        id: "numbered",
        keywords: "ordered ol steps",
        icon: ListOrdered,
        run: (editor, range) => editor.chain().focus().deleteRange(range).toggleOrderedList().run()
    },
    {
        id: "checklist",
        keywords: "todo task checkbox",
        icon: ListTodo,
        run: (editor, range) => editor.chain().focus().deleteRange(range).toggleTaskList().run()
    },
    {
        id: "quote",
        keywords: "blockquote citation",
        icon: Quote,
        run: (editor, range) => editor.chain().focus().deleteRange(range).toggleBlockquote().run()
    },
    {
        id: "code",
        keywords: "snippet fence pre",
        icon: Code2,
        run: (editor, range) => editor.chain().focus().deleteRange(range).toggleCodeBlock().run()
    },
    {
        id: "divider",
        keywords: "rule separator hr line",
        icon: Minus,
        run: (editor, range) => editor.chain().focus().deleteRange(range).setHorizontalRule().run()
    },
    {
        id: "math",
        keywords: "formula equation latex katex",
        icon: Sigma,
        run: (editor, range) =>
            editor.chain().focus().deleteRange(range).setCodeBlock({ language: "math" }).run()
    },
    {
        id: "diagram",
        keywords: "mermaid flowchart chart graph sequence",
        icon: Workflow,
        run: (editor, range) =>
            editor.chain().focus().deleteRange(range).setCodeBlock({ language: "mermaid" }).run()
    },
    {
        id: "contents",
        keywords: "toc outline index headings",
        icon: ListTree,
        run: (editor, range) =>
            editor.chain().focus().deleteRange(range).insertContent({ type: TABLE_OF_CONTENTS }).run()
    }
];

const Menu = forwardRef<SuggestionHandle, SuggestionProps<BlockCommand>>(function Menu(props, ref) {
    const [active, setActive] = useState(0);
    const listId = useId();
    const items = props.items;
    const rows = items.map((item) => ({ ...item, key: item.label }));

    useEffect(() => setActive(0), [items]);

    useImperativeHandle(ref, () => ({
        onKeyDown: ({ event }) => {
            if (items.length === 0) return false;
            if (event.key === "ArrowDown") {
                setActive((current) => stepPickable(rows, current, 1));
                return true;
            }
            if (event.key === "ArrowUp") {
                setActive((current) => stepPickable(rows, current, -1));
                return true;
            }
            // Tab takes the entry as Enter does. Neither sends anything: a
            // conversation's command is only written into the message, so Tab
            // is the autocomplete it is in Discord and ChatGPT, and sending it
            // stays the next Enter's.
            if (event.key === "Enter" || event.key === "Tab") {
                const item = items[active];
                if (item) props.command(item);
                return true;
            }
            return false;
        }
    }));

    return (
        <SuggestionList
            id={listId}
            items={rows}
            active={active}
            onHover={setActive}
            onPick={(index) => {
                const item = items[index];
                if (item) props.command(item);
            }}
        />
    );
});

/** The list itself, so its keys can be asserted without an editor. */
export const BlockMenuList = Menu;

/** A command a conversation answers, as the menu lists it. */
export interface SlashCommand {
    /** What is typed after the slash. */
    readonly name: string;
    readonly description: string;
    /** What it takes after the name, as a word ("question"), shown beside it. */
    readonly hint?: string | null;
    /** The app that answers it, by name, for a command an app brings. */
    readonly app?: string;
}

/** The commands as menu entries: picking one writes it, with a space after so
 *  the menu does not open on it again, and Enter then sends it. */
function commandEntries(commands: readonly SlashCommand[], term: string): BlockCommand[] {
    return commands
        .filter((command) => !term || command.name.toLowerCase().startsWith(term))
        .map((command) => ({
            label: `/${command.name}`,
            command: true,
            hint: command.hint ? hintText(command.hint) : null,
            detail: command.app ? `${command.description} - ${command.app}` : command.description,
            keywords: command.description.toLowerCase(),
            icon: Terminal,
            run: (editor, range) =>
                editor.chain().focus().deleteRange(range).insertContent(`/${command.name} `).run()
        }));
}

/** What the list holds for what has been typed after the slash: the
 *  conversation's commands first, then the blocks. */
export function menuItems(
    commands: readonly SlashCommand[],
    query: string,
    say: (id: BlockId) => string = (id) => id
): BlockCommand[] {
    const term = query.trim().toLowerCase();
    const offered = commandEntries(commands, term);
    const blocks = BLOCKS.map(({ id, ...block }) => ({ ...block, label: say(id) }));
    if (!term) return [...offered, ...blocks];
    return [
        ...offered,
        ...blocks.filter(
            (block) => block.label.toLowerCase().includes(term) || block.keywords.includes(term)
        )
    ];
}

/** Typing "/" opens the list; typing on filters it. */
export const BlockMenu = Extension.create<{
    /** The conversation's commands, read when the list opens so they can change
     *  without the editor being built again. */
    commands: () => readonly SlashCommand[];
    /** A block's name in the reader's language, read when the list opens. */
    say: () => (id: BlockId) => string;
}>({
    name: "polarisBlockMenu",

    addOptions() {
        return { commands: () => [], say: () => (id: BlockId) => id };
    },

    addProseMirrorPlugins() {
        const commands = this.options.commands;
        const say = this.options.say;
        return [
            Suggestion<BlockCommand>({
                editor: this.editor,
                char: "/",
                pluginKey: BLOCK_MENU_KEY,
                // Only at the start of an empty-ish block: a slash inside a
                // sentence is a slash, and inside code it is a path.
                allow: ({ editor }) =>
                    !editor.isActive("codeBlock") && !editor.isActive("markdownBlock"),
                items: ({ query }) => menuItems(commands(), query, say()),
                command: ({ editor, range, props }) => props.run(editor, range),
                render: () => {
                    let renderer: ReactRenderer<
                        SuggestionHandle,
                        SuggestionProps<BlockCommand>
                    > | null = null;
                    let unmount: (() => void) | null = null;

                    return {
                        onStart: (props) => {
                            renderer = new ReactRenderer(Menu, {
                                props,
                                editor: props.editor,
                                className: POPUP_LAYER_CLASS
                            });
                            unmount = mountPopup(props.mount, renderer.element as HTMLElement, props.editor.view.dom);
                        },
                        onUpdate: (props) => renderer?.updateProps(props),
                        onKeyDown: (props) => {
                            if (props.event.key === "Escape") return false;
                            return renderer?.ref?.onKeyDown(props) ?? false;
                        },
                        onExit: () => {
                            unmount?.();
                            renderer?.destroy();
                            renderer = null;
                            unmount = null;
                        }
                    };
                }
            })
        ];
    }
});
