"use client";

/**
 * The writing surface, wherever Polaris asks somebody to write something.
 *
 * It is deliberately not a box with a toolbar on top. The field looks like the
 * text it holds until you put the caret in it, formatting comes to the selection
 * instead of living in a bar, and everything has a Markdown shortcut - so
 * somebody who types "## " gets a heading and somebody who does not types "/"
 * and picks one. What it stores either way is Markdown.
 *
 * One component behind the task description, the comment box, a page and a note.
 * The differences between those are two props: whether it looks like a field,
 * and whether Enter sends.
 */

import { cn } from "@polaris/ui";
import * as md from "./markdown";
import * as refs from "./references";
import { BlockMenu, type SlashCommand } from "./block-menu";
import { baseExtensions } from "./schema";
import { FoldableHeadings } from "./document-nodes";
import { BlockDragHandle } from "./block-drag-handle";
import { RICH_TEXT_PROSE } from "./prose";
import { runAction } from "@/lib/run-action";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { SelectionToolbar } from "./toolbar";
import type { JSONContent } from "@tiptap/core";
import { Selection } from "@tiptap/pm/state";
import { afterComposition } from "./composed-shortcuts";
import { findFillIn } from "./fill-in";
import { sendAction } from "@/lib/poll-fetch";
import { mentionExtension, popupOpen, seededPeople, type KnownPerson } from "./suggestion";
import { EditorMenu, type ListAction } from "./editor-menu";
import { useCallback, useEffect, useMemo, useRef, type ReactNode, useImperativeHandle, type MutableRefObject } from "react";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import type { CustomEmojiEntry } from "./custom-emoji";
import { withCustomEmojiNodes } from "./custom-emoji-doc";
import { CustomEmojiNode, emojiExtension } from "./emoji-suggestion";
import type { searchMentionsAction } from "@/app/(app)/mention-actions";
import { resolveReferencesAction } from "@/app/(app)/mention-actions";
import { enterBreaksLine, enterKeyHint } from "@/lib/enter-key";

/** What a screen may read of the selection, and put back over it. */
export interface RichTextHandle {
    /** The selected stretch as Markdown; empty text when there is only a caret. */
    selection(): { from: number; to: number; text: string; plain: string } | null;
    /** Puts Markdown over that stretch; false when it no longer reads the same. */
    replace(at: { from: number; to: number; plain: string }, markdown: string): boolean;
}

export interface RichTextEditorProps {
    handle?: MutableRefObject<RichTextHandle | null>;
    /** The stored Markdown. */
    value: string;
    /** Told on every keystroke, for a caller that keeps the draft itself. */
    onChange?: (markdown: string) => void;
    /**
     * Told when a key that writes something is pressed here.
     *
     * Not the same question as `onChange`, which is why it exists. A document
     * changes for all sorts of reasons that are not a person typing - a chip
     * resolving its name, an extension settling on mount, a value arriving from
     * elsewhere - and a chat that announced "typing" on any of those told the
     * other side somebody was writing when they had only opened the room.
     */
    onTyping?: () => void;
    /** Told when the caret leaves, for a field that saves on blur. */
    onBlur?: (markdown: string) => void;
    /** When set, Enter sends and shift+enter breaks the line, the way a chat
     *  composer does. Without it Enter is a new paragraph. */
    onSubmit?: (markdown: string) => void;
    placeholder?: string;
    disabled?: boolean;
    autoFocus?: boolean;
    /**
     * Bumped by the caller to put the caret in here.
     *
     * `autoFocus` only fires when the editor is built, and the surfaces that
     * need this - answering a message, starting an edit - happen to an editor
     * that is already on screen. Any changed value focuses; the number itself
     * means nothing.
     */
    focusAt?: number;
    /**
     * Bumped by the caller to start over from `value`: the document replaced
     * and the undo history with it, so Ctrl+Z after sending never brings the
     * sent message back.
     *
     * In place, on the same editor, rather than by rebuilding it with a new
     * key. A rebuild takes the caret away for the frames the new editor needs
     * to mount, and whatever is typed in those frames goes nowhere - pressing
     * Edit (or the up arrow) and typing straight away lost the first words,
     * and so did typing the next message right after Enter (BUG-0166).
     */
    resetAt?: number;
    /**
     * Something to drop in where the caret is.
     *
     * Written as Markdown, the way everything else that reaches this surface is,
     * and read into real nodes before it lands - a mention has to arrive as the
     * chip it is rather than as the source of one.
     *
     * At the caret rather than at the end, which is the whole reason it is the
     * editor's job and not the caller's: the caller has a string, and the only
     * thing that knows where somebody left off is the document. Bumped by the
     * caller; the number itself means nothing.
     */
    insert?: { readonly token: number; readonly text: string } | null;
    /**
     * A field a rewrite left to fill (`{{label}}`, see `fill-in.ts`) to select
     * and bring into view, so typing replaces it. Bumped by the caller, like
     * `insert`; the number itself means nothing.
     */
    reveal?: { readonly token: number; readonly label: string } | null;
    /**
     * Where the caret lands when `focusAt` fires.
     *
     * "end" for a surface whose text has just been replaced - starting an edit -
     * where the end of the sentence is the only place to carry on from. "keep"
     * for one that already has something half-written in it: answering a message
     * must put the caret back where the writer left it, not at the end of a line
     * they were in the middle of.
     */
    focusWhere?: "end" | "keep" | "start";
    /**
     * Open with an empty line at the top, whatever the value starts with.
     *
     * For a surface that arrives holding text somebody has to write ABOVE: a
     * reply opens on the message it answers, and a forward on the message being
     * forwarded. Without a line of their own the writer lands on the attribution
     * line of somebody else's message and has to make room by hand, every time.
     *
     * A property of how the editor is opened rather than of the value, because
     * it cannot be one of the value: Markdown has no blank paragraph, and the
     * serializer drops one rather than pretending otherwise (see
     * `docToMarkdown`). So the line is put in the document when the content is
     * set, and what is stored is unchanged.
     *
     * A no-op when the first block is already a line to write on, so a new
     * message does not open two lines down.
     */
    leadingBlankLine?: boolean;
    /**
     * Files arrived on the clipboard, usually a screenshot.
     *
     * Answered by the caller because the files are not the document's business:
     * a composer stages them as attachments, and a surface with nowhere to put
     * one says so by not passing this. True means it took them, and the paste
     * goes no further.
     */
    onPasteFiles?: (files: readonly File[]) => boolean;
    /**
     * The conversation this editor is writing into, when it is writing into one.
     *
     * What @ offers then is the people in that room rather than the ones this
     * account shares work with - which is what everybody expects, and what makes
     * the picker useful in a direct message between two people who have no
     * shared space anywhere else in Polaris.
     */
    mentionsIn?: string | null;
    /** Offer `@polar`. By default wherever there is a conversation; true also
     *  offers it without one (a task's thread, where Polar answers as a
     *  comment), false hides it in one where Polar does not reach - a sealed
     *  chat, or one with advanced chat privacy (`lib/chat/apps-off.ts`). */
    polarMentions?: boolean;
    /**
     * Whether @ offers `@everyone` and `@here` in that conversation.
     *
     * False where whoever runs it has kept them to themselves: offering words
     * the send will refuse is worse than not offering them.
     */
    roomMentions?: boolean;
    /** Commands the conversation answers, offered first when "/" is typed. */
    slashCommands?: readonly SlashCommand[];
    /**
     * Where @ looks, when the usual place is the wrong one.
     *
     * The default asks which people this account shares work with, scoped to the
     * conversation the caret is in. That question does not exist inside a call:
     * half the room are guests who share nothing, and a guest doing the asking
     * has no account for it to be asked about. A caller with its own roster
     * hands it over here, and the picker knows no different.
     */
    /**
     * People this screen already has - the conversation's members, the authors
     * of what is on screen - drawn under "@" the moment it is typed, before any
     * search answers. The search only adds whoever is not here yet. Read when
     * the picker opens, so a list that grows while somebody writes is used.
     */
    knownPeople?: readonly KnownPerson[];
    mentionSource?:
        | ((
              kinds: readonly refs.ReferenceKind[],
              query: string
          ) => Promise<
              readonly {
                  kind: refs.ReferenceKind;
                  id: string;
                  label: string;
                  detail?: string;
                  image?: string | null;
              }[]
          >)
        | null;
    /**
     * What the right-press menu offers for a list somebody selected, when this
     * surface can do something with one.
     *
     * A task description holding three lines of work is three subtasks written as
     * prose, and only the screen around the editor knows where they would go - so
     * the editor draws the item and the caller does the moving. Left unset
     * everywhere else, and then the menu simply does not carry it.
     */
    listAction?: ListAction;
    /**
     * Emoji for a box writing into a conversation: `:` opens the list, and the
     * space's own emoji - `custom`, empty outside a space - are drawn as
     * pictures and offered first.
     *
     * Left out everywhere else. `:` is punctuation in a task or a note, and a
     * space's emoji mean nothing outside it.
     */
    emoji?: { readonly custom: readonly CustomEmojiEntry[] } | null;
    /** Draw the border and background of a form field. Off by default: a
     *  description should read as part of the panel, not as an input. */
    bordered?: boolean;
    /** The caller already draws the field around it - a message composer, a
     *  mail body - so the surface takes no tint of its own on hover. A tint over
     *  part of a box somebody is about to type in reads as a second control;
     *  chat clients draw none. */
    framed?: boolean;
    /** Drawn under the text, inside the box: a mail composer's "..." over the
     *  history it trimmed sits where the message ends, not under the field. */
    after?: ReactNode;
    /** The field's accessible name, for a form field whose label is not a
     *  `<label for>` the editable surface could be pointed at. */
    ariaLabel?: string;
    /** Marks the field invalid for assistive technology, like `aria-invalid`. */
    invalid?: boolean;
    className?: string;
    /** Headings fold their section away, for a long document read in place. */
    foldableHeadings?: boolean;
    /** Offer a note on `[[` as well as on `#` - the notes editor's way to link
     *  one page to another. Off everywhere else. */
    noteLinks?: boolean;
    /** A grip beside each block to drag it elsewhere in the document. Off
     *  unless a surface asks: it widens the editor's left gutter. */
    blockHandles?: boolean;
}

/**
 * Whether a key press is somebody writing.
 *
 * A single printable character, or one of the two that take one away. Arrows,
 * tab, escape and every shortcut are movement or commands - announcing typing
 * for those is how an indicator stays up for somebody who is reading.
 */
function writes(event: KeyboardEvent): boolean {
    if (event.metaKey || event.ctrlKey || event.altKey) return false;
    if (event.key === "Backspace" || event.key === "Delete") return true;
    return [...event.key].length === 1;
}

/** What a chip says while its real name is still being looked up. */
const PENDING_LABEL = "…";

/**
 * Whether the caret is somewhere the reader put it rather than somewhere a menu
 * left it.
 *
 * A field, a box or another editor means somebody is writing there and must not
 * be dragged out of it. A button, the body, or the control a menu handed focus
 * back to means nobody chose it, and the box that was asked for should have it.
 */
function focusIsElsewhere(editor: Editor): boolean {
    const on = typeof document === "undefined" ? null : document.activeElement;
    if (!on || on === document.body) return false;
    if (editor.view.dom.contains(on)) return false;
    const tag = on.tagName.toLowerCase();
    if (tag === "input" || tag === "textarea") return true;
    return on instanceof HTMLElement && on.isContentEditable;
}

export function RichTextEditor({
    value,
    onChange,
    onBlur,
    onSubmit,
    onTyping,
    placeholder,
    disabled = false,
    autoFocus = false,
    focusAt = 0,
    resetAt = 0,
    insert = null,
    reveal = null,
    focusWhere = "end",
    leadingBlankLine = false,
    onPasteFiles,
    mentionsIn = null,
    polarMentions,
    roomMentions = true,
    slashCommands,
    mentionSource = null,
    knownPeople,
    listAction,
    emoji = null,
    bordered = false,
    framed = false,
    after = null,
    ariaLabel,
    invalid = false,
    className,
    foldableHeadings = false,
    noteLinks = false,
    blockHandles = false,
    handle
}: RichTextEditorProps) {
    // Held in a ref rather than in the dependency list: the editor is built once
    // and these change with every render of the parent.
    const handlers = useRef({ onChange, onBlur, onSubmit, onTyping, onPasteFiles });
    handlers.current = { onChange, onBlur, onSubmit, onTyping, onPasteFiles };
    // The same, for where the caret goes: it changes with the reason the caller
    // is asking, and it must not be a reason to focus on its own.
    const caret = useRef(focusWhere);
    caret.current = focusWhere;
    // The same for the commands: they arrive with the conversation, after the
    // editor was built, and read when the menu opens.
    const commands = useRef(slashCommands);
    commands.current = slashCommands;
    // And for the words the menus say, which follow the page's language.
    // Read through a ref, like the commands: the list changes while somebody is
    // writing - an emoji added in another tab - and rebuilding the editor for it
    // would throw away what they were writing.
    const known = useRef(knownPeople);
    known.current = knownPeople;
    const customEmoji = useRef(emoji?.custom ?? []);
    customEmoji.current = emoji?.custom ?? [];
    const writesEmoji = emoji !== null;

    const t = useTranslations("components");
    const words = useRef(t);
    words.current = t;
    const hint = placeholder ?? t("editor.placeholder");

    const search = useCallback(
        async (kinds: readonly refs.ReferenceKind[], query: string) => {
            if (mentionSource) {
                const found = await mentionSource(kinds, query).catch(() => []);
                return found.map((entry) => ({
                    kind: entry.kind,
                    id: entry.id,
                    label: entry.label,
                    detail: entry.detail ?? "",
                    image: entry.image ?? null
                }));
            }
            // Through its route, not as a server action: those run one at a
            // time per tab, and typing "@" also sends the typing ping, so the
            // search waited behind it (`/api/mentions/search`).
            const result = await runAction(
                () =>
                    sendAction<Awaited<ReturnType<typeof searchMentionsAction>>>("/api/mentions/search", {
                        kinds: [...kinds],
                        query,
                        ...(mentionsIn ? { channelId: mentionsIn } : {})
                    }),
                () => undefined
            );
            return result?.results ?? [];
        },
        [mentionsIn, mentionSource]
    );

    const extensions = useMemo(
        // The room mentions only where there is a room: `mentionsIn` is a
        // conversation, and offering "@everyone" in a task description would name
        // a set of people nobody can point at.
        () => [
            ...baseExtensions(hint),
            BlockMenu.configure({
                commands: () => commands.current ?? [],
                say: () => (id) => words.current(`editor.blocks.${id}`)
            }),
            // Polar is offered to everybody, as a bot is: it is somebody in the
            // conversation whether or not this account may ask it, and the
            // answer to somebody who may not - or who has no provider yet -
            // says so in their language (`lib/polar/mention-answer`).
            mentionExtension(
                search,
                mentionsIn !== null && roomMentions,
                polarMentions ?? mentionsIn !== null,
                (id) => words.current(`editor.mentions.${id}`),
                () => seededPeople(known.current),
                noteLinks
            ),
            ...(writesEmoji ? [CustomEmojiNode, emojiExtension(() => customEmoji.current)] : []),
            ...(foldableHeadings
                ? [
                      FoldableHeadings.configure({
                          say: () => (key) => words.current(`editor.${key}Section`)
                      })
                  ]
                : []),
            ...(blockHandles ? [BlockDragHandle.configure({ say: () => words.current("editor.dragBlock") })] : [])
        ],
        [hint, search, mentionsIn, polarMentions, roomMentions, writesEmoji, foldableHeadings, noteLinks, blockHandles]
    );

    /** A document with the space's emoji drawn as pictures, where this box
     *  draws them at all. */
    const withEmoji = useCallback(
        (doc: JSONContent): JSONContent =>
            writesEmoji
                ? withCustomEmojiNodes(
                      doc,
                      new Map(customEmoji.current.map((entry) => [entry.id, entry]))
                  )
                : doc,
        [writesEmoji]
    );

    /** What goes into the editor for a value: the document, with a line to write
     *  on at the top where the caller asked for one. */
    const opened = useCallback(
        (doc: JSONContent): JSONContent =>
            withEmoji(leadingBlankLine ? md.withLeadingBlankLine(doc) : doc),
        [leadingBlankLine, withEmoji]
    );

    const editor = useEditor({
        extensions,
        editable: !disabled,
        autofocus: autoFocus,
        // Rendered on the client only: the server has no DOM to build the view
        // against, and a description is inside a panel that is client-side anyway.
        immediatelyRender: false,
        content: opened(md.markdownToDoc(value, origin())),
        editorProps: {
            attributes: {
                class: cn(
                    RICH_TEXT_PROSE,
                    // `h-full` so the writing area is the whole box a caller
                    // made room for. Without it the box can be fourteen rems
                    // tall and the place you may actually type three, and the
                    // rest is a dead zone that swallows the click somebody
                    // aimed at their own message.
                    "h-full min-h-[3rem] outline-none",
                    // The placeholder is drawn by the Placeholder extension as a
                    // pseudo-element on the first empty block.
                    "[&_p.is-editor-empty:first-child::before]:pointer-events-none",
                    "[&_p.is-editor-empty:first-child::before]:float-start",
                    "[&_p.is-editor-empty:first-child::before]:h-0",
                    "[&_p.is-editor-empty:first-child::before]:text-muted-foreground",
                    "[&_p.is-editor-empty:first-child::before]:content-[attr(data-placeholder)]"
                ),
                ...(ariaLabel ? { "aria-label": ariaLabel } : {}),
                // The keyboard's own Enter key says what it will do here.
                ...(onSubmit ? { enterkeyhint: enterKeyHint() } : {})
            },
            handleKeyDown: (view, event) => {
                // Somebody is writing. Anything that puts a character in - a
                // letter, a space, a backspace - and nothing that only moves
                // around, holds a modifier or leaves the field.
                if (writes(event)) handlers.current.onTyping?.();

                if (!handlers.current.onSubmit) return false;
                if (event.key !== "Enter" || event.shiftKey) return false;
                // A list open under the caret owns Enter: it is being pressed to
                // take the name that is highlighted, not to send. This is a
                // direct editor prop and those are asked before any plugin, so
                // the popup cannot decline it on its own.
                if (popupOpen(view.state)) return false;

                const send = (): boolean => {
                    afterComposition(view, () =>
                        handlers.current.onSubmit?.(md.docToMarkdown(editorRef.current?.getJSON()))
                    );
                    return true;
                };
                // The one key that always sends, which is how you get out of a
                // code block without reaching for the mouse.
                if (event.metaKey || event.ctrlKey) return send();

                const { $from } = view.state.selection;
                // On a phone Enter breaks the line and the send button sends.
                // A line break rather than a new paragraph, the same as shift+Enter
                // on a computer, so the message arrives with the lines it was
                // written with; in a list it is still the next item.
                if (enterBreaksLine()) {
                    if ($from.parent.type.name !== "paragraph" || $from.node(-1).type.name === "listItem") return false;
                    return editorRef.current?.commands.setHardBreak() ?? false;
                }
                // Inside a code block Enter is a newline. A composer where the
                // only way to write two lines of code is to not press Enter is a
                // composer nobody writes code in.
                if ($from.parent.type.name === "codeBlock") return false;

                // A line that is only a fence opens the block rather than
                // sending it as text. Without this the fence is escaped on the
                // way out and arrives in the conversation as three backticks.
                const language = md.fenceLanguage($from.parent.textContent);
                if (language !== null && editorRef.current) {
                    editorRef.current
                        .chain()
                        .focus()
                        .deleteRange({ from: $from.start(), to: $from.end() })
                        .setNode("codeBlock", { language: language || null })
                        .run();
                    return true;
                }

                return send();
            },
            handlePaste: (view, event) => {
                // A screenshot, or anything else on the clipboard that is a file
                // rather than text. It belongs to whatever is around the editor -
                // a composer stages it as an attachment - and nothing about it
                // goes into the document.
                const files = [...(event.clipboardData?.files ?? [])];
                if (files.length > 0 && handlers.current.onPasteFiles?.(files)) return true;
                return handleMarkdownPaste(editorRef.current, view, event);
            }
        },
        onUpdate: ({ editor: current }) =>
            handlers.current.onChange?.(md.docToMarkdown(current.getJSON())),
        onBlur: ({ editor: current }) =>
            handlers.current.onBlur?.(md.docToMarkdown(current.getJSON()))
    });

    const editorRef = useRef<Editor | null>(null);
    editorRef.current = editor;

    useImperativeHandle(
        handle,
        () => ({
            selection() {
                if (!editor || editor.isDestroyed) return null;
                const { from, to } = editor.state.selection;
                const doc = editor.state.doc;
                return {
                    from,
                    to,
                    plain: doc.textBetween(from, to, "\n"),
                    text: from === to ? "" : md.docToMarkdown(doc.cut(from, to).toJSON())
                };
            },
            replace(at, markdown) {
                if (!editor || editor.isDestroyed || !editor.isEditable) return false;
                const doc = editor.state.doc;
                if (at.to > doc.content.size) return false;
                if (doc.textBetween(at.from, at.to, "\n") !== at.plain) return false;
                const parsed = md.markdownToDoc(markdown, origin()).content ?? [];
                // One paragraph goes in as its words, so a phrase stays in its line.
                const only = parsed.length === 1 && parsed[0]?.type === "paragraph" ? parsed[0] : null;
                return editor
                    .chain()
                    .focus()
                    .insertContentAt({ from: at.from, to: at.to }, only ? (only.content ?? []) : parsed)
                    .run();
            }
        }),
        [editor]
    );

    // Validity changes while somebody types, and the attributes above are read
    // once, when the editor is built.
    useEffect(() => {
        const dom = editor && !editor.isDestroyed ? editor.view?.dom : null;
        if (!dom) return;
        if (invalid) dom.setAttribute("aria-invalid", "true");
        else dom.removeAttribute("aria-invalid");
    }, [editor, invalid]);

    // A value that changed elsewhere - another tab, a reload after a save, the
    // panel being pointed at a different task - has to reach the surface. While
    // somebody is typing it must not: replacing the document under the caret
    // loses the position and the undo history. The view's own focus as well as
    // the editor's flag: the flag only follows focus and blur events, and a box
    // focused again without one (a menu handing the caret back) read as not
    // typed in, so each keystroke was overwritten by the value one behind it.
    useEffect(() => {
        if (!editor || editor.isFocused || (!editor.isDestroyed && editor.view.hasFocus())) return;
        // The document, not the source: the line this may have opened with is
        // not in the Markdown and never will be, so comparing the two strings is
        // what keeps it from being put back on every render.
        if (md.docToMarkdown(editor.getJSON()) === value) return;
        editor.commands.setContent(opened(md.markdownToDoc(value, origin())), {
            emitUpdate: false
        });
    }, [editor, value, opened]);

    useEffect(() => {
        editor?.setEditable(!disabled);
    }, [editor, disabled]);

    // Starting over from the value - see `resetAt`. One ordinary transaction on
    // the same view: it keeps the focus, stays out of the undo history, and puts
    // the caret at the end, where somebody correcting a message carries on
    // writing. Never a fresh `EditorState` swapped under the view: in a real
    // browser the keys typed after that never reached the document.
    const resetTo = useRef(resetAt);
    useEffect(() => {
        if (!editor || editor.isDestroyed || resetTo.current === resetAt) return;
        resetTo.current = resetAt;
        const doc = editor.schema.nodeFromJSON(opened(md.markdownToDoc(value, origin())));
        const { tr } = editor.state;
        tr.replaceWith(0, tr.doc.content.size, doc.content);
        tr.setSelection(Selection.atEnd(tr.doc)).setMeta("addToHistory", false).setMeta("preventUpdate", true);
        editor.view.dispatch(tr);
    }, [editor, resetAt, value, opened]);

    // A field to fill was picked from outside: select it and show it.
    const revealToken = reveal?.token ?? 0;
    const revealLabel = reveal?.label ?? "";
    useEffect(() => {
        if (!revealToken || !editor || editor.isDestroyed || disabled) return;
        const range = findFillIn(editor.state.doc, revealLabel);
        if (!range) return;
        editor.chain().focus().setTextSelection(range).scrollIntoView().run();
    }, [revealToken, revealLabel, editor, disabled]);

    /**
     * The space's emoji arrived, or changed, after the text was put in.
     *
     * A draft opens before the list does, so its emoji are text until this runs.
     * Redrawn only while nobody is writing - a redraw moves the caret - and only
     * when it changes something; what is stored is the same either way.
     */
    const emojiList = emoji?.custom;
    useEffect(() => {
        if (!editor || editor.isDestroyed || editor.isFocused || !emojiList) return;
        const current = editor.getJSON();
        const drawn = withEmoji(current);
        if (JSON.stringify(drawn) !== JSON.stringify(current)) {
            editor.commands.setContent(drawn, { emitUpdate: false });
        }
    }, [editor, emojiList, withEmoji]);

    /**
     * Somebody asked for the caret.
     *
     * On a timer of zero rather than straight away. Most of the things that ask
     * for it are menu items - Reply, Edit - and a Radix menu hands focus back to
     * whatever opened it a tick after it unmounts, which is a tick after this. So
     * focusing now was focusing and then being blurred, which is exactly what
     * "pressing reply does not put me back in the box" looked like.
     */
    useEffect(() => {
        if (!focusAt || !editor || disabled) return;
        /**
         * Asked for more than once, because asking once is not enough.
         *
         * A Radix menu returns focus to the control that opened it as it
         * unmounts, and it does that when its exit animation ends - which is
         * tens of milliseconds after this, not a tick. So a single attempt won
         * the race on a fast machine and lost it on a slow one, which is exactly
         * what "sometimes pressing reply does not put me in the box" was.
         *
         * A fifth of a second was not enough of them. A context menu is the slow
         * case: it holds focus until its own exit animation ends, so all three
         * tries could land inside the trap, be undone by it, and leave nothing
         * to try again - which is why Reply from a right-click put the caret
         * nowhere while Reply from the hover row, which opens no menu at all,
         * worked every time.
         *
         * So the window outlasts the animation instead of racing it. Each try
         * costs nothing once the caret is home: it stops the moment the editor
         * has focus - or the moment focus is somewhere the reader put it,
         * because focus that moved to another field is a decision, not a menu
         * taking it back.
         */
        const attempts = [0, 60, 140, 260, 400];
        const timers = attempts.map((wait) =>
            window.setTimeout(() => {
                if (editor.isDestroyed || editor.isFocused) return;
                if (focusIsElsewhere(editor)) return;
                // "keep" restores the selection the editor still holds from
                // before it was blurred, which is where the writer left off.
                if (caret.current === "keep") editor.commands.focus();
                // "start" is the line a reply opens with: the writer's own,
                // above the message they are answering.
                else editor.commands.focus(caret.current === "start" ? "start" : "end");
            }, wait)
        );
        return () => timers.forEach((timer) => window.clearTimeout(timer));
    }, [focusAt, editor, disabled]);

    /**
     * Somebody handed something in.
     *
     * On the same zero timer as the caret, and for the same reason: what asks
     * for this is a menu item, and the menu is still on screen holding focus
     * when the effect runs.
     *
     * The caret ends up after what was inserted, which is what somebody who
     * pressed "mention" is about to type into. A space goes with it, because the
     * alternative is a name welded to the next word.
     */
    const insertToken = insert?.token ?? 0;
    useEffect(() => {
        const text = insert?.text ?? "";
        if (!insertToken || !editor || disabled || !text) return;
        const timer = window.setTimeout(() => {
            if (editor.isDestroyed) return;
            const doc = withEmoji(md.markdownToDoc(text, origin()));
            const pending = collectReferences(doc);
            editor.chain().focus().insertContent(inlineIfOneLine(doc)).insertContent(" ").run();
            if (pending.length > 0) void nameReferences(editor, pending);
        }, 0);
        return () => window.clearTimeout(timer);
        // eslint-disable-next-line react-hooks/exhaustive-deps -- deliberately the token
    }, [insertToken, editor, disabled]);

    if (!editor) {
        // The same box, before the view exists, so nothing jumps when it does.
        return (
            <div
                className={cn(surfaceClass(bordered, framed, disabled), "min-h-[3rem]", className)}
            />
        );
    }

    // A surface nobody may write in keeps the browser's menu: every item this
    // one carries changes the document.
    if (disabled) {
        return (
            <div className={cn(surfaceClass(bordered, framed, disabled), className)}>
                <EditorContent editor={editor} />
            </div>
        );
    }

    return (
        <div
            className={cn(surfaceClass(bordered, framed, disabled), className)}
            /**
             * Anywhere in the box starts writing.
             *
             * A caller can make this box much taller than the paragraph inside
             * it - a mail composer does - and clicking the space under the text
             * did nothing at all, so somebody had to find the one line the
             * placeholder was on. Every editor anybody has used puts the caret
             * in when you click the page.
             *
             * On mousedown rather than click, so the caret lands before the
             * browser decides the press was a selection starting on nothing.
             * Anything that is already something to press - the toolbar, a link,
             * the text itself - is left alone.
             */
            onMouseDown={(event) => {
                const target = event.target as HTMLElement;
                if (target.closest(".ProseMirror, button, a, input, textarea, [role='button']"))
                    return;
                event.preventDefault();
                editor.commands.focus("end");
            }}
        >
            <SelectionToolbar editor={editor} />
            <EditorMenu
                editor={editor}
                listAction={listAction}
                // The same reading the paste handler gives it: text off the
                // clipboard is Markdown, and a Polaris link in it is the thing it
                // points at. A menu that pasted it as plain characters would put
                // asterisks in the document the keys never would.
                onPaste={(text) => insertMarkdown(editor, text)}
            >
                <EditorContent editor={editor} />
            </EditorMenu>
            {after}
        </div>
    );
}

/** Camouflaged by default, and only a field when a caller says so. */
function surfaceClass(bordered: boolean, framed: boolean, disabled: boolean): string {
    return cn(
        "w-full",
        bordered
            ? "rounded-md border border-border bg-field px-3 py-2 focus-within:border-border-strong"
            : framed
              ? ""
              : // Camouflaged until you point at it, and plain again once the caret
                // is in: the tint says "this is editable", and once you are editing
                // it is only a box around what you are writing. Written as one
                // selector rather than hover plus focus-within, which are the same
                // specificity and would resolve by stylesheet order.
                "-mx-2 rounded-md px-2 py-1 transition-colors [&:not(:focus-within):hover]:bg-muted/40",
        disabled && "cursor-default opacity-70",
        disabled && !framed && "[&:not(:focus-within):hover]:bg-transparent"
    );
}

/** Where this Polaris answers, so a pasted link to it is recognized as one. */
/**
 * Text somebody handed in, read the way a paste is read.
 *
 * Markdown becomes the document it describes, and a Polaris link becomes the
 * chip it names - the same two steps the paste handler and the insert prop take,
 * in one place so the right-press menu cannot drift from either.
 */
function insertMarkdown(editor: Editor, text: string): void {
    if (!text) return;
    // Inside a fence, pasted text is the code. Reading it as Markdown there would
    // turn somebody's shell script into headings.
    if (editor.isActive("codeBlock") || editor.isActive(md.MARKDOWN_BLOCK)) {
        editor.chain().focus().insertContent(text).run();
        return;
    }
    const doc = md.markdownToDoc(text, origin());
    const pending = collectReferences(doc);
    editor.chain().focus().insertContent(inlineIfOneLine(doc)).run();
    if (pending.length > 0) void nameReferences(editor, pending);
}

/**
 * What to hand `insertContent`, given a document that is usually one line.
 *
 * A mention is a link in a paragraph, and inserting that paragraph in the middle
 * of a sentence splits the sentence in two. So a single paragraph is unwrapped
 * to the inline nodes inside it and lands in the line somebody is writing;
 * anything with real structure - which nothing does today, but a pasted table
 * would - goes in whole.
 */
function inlineIfOneLine(doc: JSONContent): JSONContent[] {
    const blocks = doc.content ?? [];
    const only = blocks.length === 1 ? blocks[0] : null;
    if (only?.type === "paragraph") return only.content ?? [];
    return blocks;
}

function origin(): string | null {
    return typeof window === "undefined" ? null : window.location.origin;
}

/**
 * Paste, read as Markdown.
 *
 * Anything copied out of another editor arrives as HTML and is left to
 * ProseMirror, which already knows how to read it. Plain text is where this
 * matters: pasting a block of Markdown should become the document it describes
 * rather than a paragraph full of asterisks, and pasting a Polaris link should
 * become the thing it points at.
 */
function handleMarkdownPaste(editor: Editor | null, view: unknown, event: ClipboardEvent): boolean {
    void view;
    const text = event.clipboardData?.getData("text/plain") ?? "";
    const html = event.clipboardData?.getData("text/html") ?? "";
    if (!editor || !text || html) return false;
    // Inside a fence, pasted text is the code. Reading it as Markdown there
    // would turn somebody's shell script into headings.
    if (editor.isActive("codeBlock") || editor.isActive(md.MARKDOWN_BLOCK)) return false;

    const doc = md.markdownToDoc(text, origin());
    const pending = collectReferences(doc);
    // A single paragraph of ordinary prose is what the editor would have
    // inserted anyway, and letting it through keeps the link-on-paste behavior.
    if (pending.length === 0 && !looksLikeMarkdown(text)) return false;

    editor
        .chain()
        .focus()
        .insertContent(doc.content ?? [])
        .run();
    if (pending.length > 0) void nameReferences(editor, pending);
    return true;
}

/** Cheap enough to run on every paste, and wrong only in the harmless direction:
 *  a false positive re-inserts the same text it was given. */
function looksLikeMarkdown(text: string): boolean {
    return (
        /(^|\n)\s*(#{1,3} |[-*+] |\d+\. |> |```)/.test(text) || /\*\*|__|~~|\[[^\]]+\]\(/.test(text)
    );
}

interface PendingReference {
    readonly kind: refs.ReferenceKind;
    readonly id: string;
}

/** The chips a paste produced that are still labeled with their own address. */
function collectReferences(doc: { content?: unknown }): PendingReference[] {
    const found: PendingReference[] = [];
    const walk = (node: Record<string, unknown>) => {
        if (node.type === md.REFERENCE) {
            const attrs = (node.attrs ?? {}) as {
                kind?: refs.ReferenceKind;
                id?: string;
                label?: string;
            };
            // Picked from the @ list, the label is already the name. Pasted, it
            // is whatever was between the brackets - usually the URL itself.
            if (
                attrs.kind &&
                attrs.id &&
                (!attrs.label || attrs.label.includes("://") || attrs.label.startsWith("/"))
            ) {
                found.push({ kind: attrs.kind, id: attrs.id });
            }
        }
        for (const child of (node.content as Record<string, unknown>[] | undefined) ?? [])
            walk(child);
    };
    walk(doc as Record<string, unknown>);
    return found;
}

/** Fill in the names once the server has them, leaving the address alone. */
async function nameReferences(editor: Editor, pending: readonly PendingReference[]): Promise<void> {
    editor.commands.command(({ tr, state }) => {
        state.doc.descendants((node, pos) => {
            if (node.type.name !== md.REFERENCE) return;
            if (
                !pending.some(
                    (target) => target.kind === node.attrs.kind && target.id === node.attrs.id
                )
            )
                return;
            tr.setNodeMarkup(pos, undefined, { ...node.attrs, label: PENDING_LABEL });
        });
        return true;
    });

    const result = await runAction(
        () => resolveReferencesAction([...pending]),
        () => undefined
    );
    const labels = result?.labels ?? {};
    if (editor.isDestroyed) return;

    editor.commands.command(({ tr, state }) => {
        state.doc.descendants((node, pos) => {
            if (node.type.name !== md.REFERENCE || node.attrs.label !== PENDING_LABEL) return;
            const name = labels[`${node.attrs.kind}/${node.attrs.id}`];
            tr.setNodeMarkup(pos, undefined, {
                ...node.attrs,
                // Nothing came back for something the reader cannot reach. The
                // chip keeps pointing at it and says so rather than vanishing.
                label: name ?? `${node.attrs.kind}`
            });
        });
        return true;
    });
}
