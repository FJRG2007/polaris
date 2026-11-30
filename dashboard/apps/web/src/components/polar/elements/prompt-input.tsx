"use client";

/**
 * PromptInput: the composer - a growing text box, the chips above it, the
 * tools under it, and a send button that turns into stop while a turn runs.
 *
 * Ported from AI Elements (github.com/vercel/ai-elements,
 * packages/elements/src/prompt-input.tsx at ca8be60), Apache-2.0 - see the
 * LICENSE beside this file. Changed: Tailwind 3, Polaris tokens and Button; the
 * parts Polar uses only (no provider, no drag-and-drop zone, no speech); and
 * files are handed straight to the caller, which uploads them before sending,
 * and chosen through Polaris's shared picker (this computer, a storage or an
 * address) rather than the browser's own chooser.
 */

import { ArrowUp, Loader2, Paperclip, Square } from "lucide-react";
import { Button, cn, type ButtonProps } from "@polaris/ui";
import { useChooseFiles } from "@/components/file-picker/use-choose-files";
import { enterBreaksLine } from "@/lib/enter-key";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { SLASH_MARK_CLASS } from "@/components/slash/slash-command-chip";
import { tokenKeyEdit, type CommandToken } from "@/lib/slash/command-token";
import {
    forwardRef,
    useCallback,
    useEffect,
    useId,
    useRef,
    type FormEvent,
    type HTMLAttributes,
    type TextareaHTMLAttributes
} from "react";

export function PromptInput({
    className,
    onSubmit,
    ...props
}: Omit<HTMLAttributes<HTMLFormElement>, "onSubmit"> & { onSubmit: () => void }) {
    return (
        <form
            className={cn(
                "rounded-lg border border-border bg-field p-2 transition-colors duration-fast focus-within:border-border-strong",
                className
            )}
            onSubmit={(event: FormEvent) => {
                event.preventDefault();
                onSubmit();
            }}
            {...props}
        />
    );
}

export function PromptInputHeader({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
    return (
        <div
            className={cn("mb-1 flex min-w-0 flex-wrap gap-1 empty:hidden", className)}
            {...props}
        />
    );
}

/** Most lines the box grows to before it scrolls. */
const MAX_ROWS_PX = 200;

/** A span of the text marked behind the words, as Claude Code highlights a
 *  keyword it acts on; `title` says what it does. */
export interface PromptHighlight {
    readonly start: number;
    readonly end: number;
    readonly title: string;
}

/** The command the box starts with, drawn as a chip behind its words, with
 *  what it takes shown after it until something is typed there. */
export interface PromptCommand {
    readonly token: CommandToken;
    /** What it takes, as a word ("new name"), or null when it takes nothing. */
    readonly hint?: string | null;
}

export const PromptInputTextarea = forwardRef<
    HTMLTextAreaElement,
    TextareaHTMLAttributes<HTMLTextAreaElement> & {
        onSubmitKey: () => void;
        highlight?: PromptHighlight | null;
        command?: PromptCommand | null;
        /** Sets the text, for a key that edits the command as one piece. */
        onValueEdit?: (value: string) => void;
    }
>(function PromptInputTextarea(
    { className, onSubmitKey, onKeyDown, onInput, onScroll, highlight = null, command = null, onValueEdit, ...props },
    forwarded
) {
    const t = useTranslations("components");
    const describedId = useId();
    const own = useRef<HTMLTextAreaElement | null>(null);
    const backdrop = useRef<HTMLDivElement | null>(null);
    // Where the caret goes after a key that removed the command, once the
    // new text is in the box.
    const caretAfter = useRef<number | null>(null);
    const text = typeof props.value === "string" ? props.value : "";
    const token = command && command.token.end <= text.length ? command.token : null;
    // The keyword mark steps aside where it would overlap the command.
    const marked =
        highlight &&
        highlight.end <= text.length &&
        highlight.start < highlight.end &&
        (!token || highlight.start >= token.end)
            ? highlight
            : null;
    // What it takes is shown only while nothing has been typed after it.
    const hint = token && command?.hint && !text.slice(token.end).trim() ? command.hint : null;
    const spoken = token
        ? hint
            ? t("slashCommand.takes", { command: `/${token.name}`, hint })
            : t("slashCommand.typed", { command: `/${token.name}` })
        : null;

    /** Back to its resting height first: a box only fitted while typing keeps
     *  the height of the message just sent once it is cleared. */
    const fit = useCallback(() => {
        const node = own.current;
        if (!node) return;
        node.style.height = "auto";
        // A box that is not on screen measures nothing. Fitting it to that left
        // it zero pixels tall once it came back - an input nobody can click.
        if (node.scrollHeight === 0) return;
        node.style.height = `${Math.min(node.scrollHeight, MAX_ROWS_PX)}px`;
    }, []);

    useEffect(fit, [fit, props.value]);
    useEffect(() => {
        const node = own.current;
        const at = caretAfter.current;
        if (node === null || at === null) return;
        caretAfter.current = null;
        node.setSelectionRange(at, at);
    });
    useEffect(() => {
        if (backdrop.current && own.current) backdrop.current.scrollTop = own.current.scrollTop;
    });

    return (
        // Always wrapped, so a highlight that comes and goes never remounts
        // the box (and takes its focus).
        <div className="relative w-full min-w-0">
            {marked || token ? (
                <div
                    ref={backdrop}
                    aria-hidden
                    className={cn(
                        "pointer-events-none absolute inset-0 overflow-hidden whitespace-pre-wrap break-words text-sm text-transparent",
                        className
                    )}
                >
                    {token ? (
                        // The chip's colors without its padding: a padded mark
                        // would push the words it sits behind out of line.
                        // The ring is a shadow, so it takes no room either.
                        <mark
                            data-slash-command=""
                            className={cn(SLASH_MARK_CLASS, "text-transparent")}
                        >
                            {text.slice(0, token.end)}
                        </mark>
                    ) : null}
                    {marked ? (
                        <>
                            {text.slice(token?.end ?? 0, marked.start)}
                            <mark className="rounded-sm bg-primary/20 text-transparent">
                                {text.slice(marked.start, marked.end)}
                            </mark>
                            {text.slice(marked.end)}
                        </>
                    ) : (
                        text.slice(token?.end ?? 0)
                    )}
                    {hint ? (
                        <span data-slash-hint="" className="text-foreground-subtle">
                            {text.endsWith(" ") ? "" : " "}
                            {hint}
                        </span>
                    ) : null}
                    {"\n"}
                </div>
            ) : null}
            {spoken ? (
                <span id={describedId} className="sr-only">
                    {spoken}
                </span>
            ) : null}
            <textarea
            ref={(node) => {
                own.current = node;
                if (typeof forwarded === "function") forwarded(node);
                else if (forwarded) forwarded.current = node;
            }}
            rows={2}
            onKeyDown={(event) => {
                onKeyDown?.(event);
                if (event.defaultPrevented) return;
                // The command is one piece: Backspace after it removes it whole
                // and the arrows step over it. Never mid-composition, never
                // with a modifier, which keep the box's own meaning.
                if (
                    token &&
                    onValueEdit &&
                    !event.nativeEvent.isComposing &&
                    !event.shiftKey &&
                    !event.altKey &&
                    !event.ctrlKey &&
                    !event.metaKey
                ) {
                    const box = event.currentTarget;
                    const rtl = getComputedStyle(box).direction === "rtl";
                    const edit = tokenKeyEdit(text, token, event.key, box.selectionStart, box.selectionEnd, rtl);
                    if (edit) {
                        event.preventDefault();
                        if (edit.value === text) box.setSelectionRange(edit.caret, edit.caret);
                        else {
                            caretAfter.current = edit.caret;
                            onValueEdit(edit.value);
                        }
                        return;
                    }
                }
                // Enter sends, Shift+Enter is a new line, and a key held to
                // compose an accented letter is never a send. A phone has no
                // shift, so there Enter is the new line and the button sends.
                if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && !enterBreaksLine()) {
                    event.preventDefault();
                    onSubmitKey();
                }
            }}
            onInput={(event) => {
                fit();
                onInput?.(event);
            }}
            onScroll={(event) => {
                if (backdrop.current) backdrop.current.scrollTop = event.currentTarget.scrollTop;
                onScroll?.(event);
            }}
            className={cn(
                "relative w-full resize-none bg-transparent text-sm text-foreground outline-none placeholder:text-foreground-subtle",
                className
            )}
            {...props}
            aria-describedby={
                spoken ? [props["aria-describedby"], describedId].filter(Boolean).join(" ") : props["aria-describedby"]
            }
            title={marked?.title ?? props.title}
        />
        </div>
    );
});

export function PromptInputFooter({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
    return <div className={cn("flex min-w-0 items-center gap-1", className)} {...props} />;
}

export function PromptInputTools({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
    return <div className={cn("flex min-w-0 flex-1 items-center gap-1", className)} {...props} />;
}

export function PromptInputButton({ label, ...props }: ButtonProps & { label: string }) {
    return (
        <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={label}
            title={label}
            {...props}
        />
    );
}

/** Opens the shared file picker; the chosen files go to `onFiles`. */
export function PromptInputAttach({
    label,
    accept,
    disabled,
    onFiles,
    onFailed
}: {
    label: string;
    accept: readonly string[];
    disabled?: boolean;
    onFiles: (files: File[]) => void;
    /** A pick that could not be fetched, in a sentence the composer shows. */
    onFailed?: (message: string) => void;
}) {
    const [choose, chooser] = useChooseFiles();
    return (
        <>
            {chooser}
            <PromptInputButton
                label={label}
                disabled={disabled}
                onClick={async () => {
                    const files = await choose({
                        accept: accept.join(","),
                        multiple: true,
                        title: label,
                        onFailed
                    });
                    if (files.length > 0) onFiles(files);
                }}
            >
                <Paperclip />
            </PromptInputButton>
        </>
    );
}

export function PromptInputSubmit({
    busy,
    disabled,
    sendLabel,
    stopLabel,
    onStop,
    stopping = false,
    stoppingLabel
}: {
    busy: boolean;
    disabled: boolean;
    sendLabel: string;
    stopLabel: string;
    onStop: () => void;
    /** Stop was pressed and the turn has not ended yet: the button says so
     *  and waits, instead of offering a second Stop that does nothing new. */
    stopping?: boolean;
    stoppingLabel?: string;
}) {
    if (busy && stopping) {
        const label = stoppingLabel ?? stopLabel;
        return (
            <Button type="button" variant="secondary" size="icon-sm" aria-label={label} title={label} aria-busy disabled>
                <Loader2 className="animate-spin" />
            </Button>
        );
    }
    if (busy) {
        return (
            <Button
                type="button"
                variant="secondary"
                size="icon-sm"
                aria-label={stopLabel}
                title={stopLabel}
                onClick={onStop}
            >
                <Square />
            </Button>
        );
    }
    return (
        <Button
            type="submit"
            variant="primary"
            size="icon-sm"
            aria-label={sendLabel}
            title={sendLabel}
            disabled={disabled}
        >
            <ArrowUp />
        </Button>
    );
}
