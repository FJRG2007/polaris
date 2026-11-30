"use client";

/**
 * A slash command drawn as one: a chip, not plain words, in every transcript
 * and message list Polaris has - Polar's chat, Code's sessions, Chat's
 * messages. Claude Code marks the command a prompt starts with, Discord draws
 * it as a pill, Telegram as a link that runs it again; this is the one chip
 * all of Polaris's surfaces use, so a command reads the same wherever it is.
 *
 * Where a conversation can run it again (`SlashCommandActions`), the chip is a
 * button that offers to, Telegram's way, plus editing it first and copying it.
 * Anywhere else it is only drawn. Either way its words stay text, so copying
 * the message copies `/name words`.
 */

import { Copy, Pencil, Play } from "lucide-react";
import { createContext, useContext, type ReactNode } from "react";
import {
    cn,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger
} from "@polaris/ui";
import { leadingCommand } from "@/lib/slash/command-token";
import { useTranslations } from "@/components/i18n/i18n-provider";

/** What a surface lets a reader do with a command shown in it. */
export interface SlashCommandActionSet {
    /** Whether this conversation answers the command, by its lower-case name. */
    readonly known: (name: string) => boolean;
    /** Sends the command again as it is. Absent where the reader cannot post. */
    readonly run?: (text: string) => void;
    /** Puts the command in the message box to change before sending. */
    readonly edit?: (text: string) => void;
}

const SlashCommandActions = createContext<SlashCommandActionSet | null>(null);

/** Lends the commands' actions to every chip under it. */
export function SlashCommandActionsProvider({
    value,
    children
}: {
    value: SlashCommandActionSet | null;
    children: ReactNode;
}) {
    return <SlashCommandActions.Provider value={value}>{children}</SlashCommandActions.Provider>;
}

/** The chip's colors and nothing that moves a letter: what a composer marks
 *  a command with as it is typed, behind or on the words themselves. */
export const SLASH_MARK_CLASS = "rounded-md bg-primary/10 text-primary ring-1 ring-inset ring-primary/25";

/** The chip's look in a transcript. */
export const SLASH_CHIP_CLASS = `inline-flex min-w-0 max-w-full items-center px-1.5 align-baseline font-mono text-[0.92em] font-medium ${SLASH_MARK_CLASS}`;

/** One command: `/name`, with the words it was given read beside it. */
export function SlashCommandChip({
    name,
    rest = "",
    className
}: {
    name: string;
    /** What followed the name, for the actions; not drawn by the chip. */
    rest?: string;
    className?: string;
}) {
    const t = useTranslations("components");
    const actions = useContext(SlashCommandActions);
    const written = `/${name}`;
    const whole = rest ? `${written} ${rest}` : written;
    // The slash is drawn as text, so a copied message reads `/name words`; the
    // spoken prefix is left out of a copy.
    const face = (
        <>
            <span className="sr-only select-none">{t("slashCommand.prefix")} </span>
            <span className="min-w-0 truncate">{written}</span>
        </>
    );
    const known = actions?.known(name.toLowerCase()) ?? false;
    // Run again only a command this conversation answers and that takes
    // nothing: one with words is the sender's question, asked again on the
    // reader's behalf - that is editing it first, not one press.
    const runnable = known && !rest && actions?.run;
    const editable = known && actions?.edit;
    if (!actions || !known) {
        return (
            <span title={written} data-slash-command="" className={cn(SLASH_CHIP_CLASS, className)}>
                {face}
            </span>
        );
    }
    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <button
                    type="button"
                    aria-haspopup="menu"
                    aria-label={t("slashCommand.typed", { command: written })}
                    title={t("slashCommand.open", { command: written })}
                    data-slash-command=""
                    className={cn(
                        SLASH_CHIP_CLASS,
                        "cursor-pointer transition-colors duration-fast hover:bg-primary/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        className
                    )}
                >
                    {face}
                </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="max-w-[min(20rem,calc(100vw-1rem))]">
                {runnable ? (
                    <DropdownMenuItem onSelect={() => actions.run?.(whole)}>
                        <Play aria-hidden className="size-4 shrink-0" />
                        <span className="min-w-0 truncate">{t("slashCommand.run", { command: written })}</span>
                    </DropdownMenuItem>
                ) : null}
                {editable ? (
                    <DropdownMenuItem onSelect={() => actions.edit?.(`${whole} `)}>
                        <Pencil aria-hidden className="size-4 shrink-0" />
                        <span className="min-w-0 truncate">{t("slashCommand.edit")}</span>
                    </DropdownMenuItem>
                ) : null}
                <DropdownMenuItem
                    onSelect={() => {
                        // A clipboard the browser refuses is not worth a notice
                        // here: the words are on screen to select.
                        void navigator.clipboard?.writeText(whole).catch(() => undefined);
                    }}
                >
                    <Copy aria-hidden className="size-4 shrink-0" />
                    <span className="min-w-0 truncate">{t("slashCommand.copy")}</span>
                </DropdownMenuItem>
            </DropdownMenuContent>
        </DropdownMenu>
    );
}

/**
 * A command named inside a sentence (`type /online to see who is on`): a chip
 * that offers to run it where this conversation answers it, and the words as
 * they were anywhere else - a path, a game's command in a room with no game,
 * a reader who cannot post. `children` is how the words are drawn otherwise.
 */
export function InlineSlashCommand({ name, children }: { name: string; children: ReactNode }) {
    const actions = useContext(SlashCommandActions);
    if (!actions?.known(name.toLowerCase())) return <>{children}</>;
    return <SlashCommandChip name={name} />;
}

/**
 * A message as it was written, with the command it starts with as a chip and
 * its words after it as they were. `known` narrows which names count (a chat
 * where `/online` is a game's); without it any `/name` at the start does, as
 * in a Polar transcript. Text with no command is returned as it is.
 */
export function SlashCommandText({
    text,
    known,
    className
}: {
    text: string;
    known?: (name: string) => boolean;
    className?: string;
}) {
    const token = leadingCommand(text, known);
    if (!token) return <>{text}</>;
    return (
        <span className={className}>
            <SlashCommandChip name={token.name} rest={token.rest.trim()} />
            {token.rest ? ` ${token.rest}` : null}
        </span>
    );
}
