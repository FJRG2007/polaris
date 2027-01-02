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
import { useSendWithModEnter } from "@/components/polar/send-key";
import { listBreak } from "@/lib/polar/list-break";
import { deleteSelection, insertText } from "@/lib/context-menu/editing";
import {
    forwardRef,
    type ReactNode,
    useCallback,
    useEffect,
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

export const PromptInputTextarea = forwardRef<
    HTMLTextAreaElement,
    TextareaHTMLAttributes<HTMLTextAreaElement> & {
        onSubmitKey: () => void;
        /** Spans marked behind the words; overlapping ones are skipped. */
        marks?: readonly PromptHighlight[];
    }
>(function PromptInputTextarea(
    { className, onSubmitKey, onKeyDown, onInput, onScroll, marks = [], ...props },
    forwarded
) {
    const own = useRef<HTMLTextAreaElement | null>(null);
    const [modSends] = useSendWithModEnter();
    const backdrop = useRef<HTMLDivElement | null>(null);
    const text = typeof props.value === "string" ? props.value : "";
    const marked = [...marks]
        .sort((x, y) => x.start - y.start)
        .filter(
            (mark, index, all) =>
                mark.start < mark.end &&
                mark.end <= text.length &&
                (index === 0 || mark.start >= all[index - 1]!.end)
        );
    const behind: ReactNode[] = [];
    let from = 0;
    for (const mark of marked) {
        behind.push(text.slice(from, mark.start));
        behind.push(
            <mark key={mark.start} className="rounded-sm bg-primary/20 text-transparent">
                {text.slice(mark.start, mark.end)}
            </mark>
        );
        from = mark.end;
    }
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
    // Fitted again when its width changes: one measured while it was still
    // narrow kept the height of a hint broken over many lines.
    useEffect(() => {
        const node = own.current;
        if (!node || typeof ResizeObserver === "undefined") return;
        let width = node.clientWidth;
        const observer = new ResizeObserver(() => {
            if (node.clientWidth === width) return;
            width = node.clientWidth;
            fit();
        });
        observer.observe(node);
        return () => observer.disconnect();
    }, [fit]);
    useEffect(() => {
        if (backdrop.current && own.current) backdrop.current.scrollTop = own.current.scrollTop;
    });

    return (
        // Always wrapped, so a highlight that comes and goes never remounts
        // the box (and takes its focus).
        <div className="relative w-full min-w-0">
            {marked.length > 0 ? (
                <div
                    ref={backdrop}
                    aria-hidden
                    className={cn(
                        "pointer-events-none absolute inset-0 overflow-hidden whitespace-pre-wrap break-words text-sm text-transparent",
                        className
                    )}
                >
                    {behind}
                    {text.slice(from)}
                    {"\n"}
                </div>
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
                    // Enter sends, Shift+Enter is a new line, and a key held to
                    // compose an accented letter is never a send. A phone has no
                    // shift, so there Enter is the new line and the button sends.
                    // With "Ctrl+Enter sends" picked, only that does.
                    if (
                        event.key === "Enter" &&
                        !event.shiftKey &&
                        !event.nativeEvent.isComposing &&
                        (modSends ? event.ctrlKey || event.metaKey : !enterBreaksLine())
                    ) {
                        event.preventDefault();
                        onSubmitKey();
                        return;
                    }
                    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
                    const box = event.currentTarget;
                    if (box.selectionStart !== box.selectionEnd) return;
                    const list = listBreak(box.value, box.selectionStart);
                    if (!list) return;
                    event.preventDefault();
                    if ("insert" in list) return insertText(box, list.insert);
                    box.setSelectionRange(list.removeFrom, box.selectionStart);
                    deleteSelection(box);
                }}
                onInput={(event) => {
                    fit();
                    onInput?.(event);
                }}
                onScroll={(event) => {
                    if (backdrop.current)
                        backdrop.current.scrollTop = event.currentTarget.scrollTop;
                    onScroll?.(event);
                }}
                className={cn(
                    "relative w-full resize-none bg-transparent text-sm text-foreground outline-none placeholder:text-foreground-subtle",
                    className
                )}
                {...props}
                title={marked[0]?.title ?? props.title}
            />
        </div>
    );
});

export function PromptInputFooter({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
    return <div className={cn("flex min-w-0 items-end gap-1 max-sm:[&_button]:min-h-11 max-sm:[&_button]:min-w-11", className)} {...props} />;
}

export function PromptInputTools({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
    return (
        <div
            className={cn(
                "flex min-w-0 flex-1 flex-wrap items-center gap-x-1 gap-y-0.5",
                className
            )}
            {...props}
        />
    );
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
            <Button
                type="button"
                variant="secondary"
                size="icon-sm"
                aria-label={label}
                title={label}
                aria-busy
                disabled
            >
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
