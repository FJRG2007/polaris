"use client";

/**
 * Polar's composer, the one both sides of Polar type into: the chips above the
 * box, the attached files, the box itself, and the tool row under it - attach,
 * the microphone, the wand that improves the draft, the picker, and the
 * button that sends or opens a voice
 * conversation. Chat and Code each pass what differs (what sending does, what
 * the picker picks) and nothing else, so the two cannot drift apart.
 *
 * A control one side cannot use stays where it is, switched off, with the
 * reason on it: an agent session cannot take files or a voice conversation,
 * and saying so beats a composer that is missing buttons.
 */

import { useWindowDrop } from "@/components/polar/use-window-drop";
import Link from "next/link";
import { Undo2, WandSparkles, X } from "lucide-react";
import { cn } from "@polaris/ui";
import type { Payer } from "@/lib/polar/shared";
import type { VoiceAvailability } from "@/lib/polar/voice-call";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { BorderBeam } from "@/components/polar/motion/border-beam";
import {
    useCallback,
    useMemo,
    useRef,
    useState,
    type ReactNode,
    type Ref,
    type TextareaHTMLAttributes
} from "react";
import { readPromptBudget } from "@/lib/polar/subagents/sizing";
import {
    ComposerPlusMenu,
    isAttachShortcut,
    type PlusMenuView
} from "@/components/polar/composer-plus-menu";
import { ImproveControl, useImprove } from "@/components/polar/improve-button";
import {
    ComposerOverflowContext,
    type OverflowItem
} from "@/components/polar/composer-overflow";
import { PermissionModeSwitch } from "@/components/polar/permission-mode-switch";
import { AttachmentList, type AttachmentData } from "@/components/polar/elements/attachments";
import { DictationButton, VoiceModeButton, type VoiceNotice } from "@/components/polar/polar-voice";
import {
    PromptInput,
    PromptInputFooter,
    PromptInputHeader,
    PromptInputSubmit,
    PromptInputTextarea,
    PromptInputTools,
    type PromptHighlight
} from "@/components/polar/elements/prompt-input";
import { pasteBecomesFile } from "@/lib/polar/long-paste";
import { recallPrompt } from "@/lib/polar/prompt-recall";
import type { ConversationServers } from "@/components/polar/menu/menu-store";

/** What the microphone needs, owned by Polar's chat and lent to Code. */
export interface PolarVoiceKit {
    readonly voice: VoiceAvailability;
    /** Who pays, as picked for the chat. */
    readonly payer: Payer | null;
    readonly onTranscriber: (id: string) => void;
    /** Whether the reader may set the deployment's models, for the notice's link. */
    readonly isAdmin: boolean;
}

/** Files on this composer, or why it cannot take any. */
export type ComposerAttach =
    | { readonly refusal: string }
    | {
          readonly files: AttachmentData[];
          readonly error: string | null;
          readonly accept: readonly string[];
          readonly disabled: boolean;
          readonly onFiles: (files: File[]) => void;
          readonly onFailed: (message: string) => void;
          readonly onRemove: (file: AttachmentData) => void;
          readonly onRetry: (file: AttachmentData) => void;
          /** Set where nothing around the composer takes a drop itself. */
          readonly takesDrops?: boolean;
      };

/** A voice conversation from this composer, or why there is none. */
export type ComposerVoiceMode =
    { readonly refusal: string } | { readonly disabled: boolean; readonly onOpen: () => void };

type TextareaExtras = Omit<
    TextareaHTMLAttributes<HTMLTextAreaElement>,
    "id" | "value" | "onChange" | "disabled" | "placeholder" | "maxLength"
>;

export function PolarComposer({
    dictation,
    kit,
    notice,
    onNotice,
    inputId,
    label,
    value,
    onValueChange,
    placeholder,
    disabled,
    maxLength = 20_000,
    textareaRef,
    textareaProps,
    marks = [],
    servers,
    onMake,
    onComputer,
    onSubmit,
    sent,
    header,
    beforeInput,
    picker,
    attach,
    attachId,
    voiceMode,
    views,
    meter,
    submit,
    streaming = false,
    hidden = false,
    inCall = false,
    highlighted = false,
    sendable = false,
    permissionMode = false,
    className
}: {
    kit: PolarVoiceKit;
    /** Offers Polar's dictation on a phone too. */
    dictation?: boolean;
    notice: VoiceNotice | null;
    onNotice: (notice: VoiceNotice | null) => void;
    inputId: string;
    /** The box's name, for a screen reader. */
    label: string;
    value: string;
    onValueChange: (value: string) => void;
    placeholder: string;
    disabled: boolean;
    maxLength?: number;
    textareaRef?: Ref<HTMLTextAreaElement>;
    /** Keys, paste and the like, for a side that does more with the box. */
    textareaProps?: TextareaExtras;
    /** The references in the text, marked behind it. */
    marks?: readonly PromptHighlight[];
    /** This conversation's connector switches, offered in the "+" menu. */
    servers?: ConversationServers;
    onMake?: (kind: "image" | "video") => void;
    /** Aim the next message at the person's computer. */
    onComputer?: () => void;
    onSubmit: () => void;
    /** What was sent before here, oldest first, for arrow up to bring back. */
    sent?: readonly string[];
    /** Chips above the box: the page, a reply, an edit. */
    header?: ReactNode;
    /** Drawn between the notices and the box. */
    beforeInput?: ReactNode;
    /** The model (Chat) or the agent (Code), drawn the same way. */
    picker: ReactNode;
    attach: ComposerAttach;
    /** The id the attach button sits under, for a command that presses it. */
    attachId?: string;
    voiceMode: ComposerVoiceMode;
    /** The session's panes the "+" menu opens, for a Code session. */
    views?: readonly PlusMenuView[];
    /** Beside send: how full the context is (`ContextRing`). */
    meter?: ReactNode;
    submit: {
        busy: boolean;
        disabled: boolean;
        sendLabel: string;
        stopLabel: string;
        onStop: () => void;
        stopping?: boolean;
        stoppingLabel?: string;
    };
    /** Whether an answer is streaming in, which the border shows. */
    streaming?: boolean;
    /** Hidden but kept mounted. */
    hidden?: boolean;
    /** A voice conversation is open beside it. The box, the attachments and
     *  send all keep working; only what would open a second microphone rests. */
    inCall?: boolean;
    /** Something is being dragged over it. */
    highlighted?: boolean;
    /** There is something to send besides the box and the files - an issue a
     *  task starts from - so the button sends rather than opening voice. */
    sendable?: boolean;
    /** Shows the permission mode chip, switched with Shift+Tab (Chat). */
    permissionMode?: boolean;
    className?: string;
}) {
    const t = useTranslations("polar");
    const own = useRef<HTMLTextAreaElement | null>(null);
    const recalled = useRef<number | null>(null);
    const openFiles = useRef<(() => void) | null>(null);
    const registerOpenFiles = useCallback((open: (() => void) | null) => {
        openFiles.current = open;
    }, []);
    const cycleMode = useRef<(() => void) | null>(null);
    const registerCycle = useCallback((cycle: () => void) => {
        cycleMode.current = cycle;
    }, []);
    // A transcription lands after the recording ends: it joins what is in the
    // box then, not what was there when the microphone was pressed.
    const latest = useRef(value);
    latest.current = value;
    const files = "files" in attach ? attach.files : [];
    // A phone's row holds four controls; the rest are offered inside "+".
    const [overflow, setOverflow] = useState<readonly OverflowItem[]>([]);
    const registerOverflow = useCallback((id: string, item: OverflowItem | null) => {
        setOverflow((now) => {
            const rest = now.filter((one) => one.id !== id);
            return item ? [...rest, item] : rest;
        });
    }, []);
    const improve = useImprove({ value, onChange: onValueChange, purpose: "prompt", disabled });
    // A ceiling on subagents typed in the message is marked, as Claude Code
    // marks a keyword it acts on; in backticks it is only quoted.
    const budget = useMemo(() => readPromptBudget(value), [value]);
    const highlight = budget
        ? {
              start: budget.start,
              end: budget.end,
              title:
                  budget.max === 0
                      ? t("composer.agentBudgetNone")
                      : t("composer.agentBudget", { count: budget.max })
          }
        : null;
    const empty = !value.trim() && files.length === 0 && !sendable;

    useWindowDrop(
        own,
        "files" in attach && attach.takesDrops && !attach.disabled && !hidden ? attach.onFiles : null
    );

    const setRef = (node: HTMLTextAreaElement | null) => {
        own.current = node;
        if (typeof textareaRef === "function") textareaRef(node);
        else if (textareaRef) (textareaRef as { current: unknown }).current = node;
    };

    return (
        <BorderBeam active={streaming} className={cn(hidden && "hidden", className)}>
            <PromptInput
                onSubmit={onSubmit}
                onDragOver={(event) => {
                    if (!("files" in attach) || !attach.takesDrops) return;
                    if (!event.dataTransfer.types.includes("Files")) return;
                    event.preventDefault();
                    event.stopPropagation();
                    event.dataTransfer.dropEffect = attach.disabled ? "none" : "copy";
                }}
                onDrop={(event) => {
                    if (!("files" in attach) || !attach.takesDrops) return;
                    if (!event.dataTransfer.types.includes("Files")) return;
                    event.preventDefault();
                    event.stopPropagation();
                    if (!attach.disabled) attach.onFiles(Array.from(event.dataTransfer.files));
                }}
                onKeyDownCapture={(event) => {
                    // Shift+Tab moves to the next permission mode, as in Claude Code.
                    if (
                        permissionMode &&
                        cycleMode.current &&
                        event.key === "Tab" &&
                        event.shiftKey &&
                        !event.altKey &&
                        !event.ctrlKey &&
                        !event.metaKey
                    ) {
                        event.preventDefault();
                        cycleMode.current();
                        return;
                    }
                    // Ctrl+U attaches, as in Claude; only while the focus is in
                    // this composer, so a hidden one never answers it.
                    if (!isAttachShortcut(event) || !openFiles.current) return;
                    event.preventDefault();
                    openFiles.current();
                }}
                className={cn(highlighted && "border-primary bg-primary/10")}
            >
                <PromptInputHeader>{header}</PromptInputHeader>
                {"files" in attach ? (
                    <>
                        <AttachmentList
                            files={attach.files}
                            className="mb-2 mt-1"
                            onRemove={attach.onRemove}
                            onRetry={attach.onRetry}
                        />
                        {attach.error ? (
                            <p role="alert" className="mb-1 text-xs text-danger-ink">
                                {attach.error}
                            </p>
                        ) : null}
                    </>
                ) : null}
                {notice ? (
                    <VoiceNoticeLine
                        notice={notice}
                        isAdmin={kit.isAdmin}
                        onDismiss={() => onNotice(null)}
                    />
                ) : null}
                {beforeInput}
                <label htmlFor={inputId} className="sr-only">
                    {label}
                </label>
                <PromptInputTextarea
                    {...textareaProps}
                    ref={setRef}
                    id={inputId}
                    value={value}
                    marks={highlight ? [highlight, ...marks] : marks}
                    maxLength={maxLength}
                    disabled={disabled}
                    placeholder={placeholder}
                    onChange={(event) => onValueChange(event.target.value)}
                    onSubmitKey={onSubmit}
                    onKeyDown={(event) => {
                        textareaProps?.onKeyDown?.(event);
                        if (event.defaultPrevented || !sent) return;
                        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
                            return;
                        const step =
                            event.key === "ArrowUp"
                                ? "older"
                                : event.key === "ArrowDown"
                                  ? "newer"
                                  : null;
                        if (!step) return;
                        // Inside a message of several lines the arrows move the
                        // caret; only from its first or last line do they walk.
                        const box = event.currentTarget;
                        const beyond =
                            step === "older"
                                ? value.slice(0, box.selectionStart)
                                : value.slice(box.selectionEnd);
                        if (beyond.includes("\n")) return;
                        const next = recallPrompt(sent, value, recalled.current, step);
                        if (!next) return;
                        event.preventDefault();
                        recalled.current = next.at;
                        onValueChange(next.value);
                    }}
                    onPaste={(event) => {
                        textareaProps?.onPaste?.(event);
                        if (event.defaultPrevented || !("files" in attach) || attach.disabled)
                            return;
                        const copied = Array.from(event.clipboardData.files);
                        if (copied.length > 0) {
                            event.preventDefault();
                            attach.onFiles(copied);
                            return;
                        }
                        const pasted = event.clipboardData.getData("text/plain");
                        const box = event.currentTarget;
                        const held = value.length - (box.selectionEnd - box.selectionStart);
                        if (!pasteBecomesFile(pasted, held, maxLength)) return;
                        event.preventDefault();
                        const name = t("composer.pastedText", { n: files.length + 1 });
                        attach.onFiles([new File([pasted], `${name}.txt`, { type: "text/plain" })]);
                    }}
                />
                {/* Whenever the panel is narrow, not only on a phone, the controls
                    wrap onto a second row instead of running past the edge. */}
                <ComposerOverflowContext.Provider value={registerOverflow}>
                <PromptInputFooter>
                    <PromptInputTools className="max-sm:flex-nowrap">
                        <ComposerPlusMenu
                            attach={attach}
                            attachId={attachId}
                            slashable={!value.trim()}
                            onSlash={() => {
                                onValueChange("/");
                                own.current?.focus();
                            }}
                            views={views}
                            servers={servers}
                            onMake={onMake}
                            onComputer={onComputer}
                            registerOpenFiles={registerOpenFiles}
                            overflow={[
                                {
                                    id: "improve",
                                    label: improve.label,
                                    Icon: improve.undoable ? Undo2 : WandSparkles,
                                    disabled: improve.busy || (!improve.undoable && improve.off),
                                    onSelect: improve.undoable ? improve.undo : improve.run
                                },
                                ...overflow
                            ]}
                        />
                        <DictationButton
                            always={dictation}
                            available={kit.voice.dictation}
                            disabled={disabled}
                            refusal={inCall ? t("voice.dictateInCall") : undefined}
                            payer={kit.payer}
                            transcribers={kit.voice.transcribers}
                            transcriber={kit.voice.transcriber}
                            onTranscriber={kit.onTranscriber}
                            onNotice={onNotice}
                            onText={(text) => {
                                const now = latest.current;
                                onValueChange(now.trim() ? `${now.trimEnd()} ${text}` : text);
                                own.current?.focus();
                            }}
                        />
                        {/* Shown on a phone only while it works or can be
                            undone, so neither is hidden inside a closed menu. */}
                        <ImproveControl
                            improve={improve}
                            className={
                                improve.busy || improve.undoable ? undefined : "max-sm:hidden"
                            }
                        />
                        {picker}
                        {permissionMode ? (
                            <PermissionModeSwitch
                                disabled={disabled}
                                registerCycle={registerCycle}
                            />
                        ) : null}
                    </PromptInputTools>
                    {meter}
                    {/* One button, as in ChatGPT: with nothing typed or attached
                        it starts a voice conversation, and it sends once there is
                        something to send. */}
                    {!submit.busy && empty && !inCall ? (
                        "refusal" in voiceMode ? (
                            <VoiceModeButton
                                primary
                                available={false}
                                refusal={voiceMode.refusal}
                                onNotice={onNotice}
                                onOpen={() => undefined}
                            />
                        ) : (
                            <VoiceModeButton
                                primary
                                available={kit.voice.dictation || !!kit.voice.realtime}
                                disabled={voiceMode.disabled}
                                onNotice={onNotice}
                                onOpen={voiceMode.onOpen}
                            />
                        )
                    ) : (
                        <PromptInputSubmit {...submit} />
                    )}
                </PromptInputFooter>
                </ComposerOverflowContext.Provider>
            </PromptInput>
        </BorderBeam>
    );
}

/** What went wrong with the microphone or a voice conversation, with the link
 *  that fixes it where there is one. */
function VoiceNoticeLine({
    notice,
    isAdmin,
    onDismiss
}: {
    notice: VoiceNotice;
    isAdmin: boolean;
    onDismiss: () => void;
}) {
    const t = useTranslations("polar");
    return (
        <div
            role="alert"
            className="mb-1 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs"
        >
            <span
                className={notice === "unavailable" ? "text-muted-foreground" : "text-danger-ink"}
            >
                {notice === "unavailable"
                    ? t("voice.unavailable")
                    : notice === "micDenied" ||
                        notice === "cannotRecord" ||
                        notice === "modelNotSaved"
                      ? t(`voice.${notice}`)
                      : t(`voice.errors.${notice}`)}
            </span>
            {notice === "unavailable" ? (
                <>
                    <Link href="/polar/settings/providers" className="text-primary hover:underline">
                        {t("noKeys.own")}
                    </Link>
                    {isAdmin ? (
                        <Link
                            href="/admin/apps/polar/settings/providers"
                            className="text-primary hover:underline"
                        >
                            {t("noKeys.admin")}
                        </Link>
                    ) : null}
                </>
            ) : null}
            <button
                type="button"
                className="relative ms-auto text-muted-foreground hover:text-foreground [@media(pointer:coarse)]:after:absolute [@media(pointer:coarse)]:after:-inset-3.5"
                aria-label={t("voice.dismiss")}
                title={t("voice.dismiss")}
                onClick={onDismiss}
            >
                <X className="size-3.5" />
            </button>
        </div>
    );
}
